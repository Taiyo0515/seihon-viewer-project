/**
 * 内容を加工する PDF ツールの処理。
 * 圧縮・透かし・ページ番号・文書のプロパティ・しおり・白黒・白紙ページの削除・平坦化・注釈の削除・公開前の情報除去。
 * pdf-lib だけで済む処理と、描画(pdf.js・canvas)が要る処理を分け、前者は単体で試せるようにしている。
 * 描画が要る部品(page-export.js など)は、使うときに読み込む。
 */
import { mm, pageFrame, pdfLib, readPdf, requestedPages, saveOptions } from "./common.js";
import { t } from "../../common/i18n.js";

// ---------------------------------------------------------------------------
// 共通
// ---------------------------------------------------------------------------

const name = (lib, value) => lib.PDFName.of(value);
const nameText = (lib, value) => (value instanceof lib.PDFName ? value.decodeText() : "");
const numberOf = (lib, value) => (value instanceof lib.PDFNumber ? value.asNumber() : NaN);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** 文書のどこからも参照されていないオブジェクトを捨てる(消した注釈・添付ファイルの中身が残らないように)。 */
export function pruneUnreachable(pdf, lib) {
  const { context } = pdf;
  const reached = new Set();
  const stack = [context.trailerInfo.Root, context.trailerInfo.Info].filter(Boolean);
  while (stack.length) {
    const obj = stack.pop();
    if (obj instanceof lib.PDFRef) {
      if (reached.has(obj)) { continue; }
      reached.add(obj);
      const target = context.lookup(obj);
      if (target) { stack.push(target); }
    } else if (obj instanceof lib.PDFDict) {
      for (const [, value] of obj.entries()) { stack.push(value); }
    } else if (obj instanceof lib.PDFArray) {
      stack.push(...obj.asArray());
    } else if (obj instanceof lib.PDFStream) {
      stack.push(obj.dict);
    }
  }
  let removed = 0;
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reached.has(ref)) { context.delete(ref); removed++; }
  }
  return removed;
}

async function finish(pdf, lib) {
  pruneUnreachable(pdf, lib);
  return pdf.save(saveOptions);
}

/** すべての辞書(間接・直接とも)を1度ずつ訪ねる。 */
function eachDict(pdf, lib, visit) {
  const seen = new Set();
  const walk = obj => {
    if (obj instanceof lib.PDFDict) {
      if (seen.has(obj)) { return; }
      seen.add(obj);
      visit(obj);
      for (const [, value] of obj.entries()) { walk(value); }
    } else if (obj instanceof lib.PDFArray) {
      obj.asArray().forEach(walk);
    } else if (obj instanceof lib.PDFStream) {
      walk(obj.dict);
    }
  };
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) { walk(obj); }
}

/** ページの注釈を keep(dict, subtype, ref) で選び直す。 */
function filterAnnots(pdf, lib, keep, pages = pdf.getPages()) {
  const key = name(lib, "Annots");
  for (const page of pages) {
    const list = page.node.lookupMaybe(key, lib.PDFArray);
    if (!list) { continue; }
    const items = list.asArray();
    const kept = items.filter(item => {
      const dict = pdf.context.lookup(item);
      return !(dict instanceof lib.PDFDict) || keep(dict, nameText(lib, dict.get(name(lib, "Subtype"))), item);
    });
    if (kept.length === items.length) { continue; }
    if (kept.length) { page.node.set(key, pdf.context.obj(kept)); } else { page.node.delete(key); }
  }
}

const hexColor = (lib, hex) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
  return m ? lib.rgb(...m.slice(1).map(v => parseInt(v, 16) / 255)) : lib.rgb(0, 0, 0);
};

async function blobBytes(blob) { return new Uint8Array(await blob.arrayBuffer()); }

function canvasBlob(canvas, type, quality) {
  if (canvas.convertToBlob) { return canvas.convertToBlob({ type, quality }); }
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error(t("cnt_err_image")))), type, quality));
}

// ---------------------------------------------------------------------------
// 圧縮
// ---------------------------------------------------------------------------

/** 圧縮されていないストリームを Flate で圧縮する(XMP は読めるように残す)。 */
export function deflateStreams(pdf, lib) {
  const { context } = pdf;
  let count = 0;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof lib.PDFRawStream) || obj.contents.length < 256) { continue; }
    const dict = obj.dict;
    if (dict.has(name(lib, "Filter")) || dict.has(name(lib, "DecodeParms"))) { continue; }
    const type = dict.get(name(lib, "Type"));
    if (type === name(lib, "Metadata") || type === name(lib, "XRef")) { continue; }
    const packed = context.flateStream(obj.contents).contents;
    if (packed.length >= obj.contents.length) { continue; }
    dict.set(name(lib, "Filter"), name(lib, "FlateDecode"));
    context.assign(ref, lib.PDFRawStream.of(dict, packed));
    count++;
  }
  return count;
}

function colorComponents(pdf, lib, space) {
  const cs = pdf.context.lookup(space);
  if (cs === name(lib, "DeviceGray")) { return 1; }
  if (cs === name(lib, "DeviceRGB")) { return 3; }
  if (cs instanceof lib.PDFArray && pdf.context.lookup(cs.get(0)) === name(lib, "ICCBased")) {
    const profile = pdf.context.lookup(cs.get(1));
    const n = numberOf(lib, profile?.dict?.get(name(lib, "N")));
    return n === 1 || n === 3 ? n : 0;
  }
  return 0;
}

/**
 * JPEG に置き換えられる画像を集める。
 * DCT(グレー・RGB)と、予測子なし 8bit の Flate(グレー・RGB)。マスク・Decode 配列・CMYK・Indexed・JBIG2/JPX は対象外。
 */
export function imageCandidates(pdf, lib) {
  const { context } = pdf;
  const look = (dict, key) => context.lookup(dict.get(name(lib, key)));
  const images = [];
  const masks = new Set();
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof lib.PDFRawStream) || obj.dict.get(name(lib, "Subtype")) !== name(lib, "Image")) { continue; }
    for (const key of ["SMask", "Mask"]) {
      const mask = obj.dict.get(name(lib, key));
      if (mask instanceof lib.PDFRef) { masks.add(mask); }
    }
    images.push([ref, obj]);
  }
  const found = [];
  for (const [ref, stream] of images) {
    const d = stream.dict;
    if (masks.has(ref) || look(d, "ImageMask") === lib.PDFBool.True || look(d, "Decode") || look(d, "Mask") instanceof lib.PDFArray) { continue; }
    if (stream.contents.length < 2048) { continue; }
    let filter = look(d, "Filter");
    if (filter instanceof lib.PDFArray) { filter = filter.size() === 1 ? context.lookup(filter.get(0)) : null; }
    const kind = filter === name(lib, "DCTDecode") ? "jpeg" : filter === name(lib, "FlateDecode") ? "flate" : "";
    if (!kind) { continue; }
    let parms = look(d, "DecodeParms");
    if (parms instanceof lib.PDFArray) { parms = context.lookup(parms.get(0)); }
    if (parms instanceof lib.PDFDict && (kind === "jpeg" || numberOf(lib, context.lookup(parms.get(name(lib, "Predictor")))) > 1)) { continue; }
    const width = numberOf(lib, look(d, "Width"));
    const height = numberOf(lib, look(d, "Height"));
    const bpc = numberOf(lib, look(d, "BitsPerComponent"));
    const comps = colorComponents(pdf, lib, d.get(name(lib, "ColorSpace")));
    if (!(width > 0 && height > 0) || bpc !== 8 || !comps || width * height > 40e6) { continue; }
    found.push({ ref, stream, kind, width, height, comps, bytes: stream.contents, decode: () => lib.decodePDFRawStream(stream).decode() });
  }
  return found;
}

/** 画像を RGB の JPEG に置き換える(RGB の色空間はそのまま、グレーは DeviceRGB にする)。 */
export function replaceImage(pdf, lib, image, { bytes, width, height }) {
  const d = image.stream.dict;
  d.set(name(lib, "Filter"), name(lib, "DCTDecode"));
  d.set(name(lib, "Width"), lib.PDFNumber.of(width));
  d.set(name(lib, "Height"), lib.PDFNumber.of(height));
  d.set(name(lib, "BitsPerComponent"), lib.PDFNumber.of(8));
  if (image.comps !== 3) { d.set(name(lib, "ColorSpace"), name(lib, "DeviceRGB")); }
  d.delete(name(lib, "DecodeParms"));
  pdf.context.assign(image.ref, lib.PDFRawStream.of(d, bytes));
}

async function inflate(image) {
  try {
    const stream = new Blob([image.bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch { return image.decode(); }
}

async function bitmapOf(source, w, h) {
  const options = { colorSpaceConversion: "none", premultiplyAlpha: "none", resizeWidth: w, resizeHeight: h, resizeQuality: "high" };
  // PDF は JPEG の Exif の向きを使わないので、向きを直さずに読む
  try { return await createImageBitmap(source, { ...options, imageOrientation: "none" }); }
  catch { return createImageBitmap(source, options); }
}

/** ブラウザーで画像を縮小して JPEG にする。 */
export async function recodeImage(image, scale, quality) {
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  let source;
  if (image.kind === "jpeg") {
    source = new Blob([image.bytes], { type: "image/jpeg" });
  } else {
    const raw = await inflate(image);
    const pixels = image.width * image.height;
    if (raw.length < pixels * image.comps) { return null; }
    const rgba = new Uint8ClampedArray(pixels * 4);
    for (let i = 0, j = 0; i < pixels; i++, j += image.comps) {
      const o = i * 4;
      rgba[o] = raw[j];
      rgba[o + 1] = raw[image.comps === 3 ? j + 1 : j];
      rgba[o + 2] = raw[image.comps === 3 ? j + 2 : j];
      rgba[o + 3] = 255;
    }
    source = new ImageData(rgba, image.width, image.height);
  }
  const bitmap = await bitmapOf(source, w, h);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    const bytes = await blobBytes(await canvas.convertToBlob({ type: "image/jpeg", quality }));
    return { bytes, width: bitmap.width, height: bitmap.height };
  } finally { bitmap.close(); }
}

/**
 * 画像を縮小・再圧縮する。長辺は「最大のページの長辺(インチ)× dpi」まで。小さくなったときだけ置き換える。
 * @param recode (image, scale, quality) => {bytes,width,height}|null (試験用に差し替えられる)
 */
export async function reduceImages(pdf, lib, { dpi, quality, recode = recodeImage, progress, signal }) {
  let longest = 0;
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    const unit = numberOf(lib, page.node.lookup(name(lib, "UserUnit"))) || 1;
    longest = Math.max(longest, width * unit / 72, height * unit / 72);
  }
  const maxSide = Math.max(256, Math.round(longest * dpi));
  const images = imageCandidates(pdf, lib);
  let changed = 0;
  for (const [i, image] of images.entries()) {
    signal?.throwIfAborted();
    progress?.(t("cnt_cmp_images", i + 1, images.length));
    const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
    let result = null;
    try { result = await recode(image, scale, quality); } catch (error) { console.warn(error); }
    // 縮小しない画像は、1割以上小さくなるときだけ置き換える(画質の劣化に見合うときだけ)
    if (result && result.bytes.length < image.bytes.length * (scale < 1 ? 1 : 0.9)) {
      replaceImage(pdf, lib, image, result);
      changed++;
    }
  }
  return { images: images.length, changed };
}

/**
 * 圧縮する。level: "lossless" | "images150" | "images100"。
 * 戻り値の bytes が元より大きいこともある(比べるのは呼び出し側)。
 */
export async function compressPdf(bytes, { level = "lossless", recode, progress, signal } = {}) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  let images = null;
  if (level !== "lossless") {
    const dpi = level === "images100" ? 100 : 150;
    images = await reduceImages(pdf, lib, { dpi, quality: dpi === 100 ? 0.7 : 0.8, recode, progress, signal });
  }
  signal?.throwIfAborted();
  progress?.(t("cnt_saving"));
  pruneUnreachable(pdf, lib);
  deflateStreams(pdf, lib);
  return { bytes: await pdf.save(saveOptions), images };
}

/**
 * すべてのページを画像にした PDF を作る(最大の圧縮・白黒)。
 * @param {{dpi:number, gray?:boolean, quality?:number}} o
 */
export async function rasterizePdf(bytes, { dpi, gray = false, quality = 0.8 }, progress, signal) {
  const { loadPdfFromBytes } = await import("../page-export.js");
  const { renderReviewPage, disposeCanvas } = await import("../pdf-review.js");
  const { PDFDocument } = await pdfLib();
  const doc = await loadPdfFromBytes(bytes);
  try {
    const out = await PDFDocument.create();
    for (let n = 1; n <= doc.numPages; n++) {
      signal?.throwIfAborted();
      progress?.(t("cnt_render_page", n, doc.numPages));
      const { canvas, base } = await renderReviewPage(doc, n, { scale: dpi / 72, longest: Infinity });
      try {
        if (gray) { toGray(canvas); }
        const jpeg = await blobBytes(await canvasBlob(canvas, "image/jpeg", quality));
        const image = await out.embedJpg(jpeg);
        out.addPage([base.width, base.height]).drawImage(image, { x: 0, y: 0, width: base.width, height: base.height });
      } finally { disposeCanvas(canvas); }
    }
    signal?.throwIfAborted();
    return await out.save(saveOptions);
  } finally { await doc.loadingTask.destroy(); }
}

function toGray(canvas) {
  const ctx = canvas.getContext("2d");
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i + 1] = d[i + 2] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  }
  ctx.putImageData(image, 0, 0);
}

// ---------------------------------------------------------------------------
// 透かし・ページ番号
// ---------------------------------------------------------------------------

const FONT_STACK = 'system-ui, "Yu Gothic UI", "Yu Gothic", "Hiragino Sans", "Noto Sans CJK JP", sans-serif';

/**
 * 文字を PNG にする(どの文字でも描けるように、ブラウザーのフォントで描く)。
 * @returns {{bytes:Uint8Array, type:"png", px:number, width:number, height:number, descent:number}} 大きさは px 単位
 */
export async function textImage(text, { color = "#000000", px = 160, bold = false } = {}) {
  const font = size => `${bold ? "bold " : ""}${size}px ${FONT_STACK}`;
  const probe = new OffscreenCanvas(1, 1).getContext("2d");
  probe.font = font(px);
  const measured = probe.measureText(text);
  // 横に長すぎるときは、文字を小さく描いて canvas の上限に収める
  const k = Math.min(1, 8000 / (measured.width + px * 0.4));
  const size = Math.max(4, Math.floor(px * k));
  probe.font = font(size);
  const m = probe.measureText(text);
  const pad = Math.ceil(size * 0.1);
  const ascent = Math.ceil(m.fontBoundingBoxAscent || size * 0.9);
  const descent = Math.ceil(m.fontBoundingBoxDescent || size * 0.25);
  const canvas = new OffscreenCanvas(Math.ceil(m.width) + pad * 2, ascent + descent);
  const ctx = canvas.getContext("2d");
  ctx.font = font(size);
  ctx.fillStyle = color;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text, pad, ascent);
  const bytes = await blobBytes(await canvas.convertToBlob({ type: "image/png" }));
  return { bytes, type: "png", px: size, width: canvas.width, height: canvas.height, descent };
}

/**
 * 透かしを置く位置(画面上の座標。左下が原点)。中心を基準に angle 度回した画像の左下の点を返す。
 * position: center | diagonal | tiled | top-left | top-right | bottom-left | bottom-right
 */
export function placements(frame, aspect, position, ratio, tileAngle = 45) {
  const W = frame.width, H = frame.height;
  const angle = position === "diagonal" ? 45 : position === "tiled" ? tileAngle : 0;
  const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
  let w = W * ratio, h = w / aspect;
  if (position !== "tiled") {
    const fit = Math.min(1, 0.95 * W / (w * c + h * s), 0.95 * H / (w * s + h * c));
    w *= fit; h *= fit;
  }
  const at = (cu, cv) => ({ u: cu - (w / 2 * c - h / 2 * s), v: cv - (w / 2 * s + h / 2 * c), w, h, angle });
  const margin = Math.min(W, H) * 0.04;
  switch (position) {
    case "top-left": return [at(margin + w / 2, H - margin - h / 2)];
    case "top-right": return [at(W - margin - w / 2, H - margin - h / 2)];
    case "bottom-left": return [at(margin + w / 2, margin + h / 2)];
    case "bottom-right": return [at(W - margin - w / 2, margin + h / 2)];
    case "tiled": {
      const bw = w * c + h * s, bh = w * s + h * c;
      const gap = Math.max(bw, bh) * 0.35;
      const sx = bw + gap, sy = bh + gap;
      const list = [];
      for (let row = 0, cv = sy / 2; cv - bh / 2 < H && list.length < 600; row++, cv += sy) {
        for (let cu = (row % 2 ? sx : sx / 2) - sx; cu - bw / 2 < W; cu += sx) {
          if (cu + bw / 2 > 0) { list.push(at(cu, cv)); }
        }
      }
      return list;
    }
    default: return [at(W / 2, H / 2)];
  }
}

/**
 * 透かしを付ける。mark は {bytes, type:"png"|"jpg"}(文字は textImage() で PNG にしておく)。
 * @param {{mark:object, position:string, size:number, opacity:number, pages?:string, tileAngle?:number}} o size は幅に対する %
 */
export async function watermarkPdf(bytes, { mark, position = "center", size = 50, opacity = 30, pages = "", tileAngle = 45 }, progress, signal) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const image = mark.type === "png" ? await pdf.embedPng(mark.bytes) : await pdf.embedJpg(mark.bytes);
  const aspect = image.width / image.height;
  const selected = requestedPages(pages, pdf.getPageCount());
  for (const [i, index] of selected.entries()) {
    signal?.throwIfAborted();
    if (i % 20 === 19) { progress?.(t("cnt_processing", i + 1, selected.length)); await tick(); }
    const page = pdf.getPage(index);
    const frame = pageFrame(page, lib);
    for (const p of placements(frame, aspect, position, size / 100, tileAngle)) {
      page.drawImage(image, { ...frame.point(p.u, p.v), width: p.w, height: p.h, rotate: lib.degrees(frame.r + p.angle), opacity: opacity / 100 });
    }
  }
  signal?.throwIfAborted();
  return finish(pdf, lib);
}

/** {n} {total} {date} {file} を置き換える。{n:6} は6桁のゼロ埋め。 */
export function expandTemplate(template, values) {
  return String(template).replace(/\{(n|total|date|file)(?::(\d{1,2}))?\}/g, (_, key, pad) => {
    const value = String(values[key] ?? "");
    return pad && (key === "n" || key === "total") ? value.padStart(Number(pad), "0") : value;
  });
}

/**
 * ページ番号・ヘッダー・フッター。英数字だけなら Helvetica(文字のまま)、それ以外は画像にした文字で描く。
 * @param {{template:string, position:string, start:number, skip:number, countSkipped:boolean, size:number,
 *   margin:number, color:string, pages?:string, file:string, date:string}} o position は "bottom-center" など、margin は mm
 * @param render 文字を画像にする関数(textImage と同じ形)
 */
export async function stampPdf(bytes, o, progress, signal, render = textImage) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const count = pdf.getPageCount();
  const selected = requestedPages(o.pages, count);
  const skip = o.skip || 0;
  const first = o.countSkipped ? o.start : o.start - skip;
  const values = { total: first + count - 1, date: o.date, file: o.file };
  const [vertical, align] = String(o.position || "bottom-center").split("-");
  const color = hexColor(lib, o.color);
  let font = null;
  for (const [i, index] of selected.entries()) {
    signal?.throwIfAborted();
    if (i % 20 === 19) { progress?.(t("cnt_processing", i + 1, selected.length)); await tick(); }
    if (index < skip) { continue; }
    const text = expandTemplate(o.template, { ...values, n: first + index });
    if (!text.trim()) { continue; }
    const page = pdf.getPage(index);
    const f = pageFrame(page, lib);
    const size = o.size / f.unit;
    const margin = Math.min(mm(o.margin) / f.unit, f.height / 3, f.width / 3);
    const baseline = vertical === "top" ? f.height - margin - size * 0.72 : margin;
    const left = width => (align === "left" ? margin : align === "right" ? f.width - margin - width : (f.width - width) / 2);
    if (/^[\x20-\x7e]*$/.test(text)) {
      font ||= await pdf.embedFont(lib.StandardFonts.Helvetica);
      const width = font.widthOfTextAtSize(text, size);
      page.drawText(text, { ...f.point(left(width), baseline), size, font, color, rotate: lib.degrees(f.r) });
    } else {
      const picture = await render(text, { color: o.color, px: Math.max(32, Math.ceil(o.size * 6)) });
      const image = await pdf.embedPng(picture.bytes);
      const k = size / picture.px;
      const width = picture.width * k;
      page.drawImage(image, { ...f.point(left(width), baseline - picture.descent * k), width, height: picture.height * k, rotate: lib.degrees(f.r) });
    }
  }
  signal?.throwIfAborted();
  return finish(pdf, lib);
}

// ---------------------------------------------------------------------------
// 文書のプロパティ
// ---------------------------------------------------------------------------

export const INFO_KEYS = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"];

function infoText(lib, value) {
  return value instanceof lib.PDFString || value instanceof lib.PDFHexString ? value.decodeText() : "";
}

/** 文書情報を読む。{Title, Author, ..., xmp:boolean} */
export async function readInfo(bytes) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const info = pdf.context.lookup(pdf.context.trailerInfo.Info);
  const result = { xmp: pdf.catalog.has(name(lib, "Metadata")) };
  for (const key of INFO_KEYS) {
    result[key] = info instanceof lib.PDFDict ? infoText(lib, pdf.context.lookup(info.get(name(lib, key)))) : "";
  }
  return result;
}

/**
 * 文書情報を書く。clear なら文書情報をまるごと消す。removeXmp なら XMP メタデータも消す。
 * @param {{values:Object<string,string>, clear?:boolean, removeXmp?:boolean}} o
 */
export async function writeInfo(bytes, { values = {}, clear = false, removeXmp = false }) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  if (clear) {
    pdf.context.trailerInfo.Info = undefined;
  } else {
    const info = pdf.getInfoDict();
    for (const key of INFO_KEYS) {
      const value = String(values[key] ?? "").trim();
      if (value) { info.set(name(lib, key), lib.PDFHexString.fromText(value)); } else { info.delete(name(lib, key)); }
    }
    pdf.setModificationDate(new Date());
  }
  if (removeXmp || clear) { pdf.catalog.delete(name(lib, "Metadata")); }
  return finish(pdf, lib);
}

// ---------------------------------------------------------------------------
// しおり
// ---------------------------------------------------------------------------

async function destinationPage(doc, dest) {
  try {
    if (typeof dest === "string") { dest = await doc.getDestination(dest); }
    if (!Array.isArray(dest) || !dest[0]) { return null; }
    return 1 + (typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]));
  } catch { return null; }
}

/** 今のしおりを pdf.js で読む。{rows:[{title, page(1始まり|null), level(1〜3)}], pages} */
export async function readOutline(bytes) {
  const { loadPdfFromBytes } = await import("../page-export.js");
  const doc = await loadPdfFromBytes(bytes);
  try {
    const rows = [];
    const walk = async (items, level) => {
      for (const item of items || []) {
        rows.push({ title: item.title || "", page: await destinationPage(doc, item.dest), level: Math.min(level, 3) });
        await walk(item.items, level + 1);
      }
    };
    await walk(await doc.getOutline(), 1);
    return { rows, pages: doc.numPages };
  } finally { await doc.loadingTask.destroy(); }
}

/** 行の並びを木にする(階層は前の行より2段以上深くしない。空の題名は飛ばす)。 */
export function outlineTree(rows) {
  const root = { children: [] };
  const stack = [root];
  for (const row of rows) {
    const title = String(row.title ?? "").trim();
    if (!title) { continue; }
    const level = Math.max(1, Math.min(Math.trunc(row.level) || 1, stack.length, 3));
    stack.length = level;
    const node = { title, page: row.page || null, children: [] };
    stack[level - 1].children.push(node);
    stack.push(node);
  }
  return root;
}

/** しおりを置き換える(空ならしおりを消す)。リンク先は [ページ /XYZ null null null]。 */
export async function writeOutline(bytes, rows) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const { context, catalog } = pdf;
  const pages = pdf.getPages();
  const N = value => name(lib, value);
  const root = outlineTree(rows);
  const build = (node, parentRef) => {
    const refs = node.children.map(() => context.nextRef());
    let total = 0;
    node.children.forEach((child, i) => {
      if (child.page && !(Number.isInteger(child.page) && child.page >= 1 && child.page <= pages.length)) {
        throw new Error(t("cnt_bm_err_page", child.title, pages.length));
      }
      const dict = context.obj({});
      dict.set(N("Title"), lib.PDFHexString.fromText(child.title));
      dict.set(N("Parent"), parentRef);
      if (i > 0) { dict.set(N("Prev"), refs[i - 1]); }
      if (i < refs.length - 1) { dict.set(N("Next"), refs[i + 1]); }
      if (child.page) { dict.set(N("Dest"), context.obj([pages[child.page - 1].ref, N("XYZ"), null, null, null])); }
      const sub = build(child, refs[i]);
      if (sub.first) {
        dict.set(N("First"), sub.first);
        dict.set(N("Last"), sub.last);
        dict.set(N("Count"), lib.PDFNumber.of(sub.total));
      }
      context.assign(refs[i], dict);
      total += 1 + sub.total;
    });
    return { total, first: refs[0], last: refs.at(-1) };
  };
  if (!root.children.length) {
    catalog.delete(N("Outlines"));
    if (catalog.get(N("PageMode")) === N("UseOutlines")) { catalog.delete(N("PageMode")); }
  } else {
    const rootRef = context.nextRef();
    const top = build(root, rootRef);
    context.assign(rootRef, context.obj({ Type: "Outlines", First: top.first, Last: top.last, Count: top.total }));
    catalog.set(N("Outlines"), rootRef);
    catalog.set(N("PageMode"), N("UseOutlines"));
  }
  return finish(pdf, lib);
}

// ---------------------------------------------------------------------------
// 白紙ページ
// ---------------------------------------------------------------------------

/** 白紙とみなす「白でない画素」の割合の上限。 */
export const BLANK_LIMITS = { strict: 0.0001, normal: 0.001, loose: 0.005 };

/** 白紙のページ(0始まり)を探す。周囲 3% はスキャンの縁として無視する。 */
export async function findBlankPages(bytes, sensitivity, progress, signal) {
  const { loadPdfFromBytes } = await import("../page-export.js");
  const { renderReviewPage, disposeCanvas } = await import("../pdf-review.js");
  const limit = BLANK_LIMITS[sensitivity] ?? BLANK_LIMITS.normal;
  const doc = await loadPdfFromBytes(bytes);
  const blank = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      signal?.throwIfAborted();
      progress?.(t("cnt_blank_checking", n, doc.numPages));
      const { canvas } = await renderReviewPage(doc, n, { scale: 1, longest: 600 });
      try {
        const { width, height } = canvas;
        const x0 = Math.floor(width * 0.03), y0 = Math.floor(height * 0.03);
        const w = width - x0 * 2, h = height - y0 * 2;
        const data = canvas.getContext("2d").getImageData(x0, y0, w, h).data;
        let ink = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29 < 215 * 256) { ink++; }
        }
        if (ink / (w * h) <= limit) { blank.push(n - 1); }
      } finally { disposeCanvas(canvas); }
    }
    return { blank, count: doc.numPages };
  } finally { await doc.loadingTask.destroy(); }
}

/** ページを消す(しおり・注釈など、ほかの内容はそのまま)。 */
export async function removePages(bytes, indexes) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  if (indexes.length >= pdf.getPageCount()) { throw new Error(t("cnt_blank_err_all")); }
  for (const index of [...indexes].sort((a, b) => b - a)) { pdf.removePage(index); }
  return finish(pdf, lib);
}

// ---------------------------------------------------------------------------
// 注釈・フォーム
// ---------------------------------------------------------------------------

export const MARKUP_TYPES = new Set(["Text", "FreeText", "Highlight", "Underline", "StrikeOut", "Squiggly", "Ink", "Square",
  "Circle", "Line", "Polygon", "PolyLine", "Stamp", "Caret", "Popup", "Sound"]);
// 平坦化しない注釈(リンク・ポップアップ・添付ファイル・メディア・墨消しの予定)
const KEEP_LIVE = new Set(["Link", "Popup", "Widget", "FileAttachment", "Sound", "Movie", "Screen", "3D", "RichMedia", "Redact"]);

/**
 * 注釈の見た目(/AP /N)をページに描く命令を作る。描けなければ null。
 * BBox を Matrix で変換した外接矩形を Rect に合わせる行列で、フォーム XObject を描く。
 */
function appearanceOps(pdf, lib, page, annot) {
  const { context } = pdf;
  const N = value => name(lib, value);
  const ap = context.lookup(annot.get(N("AP")));
  if (!(ap instanceof lib.PDFDict)) { return null; }
  let ref = ap.get(N("N"));
  let stream = context.lookup(ref);
  if (stream instanceof lib.PDFDict) {
    const state = annot.get(N("AS"));
    if (!(state instanceof lib.PDFName)) { return null; }
    ref = stream.get(state);
    stream = context.lookup(ref);
  }
  if (!(stream instanceof lib.PDFStream)) { return null; }
  const nums = value => {
    const arr = context.lookup(value);
    return arr instanceof lib.PDFArray ? arr.asArray().map(v => numberOf(lib, context.lookup(v))) : null;
  };
  const bbox = nums(stream.dict.get(N("BBox")));
  const rect = nums(annot.get(N("Rect")));
  if (!bbox || bbox.length !== 4 || !rect || rect.length !== 4 || [...bbox, ...rect].some(v => !Number.isFinite(v))) { return null; }
  const m = nums(stream.dict.get(N("Matrix")));
  const [a, b, c, d, e, f] = m?.length === 6 && m.every(Number.isFinite) ? m : [1, 0, 0, 1, 0, 0];
  const corners = [[bbox[0], bbox[1]], [bbox[2], bbox[1]], [bbox[0], bbox[3]], [bbox[2], bbox[3]]]
    .map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  const [x0, y0, bw, bh] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const [rx, ry] = [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3])];
  const [rw, rh] = [Math.abs(rect[2] - rect[0]), Math.abs(rect[3] - rect[1])];
  if (!(bw > 0 && bh > 0 && rw > 0 && rh > 0)) { return null; }
  if (!(ref instanceof lib.PDFRef)) { ref = context.register(stream); }
  stream.dict.set(N("Type"), N("XObject"));
  stream.dict.set(N("Subtype"), N("Form"));
  const key = page.node.newXObject("Flat", ref);
  const sx = rw / bw, sy = rh / bh;
  return [lib.pushGraphicsState(), lib.concatTransformationMatrix(sx, 0, 0, sy, rx - x0 * sx, ry - y0 * sy), lib.drawObject(key), lib.popGraphicsState()];
}

/**
 * 平坦化する。forms: フォームの入力欄を、annots: 注釈(リンク・添付ファイルなどを除く)を、ページの内容に描き込む。
 * 非表示(Hidden・NoView)の注釈は描かない。見た目を持たない注釈はそのまま残す(フォームの欄は消す)。
 */
export async function flattenPdf(bytes, { forms = true, annots = true }, progress, signal) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const counts = { forms: 0, annots: 0 };
  const pages = pdf.getPages();
  const removed = new Set();
  for (const [i, page] of pages.entries()) {
    signal?.throwIfAborted();
    if (i % 20 === 19) { progress?.(t("cnt_processing", i + 1, pages.length)); await tick(); }
    const ops = [];
    filterAnnots(pdf, lib, (dict, type, ref) => {
      const widget = type === "Widget";
      if (widget ? !forms : !annots || KEEP_LIVE.has(type)) { return true; }
      const hidden = numberOf(lib, pdf.context.lookup(dict.get(name(lib, "F")))) & (2 | 32);
      const drawn = hidden ? null : appearanceOps(pdf, lib, page, dict);
      if (!drawn && !widget) { return true; }
      if (drawn) { ops.push(...drawn); counts[widget ? "forms" : "annots"]++; }
      removed.add(ref);
      return false;
    }, [page]);
    if (ops.length) { page.pushOperators(...ops); }
  }
  // 描き込んだ注釈のポップアップも消す
  filterAnnots(pdf, lib, (dict, type) => type !== "Popup" || !removed.has(dict.get(name(lib, "Parent"))));
  if (forms) { pdf.catalog.delete(name(lib, "AcroForm")); }
  signal?.throwIfAborted();
  return { bytes: await finish(pdf, lib), counts };
}

/**
 * 注釈を消す。{comments, links, forms, files} で種類を選ぶ。消した数を返す。
 */
export async function removeAnnotations(bytes, { comments = true, links = false, forms = false, files = false }) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const counts = { comments: 0, links: 0, forms: 0, files: 0 };
  filterAnnots(pdf, lib, (dict, type) => {
    const kind = MARKUP_TYPES.has(type) ? "comments" : type === "Link" ? "links" : type === "Widget" ? "forms" : type === "FileAttachment" ? "files" : "";
    if (!kind || !{ comments, links, forms, files }[kind]) { return true; }
    counts[kind]++;
    return false;
  });
  if (forms && pdf.catalog.has(name(lib, "AcroForm"))) { pdf.catalog.delete(name(lib, "AcroForm")); }
  return { bytes: await finish(pdf, lib), counts };
}

// ---------------------------------------------------------------------------
// 公開前の情報除去
// ---------------------------------------------------------------------------

function countNameTree(pdf, lib, tree, depth = 0) {
  tree = pdf.context.lookup(tree);
  if (!(tree instanceof lib.PDFDict) || depth > 32) { return 0; }
  const names = pdf.context.lookup(tree.get(name(lib, "Names")));
  let count = names instanceof lib.PDFArray ? Math.floor(names.size() / 2) : 0;
  const kids = pdf.context.lookup(tree.get(name(lib, "Kids")));
  if (kids instanceof lib.PDFArray) { for (const kid of kids.asArray()) { count += countNameTree(pdf, lib, kid, depth + 1); } }
  return count;
}

/**
 * 公開前に隠れた情報を消す。文書情報・XMP・JavaScript(と起動の操作)・添付ファイル・PieceInfo・サムネイル。
 * links / comments でリンクとコメントも消す。消した数を返す。
 */
export async function sanitizePdf(bytes, { links = false, comments = false } = {}) {
  const lib = await pdfLib();
  const pdf = await readPdf(bytes);
  const { context, catalog } = pdf;
  const N = value => name(lib, value);
  const counts = { info: 0, xmp: 0, scripts: 0, files: 0, private: 0, thumbs: 0, links: 0, comments: 0 };
  if (context.trailerInfo.Info) { counts.info = 1; context.trailerInfo.Info = undefined; }
  const names = catalog.lookupMaybe(N("Names"), lib.PDFDict);
  if (names) {
    for (const [key, kind] of [["JavaScript", "scripts"], ["EmbeddedFiles", "files"]]) {
      if (names.has(N(key))) { counts[kind] += Math.max(1, countNameTree(pdf, lib, names.get(N(key)))); names.delete(N(key)); }
    }
    if (!names.keys().length) { catalog.delete(N("Names")); }
  }
  // 関連ファイル(AF)・ポートフォリオの指定(添付ファイルの中身は上で数えている)
  for (const key of ["AF", "Collection"]) { catalog.delete(N(key)); }
  const form = catalog.lookupMaybe(N("AcroForm"), lib.PDFDict);
  if (form?.has(N("XFA"))) { form.delete(N("XFA")); counts.scripts++; }
  const isScript = action => {
    const dict = context.lookup(action);
    if (dict instanceof lib.PDFArray) { return dict.asArray().some(isScript); }
    return dict instanceof lib.PDFDict && [N("JavaScript"), N("Launch")].includes(dict.get(N("S")));
  };
  eachDict(pdf, lib, dict => {
    for (const key of ["OpenAction", "A", "Next"]) {
      if (dict.has(N(key)) && isScript(dict.get(N(key)))) { dict.delete(N(key)); counts.scripts++; }
    }
    for (const [key, kind] of [["AA", "scripts"], ["Metadata", "xmp"], ["PieceInfo", "private"], ["Thumb", "thumbs"]]) {
      if (dict.has(N(key))) { dict.delete(N(key)); counts[kind]++; }
    }
  });
  filterAnnots(pdf, lib, (dict, type) => {
    const kind = type === "FileAttachment" ? "files" : type === "Link" && links ? "links" : comments && MARKUP_TYPES.has(type) ? "comments" : "";
    if (kind) { counts[kind]++; }
    return !kind;
  });
  return { bytes: await finish(pdf, lib), counts };
}
