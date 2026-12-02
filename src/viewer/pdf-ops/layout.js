/**
 * ページの配置に関わる PDF 操作: 結合・分割・余白の切り取り・ページサイズの統一・N-up・重ね合わせ。
 * 入力は {name, bytes} などのデータで受け取り、結果のデータ(Uint8Array)を返す。画面の部品は扱わない。
 */
import { PAPER, mm, pageFrame, pdfLib, readPdf, requestedPages, saveOptions } from "./common.js";
import { extractPagesToPdf, loadPdfFromBytes } from "../page-export.js";
import { decryptedCopy } from "../doc-source.js";
import { disposeCanvas, renderReviewPage } from "../pdf-review.js";
import { baseName, sanitizeFileName } from "../../common/files.js";
import { t } from "../../common/i18n.js";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const range = (from, count) => Array.from({ length: count }, (_, i) => from + i);
const stem = name => sanitizeFileName(baseName(name));

// ---------------------------------------------------------------------------
// 共通: 読み込み・座標変換・描画
// ---------------------------------------------------------------------------

/** pdf-lib で読み込む。所有者パスワードだけの PDF は PDF.js で復号した写しを使う。 */
export async function editablePdf(bytes) {
  try { return await readPdf(bytes); }
  catch (error) {
    if (!/encrypt/i.test(error?.message || "")) { throw error; }
    const doc = await loadPdfFromBytes(bytes);
    try {
      const copy = await decryptedCopy(doc);
      if (!copy) { throw error; }
      return await readPdf(copy);
    } finally { await doc.loadingTask.destroy(); }
  }
}

async function newPdf() {
  const { PDFDocument } = await pdfLib();
  const out = await PDFDocument.create();
  out.setProducer(t("extShortName"));
  return out;
}

/** 行列 [a b c d e f] の合成(A を適用したあとに B)。 */
const compose = (A, B) => [
  A[0] * B[0] + A[1] * B[2], A[0] * B[1] + A[1] * B[3],
  A[2] * B[0] + A[3] * B[2], A[2] * B[1] + A[3] * B[3],
  A[4] * B[0] + A[5] * B[2] + B[4], A[4] * B[1] + A[5] * B[3] + B[5],
];

/** 埋め込んだページ(左下 0,0・幅 w・高さ h)を、画面での向きにそろえる行列。 */
function uprightMatrix({ w, h, r }) {
  if (r === 90) { return [0, -1, 1, 0, 0, w]; }
  if (r === 180) { return [-1, 0, 0, -1, w, h]; }
  if (r === 270) { return [0, 1, -1, 0, h, 0]; }
  return [1, 0, 0, 1, 0, 0];
}

/** 画面での座標(表示範囲の左下が原点)を、ページの座標に戻す行列。pageFrame().point と同じ変換。 */
function pageMatrix({ x, y, w, h, r }) {
  if (r === 90) { return [0, 1, -1, 0, x + w, y]; }
  if (r === 180) { return [-1, 0, 0, -1, x + w, y + h]; }
  if (r === 270) { return [0, -1, 1, 0, x, y + h]; }
  return [1, 0, 0, 1, x, y];
}

/** 埋め込んだページ f を、倍率 scale で画面上の (X, Y) を左下として置く行列。 */
const placeMatrix = (f, scale, X, Y) => compose(uprightMatrix(f), [scale, 0, 0, scale, X, Y]);

const num = value => String(Math.round(value * 10000) / 10000);

/**
 * ページに描画命令を足す。q … Q で囲み、元の内容とグラフィックス状態が混ざらないようにする。
 * @param items [{form: PDFEmbeddedPage, matrix}]
 * @param below true なら元の内容より下(先)に描く
 */
function addDrawing(lib, page, items, extra = "", below = false) {
  const { PDFName } = lib;
  const node = page.node;
  node.normalize(); // 元の内容は q … Q で包まれ、リソースもページ自身に持たせる
  const ops = items.map(({ form, matrix }) =>
    `q ${matrix.map(num).join(" ")} cm ${node.newXObject("Pg", form.ref)} Do Q`);
  if (extra) { ops.push(extra); }
  if (!ops.length) { return; }
  const context = page.doc.context;
  const ref = context.register(context.flateStream(`q\n${ops.join("\n")}\nQ\n`));
  const current = node.Contents();
  const list = current ? current.asArray() : [];
  // 共有された配列を書き換えないよう、新しい配列にする
  node.set(PDFName.of("Contents"), context.obj(below ? [ref, ...list] : [...list, ref]));
}

/** ページをまとめて埋め込む(内容のないページは null)。共有のフォントなどは1回だけ写す。 */
async function embedAll(target, pages, frames) {
  const usable = pages.map((page, i) => (page.node.Contents() ? i : -1)).filter(i => i >= 0);
  const forms = new Array(pages.length).fill(null);
  if (!usable.length) { return forms; }
  const embedded = await target.embedPages(usable.map(i => pages[i]), usable.map(i => {
    const f = frames[i];
    return { left: f.x, bottom: f.y, right: f.x + f.w, top: f.y + f.h };
  }));
  usable.forEach((index, i) => { forms[index] = embedded[i]; });
  return forms;
}

/** 用紙の大きさ(pt, [幅, 高さ])。key が "first" のときは最初のページの見た目の大きさ。 */
function paperSize(key, firstFrame) {
  if (key === "first") { return [firstFrame.width * firstFrame.unit, firstFrame.height * firstFrame.unit]; }
  const size = PAPER[key];
  if (!size) { throw new Error(t("lay_err_paper")); }
  return [...size];
}

function orient([w, h], orientation) {
  if (orientation === "portrait") { return [Math.min(w, h), Math.max(w, h)]; }
  if (orientation === "landscape") { return [Math.max(w, h), Math.min(w, h)]; }
  return [w, h];
}

function copyInfo(from, to) {
  const title = from.getTitle();
  const author = from.getAuthor();
  if (title) { to.setTitle(title); }
  if (author) { to.setAuthor(author); }
}

// ---------------------------------------------------------------------------
// しおり
// ---------------------------------------------------------------------------

/** 最上位のしおりを書き込む(既存のしおりは置き換える)。items: [{title, pageIndex}] */
export function writeOutline(lib, pdf, items) {
  const { PDFHexString, PDFName } = lib;
  if (!items.length) { return; }
  const context = pdf.context;
  const pages = pdf.getPages();
  const rootRef = context.nextRef();
  const refs = items.map(() => context.nextRef());
  items.forEach((item, i) => {
    const page = pages[item.pageIndex];
    let dest;
    try {
      const f = pageFrame(page, lib);
      const top = f.point(0, f.height); // 画面で見たページの左上
      dest = [page.ref, "XYZ", top.x, top.y, null];
    } catch { dest = [page.ref, "Fit"]; }
    const entry = { Title: PDFHexString.fromText(item.title || t("lay_untitled")), Parent: rootRef, Dest: dest };
    if (i > 0) { entry.Prev = refs[i - 1]; }
    if (i < items.length - 1) { entry.Next = refs[i + 1]; }
    context.assign(refs[i], context.obj(entry));
  });
  context.assign(rootRef, context.obj({ Type: "Outlines", First: refs[0], Last: refs.at(-1), Count: items.length }));
  pdf.catalog.set(PDFName.of("Outlines"), rootRef);
  pdf.catalog.set(PDFName.of("PageMode"), PDFName.of("UseOutlines"));
}

// ---------------------------------------------------------------------------
// 結合
// ---------------------------------------------------------------------------

/** 交互に並べる(表面 1, 裏面 1, 表面 2, …)。片方が余ったら後ろに続ける。 */
export function alternateOrder(frontCount, backCount, reverseBack) {
  const order = [];
  for (let i = 0; i < Math.max(frontCount, backCount); i++) {
    if (i < frontCount) { order.push([0, i]); }
    if (i < backCount) { order.push([1, reverseBack ? backCount - 1 - i : i]); }
  }
  return order;
}

/**
 * @param sources [{name, bytes, pages}]
 * @param {{mode:"append"|"alternate", reverseBack?:boolean, bookmarks?:boolean}} options
 */
export async function mergePdfs(sources, options, progress, signal) {
  if (sources.length < 2) { throw new Error(t("pdftoolope_003")); }
  const alternate = options.mode === "alternate";
  if (alternate && sources.length !== 2) { throw new Error(t("lay_err_alternate")); }
  const order = alternate
    ? alternateOrder(sources[0].pages, sources[1].pages, options.reverseBack)
    : sources.flatMap((s, file) => range(0, s.pages).map(i => [file, i]));
  progress(t("lay_merging", order.length));
  signal?.throwIfAborted();
  let bytes = await extractPagesToPdf(null, order.map(([file, pageIndex]) => ({ source: sources[file].bytes, pageIndex })));
  signal?.throwIfAborted();
  if (options.bookmarks && !alternate) {
    progress(t("lay_bookmarking"));
    const lib = await pdfLib();
    const pdf = await readPdf(bytes);
    let start = 0;
    const items = sources.map(s => { const item = { title: baseName(s.name), pageIndex: start }; start += s.pages; return item; });
    writeOutline(lib, pdf, items.filter(item => item.pageIndex < pdf.getPageCount()));
    bytes = await pdf.save(saveOptions);
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// 分割
// ---------------------------------------------------------------------------

/** 最上位のしおりの開始ページ。 [{title, start}](開始ページ順、同じページは先のものだけ) */
async function outlineStarts(doc) {
  const outline = await doc.getOutline().catch(() => null);
  const starts = [];
  for (const item of outline || []) {
    try {
      const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
      const target = Array.isArray(dest) ? dest[0] : null;
      const index = Number.isInteger(target) ? target : target && typeof target === "object" ? await doc.getPageIndex(target) : null;
      if (Number.isInteger(index) && index >= 0 && index < doc.numPages) { starts.push({ title: item.title || "", start: index }); }
    } catch { /* 行き先が壊れたしおりは使わない */ }
  }
  starts.sort((a, b) => a.start - b.start);
  return starts.filter((s, i) => i === 0 || s.start !== starts[i - 1].start);
}

/** 分割の単位を決める(サイズ指定以外)。 [{pages:number[], title?}] */
export async function splitGroups(doc, options) {
  const count = doc.numPages;
  if (options.mode === "ranges") {
    const tokens = String(options.ranges || "").normalize("NFKC").split(/[,、;\n]/).map(s => s.trim()).filter(Boolean);
    if (!tokens.length) { throw new Error(t("pdftoolope_002")); }
    return tokens.map(token => ({ pages: requestedPages(token, count, true) }));
  }
  if (options.mode === "bookmarks") {
    const starts = await outlineStarts(doc);
    if (!starts.length) { throw new Error(t("lay_err_no_outline")); }
    if (starts[0].start > 0) { starts.unshift({ title: "", start: 0 }); }
    return starts.map((s, i) => ({ title: s.title, pages: range(s.start, (starts[i + 1]?.start ?? count) - s.start) }));
  }
  const step = options.step;
  return range(0, Math.ceil(count / step)).map(i => ({ pages: range(i * step, Math.min(step, count - i * step)) }));
}

function partName(name, index, total, pages, title) {
  const serial = String(index + 1).padStart(Math.max(2, String(total).length), "0");
  const span = pages.length === 1 ? pages[0] + 1 : `${pages[0] + 1}-${pages.at(-1) + 1}`;
  const label = title ? "_" + sanitizeFileName(title, "").slice(0, 40).trim() : "";
  return `${stem(name)}_${serial}_p${span}${label.length > 1 ? label : ""}.pdf`;
}

/**
 * 1つの PDF を分割する。
 * @param source {name, bytes}
 * @param {{mode:"pages"|"ranges"|"bookmarks"|"size", step?:number, ranges?:string, maxBytes?:number}} options
 * @returns {Promise<{parts:{name, bytes}[], oversized:number}>}
 */
export async function splitPdf(source, options, progress, signal) {
  const doc = await loadPdfFromBytes(source.bytes);
  try {
    const extract = pages => extractPagesToPdf(doc, pages.map(pageIndex => ({ source: "current", pageIndex })));
    const parts = [];
    let oversized = 0;
    if (options.mode === "size") {
      const count = doc.numPages;
      let guess = 1;
      for (let start = 0; start < count;) {
        progress(t("lay_split_size_progress", parts.length + 1, start + 1, count));
        const fit = await largestFit(extract, start, count - start, guess, options.maxBytes, signal);
        if (fit.oversized) { oversized++; }
        parts.push({ pages: range(start, fit.length), bytes: fit.bytes });
        start += fit.length;
        guess = fit.length;
      }
    } else {
      const groups = await splitGroups(doc, options);
      if (groups.length > 65535) { throw new Error(t("pdftoolope_007")); }
      for (const [i, group] of groups.entries()) {
        signal?.throwIfAborted();
        progress(t("lay_split_progress", i + 1, groups.length));
        parts.push({ ...group, bytes: await extract(group.pages) });
      }
    }
    if (parts.length > 65535) { throw new Error(t("pdftoolope_007")); }
    return {
      oversized,
      parts: parts.map((p, i) => ({ name: partName(source.name, i, parts.length, p.pages, p.title), bytes: p.bytes })),
    };
  } finally { await doc.loadingTask.destroy(); }
}

/**
 * start から何ページまでなら上限に収まるかを、倍々で広げてから二分探索で求める。
 * 1ページだけで上限を超えるときは、そのページ単独を返す(oversized)。
 */
export async function largestFit(extract, start, remaining, guess, limit, signal) {
  let fits = 0;
  let fitBytes = null;
  let fails = remaining + 1;
  let single = null;
  let length = Math.min(Math.max(1, guess), remaining);
  while (fails - fits > 1) {
    signal?.throwIfAborted();
    const bytes = await extract(range(start, length));
    if (bytes.length <= limit) { fits = length; fitBytes = bytes; }
    else { fails = length; if (length === 1) { single = bytes; } }
    length = fails > remaining ? Math.min(remaining, fits * 2) : Math.floor((fits + fails) / 2);
  }
  return fits ? { length: fits, bytes: fitBytes } : { length: 1, bytes: single, oversized: true };
}

// ---------------------------------------------------------------------------
// 余白の切り取り
// ---------------------------------------------------------------------------

/** 画面で見た上下左右の切り取り量(ページの単位)で、切り取り範囲を設定する。 */
export function applyInsets(page, lib, f, { top, right, bottom, left }) {
  const u0 = left;
  const u1 = f.width - right;
  const v0 = bottom;
  const v1 = f.height - top;
  if (!(u1 - u0 >= 1 && v1 - v0 >= 1)) { return false; }
  const a = f.point(u0, v0);
  const b = f.point(u1, v1);
  page.setCropBox(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  return true;
}

/** 描いた内容のある範囲(0〜1 の比率、上端・左端が 0)。白紙なら null。 */
function contentBounds(canvas, threshold = 40) {
  const { width, height } = canvas;
  const data = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    let row = y * width * 4;
    for (let x = 0; x < width; x++, row += 4) {
      if (255 - Math.min(data[row], data[row + 1], data[row + 2]) > threshold && data[row + 3] > 0) {
        if (x < x0) { x0 = x; }
        if (x > x1) { x1 = x; }
        if (y < y0) { y0 = y; }
        y1 = y;
      }
    }
  }
  if (x1 < 0) { return null; }
  // 1ピクセルぶん外側まで含める(縮小による取りこぼし対策)
  return { left: Math.max(0, x0 - 1) / width, top: Math.max(0, y0 - 1) / height,
    right: Math.max(0, width - x1 - 2) / width, bottom: Math.max(0, height - y1 - 2) / height };
}

/**
 * @param {{mode:"manual"|"auto", top?, right?, bottom?, left?, padding?, pages?:string}} options 長さは mm
 * @returns {Promise<{bytes, changed, blank, tooSmall}>}
 */
export async function cropPdf(bytes, options, progress, signal) {
  const lib = await pdfLib();
  const pdf = await editablePdf(bytes);
  const selected = requestedPages(options.pages, pdf.getPageCount());
  const auto = options.mode === "auto";
  const viewDoc = auto ? await loadPdfFromBytes(bytes) : null;
  let changed = 0, blank = 0, tooSmall = 0;
  try {
    for (const [n, index] of selected.entries()) {
      signal?.throwIfAborted();
      progress(t("lay_page_progress", n + 1, selected.length));
      const page = pdf.getPage(index);
      const f = pageFrame(page, lib);
      const unitMm = value => mm(value) / f.unit;
      let insets;
      if (auto) {
        const { canvas } = await renderReviewPage(viewDoc, index + 1, { scale: 2, longest: 900 });
        let bounds;
        try { bounds = contentBounds(canvas); } finally { disposeCanvas(canvas); }
        if (!bounds) { blank++; continue; }
        const pad = unitMm(options.padding);
        insets = {
          top: Math.max(0, bounds.top * f.height - pad), bottom: Math.max(0, bounds.bottom * f.height - pad),
          left: Math.max(0, bounds.left * f.width - pad), right: Math.max(0, bounds.right * f.width - pad),
        };
      } else {
        insets = Object.fromEntries(["top", "right", "bottom", "left"].map(side => [side, unitMm(options[side])]));
      }
      if (applyInsets(page, lib, f, insets)) { changed++; } else { tooSmall++; }
      if (n % 20 === 19) { await tick(); }
    }
  } finally { await viewDoc?.loadingTask.destroy(); }
  if (!changed) { throw new Error(tooSmall ? t("lay_err_crop_too_much") : t("lay_err_crop_nothing")); }
  signal?.throwIfAborted();
  return { bytes: await pdf.save(saveOptions), changed, blank, tooSmall };
}

// ---------------------------------------------------------------------------
// ページサイズの統一
// ---------------------------------------------------------------------------

/**
 * @param {{paper:string, orientation:"auto"|"portrait"|"landscape", fit:"fit"|"center"}} options
 */
export async function resizePdf(bytes, options, progress, signal) {
  const lib = await pdfLib();
  const src = await editablePdf(bytes);
  const pages = src.getPages();
  if (!pages.length) { throw new Error(t("lay_err_no_pages")); }
  const frames = pages.map(page => pageFrame(page, lib));
  const out = await newPdf();
  copyInfo(src, out);
  progress(t("lay_preparing"));
  const forms = await embedAll(out, pages, frames);
  const base = paperSize(options.paper, frames[0]);
  for (const [i, f] of frames.entries()) {
    signal?.throwIfAborted();
    progress(t("lay_page_progress", i + 1, frames.length));
    const pw = f.width * f.unit;
    const ph = f.height * f.unit;
    const [W, H] = orient(base, options.orientation === "auto" ? (pw > ph ? "landscape" : "portrait") : options.orientation);
    const scale = options.fit === "center" ? 1 : Math.min(W / pw, H / ph);
    const sheet = out.addPage([W, H]);
    if (forms[i]) {
      addDrawing(lib, sheet, [{ form: forms[i], matrix: placeMatrix(f, scale * f.unit, (W - pw * scale) / 2, (H - ph * scale) / 2) }]);
    }
    if (i % 20 === 19) { await tick(); }
  }
  signal?.throwIfAborted();
  return out.save(saveOptions);
}

// ---------------------------------------------------------------------------
// N-up
// ---------------------------------------------------------------------------

const NUP_GRID = { 2: [1, 2], 4: [2, 2], 6: [2, 3], 8: [2, 4], 9: [3, 3], 16: [4, 4] };

/** 用紙の向きに合わせた列数・行数とマス目の大きさ。長い辺に多く並べる。 */
export function nupLayout([W, H], per, margin, gap) {
  const [few, many] = NUP_GRID[per];
  const [cols, rows] = W > H ? [many, few] : [few, many];
  const cellW = (W - 2 * margin - (cols - 1) * gap) / cols;
  const cellH = (H - 2 * margin - (rows - 1) * gap) / rows;
  return { W, H, cols, rows, cellW, cellH };
}

/**
 * @param {{per:number, paper:string, orientation:string, order:"rows"|"columns", rtl:boolean,
 *   margin:number, gap:number, border:boolean}} options 長さは mm
 */
export async function nupPdf(bytes, options, progress, signal) {
  const lib = await pdfLib();
  if (!NUP_GRID[options.per]) { throw new Error(t("lay_err_nup")); }
  const src = await editablePdf(bytes);
  const pages = src.getPages();
  if (!pages.length) { throw new Error(t("lay_err_no_pages")); }
  const frames = pages.map(page => pageFrame(page, lib));
  const margin = mm(options.margin);
  const gap = mm(options.gap);
  const base = paperSize(options.paper, frames[0]);
  // 向きの自動: 最初のページがより大きく入る向き
  const candidates = options.orientation === "auto" ? ["portrait", "landscape"] : [options.orientation];
  const fw = frames[0].width * frames[0].unit;
  const fh = frames[0].height * frames[0].unit;
  const layout = candidates.map(o => nupLayout(orient(base, o), options.per, margin, gap))
    .reduce((best, l) => (Math.min(l.cellW / fw, l.cellH / fh) > Math.min(best.cellW / fw, best.cellH / fh) ? l : best));
  if (!(layout.cellW > 1 && layout.cellH > 1)) { throw new Error(t("lay_err_margin")); }
  const out = await newPdf();
  copyInfo(src, out);
  progress(t("lay_preparing"));
  const forms = await embedAll(out, pages, frames);
  const { W, H, cols, rows, cellW, cellH } = layout;
  const sheets = Math.ceil(pages.length / options.per);
  for (let s = 0; s < sheets; s++) {
    signal?.throwIfAborted();
    progress(t("lay_sheet_progress", s + 1, sheets));
    const sheet = out.addPage([W, H]);
    const items = [];
    let borders = "";
    for (let k = 0; k < options.per; k++) {
      const i = s * options.per + k;
      if (i >= pages.length) { break; }
      const f = frames[i];
      let col = options.order === "columns" ? Math.floor(k / rows) : k % cols;
      const row = options.order === "columns" ? k % rows : Math.floor(k / cols);
      if (options.rtl) { col = cols - 1 - col; }
      const pw = f.width * f.unit;
      const ph = f.height * f.unit;
      const scale = Math.min(cellW / pw, cellH / ph);
      const X = margin + col * (cellW + gap) + (cellW - pw * scale) / 2;
      const Y = H - margin - row * (cellH + gap) - cellH + (cellH - ph * scale) / 2;
      if (forms[i]) { items.push({ form: forms[i], matrix: placeMatrix(f, scale * f.unit, X, Y) }); }
      if (options.border) { borders += `${[X, Y, pw * scale, ph * scale].map(num).join(" ")} re\n`; }
    }
    addDrawing(lib, sheet, items, borders ? `q 0.5 G 0.5 w\n${borders}S Q` : "");
    if (s % 10 === 9) { await tick(); }
  }
  signal?.throwIfAborted();
  return out.save(saveOptions);
}

// ---------------------------------------------------------------------------
// 重ね合わせ
// ---------------------------------------------------------------------------

/** 元の i ページ目に重ねるページ番号(重ねないときは -1)。 */
export function overlayIndex(mapping, i, count) {
  if (mapping === "cycle") { return i % count; }
  if (mapping === "each") { return i < count ? i : -1; }
  return 0;
}

/**
 * @param {{position:"above"|"below", mapping:"first"|"cycle"|"each"}} options
 * @returns {Promise<{bytes, applied}>}
 */
export async function overlayPdf(baseBytes, overlayBytes, options, progress, signal) {
  const lib = await pdfLib();
  const base = await editablePdf(baseBytes);
  const over = await editablePdf(overlayBytes);
  const overPages = over.getPages();
  if (!overPages.length) { throw new Error(t("lay_err_overlay_empty")); }
  const pages = base.getPages();
  const used = [...new Set(pages.map((_, i) => overlayIndex(options.mapping, i, overPages.length)).filter(i => i >= 0))];
  const overFrames = overPages.map(page => pageFrame(page, lib));
  progress(t("lay_preparing"));
  const embedded = await embedAll(base, used.map(i => overPages[i]), used.map(i => overFrames[i]));
  const forms = new Map(used.map((index, i) => [index, embedded[i]]));
  let applied = 0;
  for (const [i, page] of pages.entries()) {
    signal?.throwIfAborted();
    progress(t("lay_page_progress", i + 1, pages.length));
    const index = overlayIndex(options.mapping, i, overPages.length);
    const form = forms.get(index);
    if (!form) { continue; }
    const f = pageFrame(page, lib);
    const o = overFrames[index];
    const scale = Math.min(f.width / o.width, f.height / o.height);
    const matrix = compose(placeMatrix(o, scale, (f.width - o.width * scale) / 2, (f.height - o.height * scale) / 2), pageMatrix(f));
    addDrawing(lib, page, [{ form, matrix }], "", options.position === "below");
    applied++;
    if (i % 20 === 19) { await tick(); }
  }
  signal?.throwIfAborted();
  return { bytes: await base.save(saveOptions), applied };
}
