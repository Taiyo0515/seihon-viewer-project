/**
 * 製本用 PDF の作成(計画は bookbinding.js)。
 *
 * - ページの抜き出しと並べ替えは PDF.js のページ抽出機能で行う(元のテキスト・ベクター・画像のまま。暗号化も外れる)。
 * - 白紙の挿入と面付けは pdf-lib で行う。面付けでは元のページをそのまま「部品」として用紙に配置するので、
 *   再ラスタライズ(画像化)はしない。
 * - 面付けすると、ページの注釈(書き込み・フォームの入力内容など)は、印刷される見た目をページに描き込んでから配置する。
 * - 0.9 の「印刷互換性重視」を選んだときだけ、でき上がった面(印刷用紙まるごと)を rasterizePdf() で
 *   任意に画像化する(通常の出力では画像化しない)。
 */

import { blankPdfBytes, editedDocumentBytes, loadPdfFromBytes } from "./page-export.js";
import { imposition, placeInCell, sheetSides } from "./bookbinding.js";
import { applyRasterTone, chooseRasterEncoding, inkStats, normalizeToneLevel } from "./raster-tone.js";
import { t } from "../common/i18n.js";

let libPromise = null;
function pdfLib() {
  libPromise ||= import("../lib/pdf-lib.esm.min.js");
  return libPromise;
}

/** 画像化するときの JPEG の品質(0.13.0 で 0.92 → 0.95。輪郭まわりのにじみを減らす) */
const JPEG_QUALITY = 0.95;
/** PNG がこれを超えたら、JPEG のほうが小さくないか確かめる(文字の面としては想定外に大きい) */
const PNG_DIRECT_LIMIT = 24 * 1024 * 1024;
/** Chrome の Canvas の1辺の上限 */
const MAX_CANVAS_SIDE = 16384;

/**
 * 面を画像にするときの画素数。1辺が上限を超えるときは、縦横の比率を保ったまま縮める
 * (以前は縦横を別々に切っていたため、超高 dpi で絵がゆがんだ)。
 * @returns {{width:number, height:number, scale:number}}
 */
export function rasterPixels(width, height, dpi) {
  const scale = dpi / 72;
  const fit = Math.min(1, MAX_CANVAS_SIDE / (width * scale), MAX_CANVAS_SIDE / (height * scale));
  return {
    width: Math.max(1, Math.round(width * scale * fit)),
    height: Math.max(1, Math.round(height * scale * fit)),
    scale: scale * fit,
  };
}

function canvasBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

/**
 * 面を画像にする。文字中心で色の少ない面は PNG(可逆。JPEG より小さく、輪郭がにじまない)、
 * 写真・スキャンのざらつきがある面は JPEG にする。
 * @returns {Promise<{kind:"png"|"jpeg", bytes:Uint8Array}>}
 */
async function encodeRaster(canvas, stats) {
  if (chooseRasterEncoding(stats) === "png") {
    const png = await canvasBlob(canvas, "image/png");
    if (!png) {
      throw new Error(t("bookbindin_097"));
    }
    if (png.size <= PNG_DIRECT_LIMIT) {
      return { kind: "png", bytes: new Uint8Array(await png.arrayBuffer()) };
    }
    // 分類が外れて PNG が大きくなったときだけ、JPEG と比べて小さいほうにする
    const jpeg = await canvasBlob(canvas, "image/jpeg", JPEG_QUALITY);
    if (jpeg && jpeg.size < png.size) {
      return { kind: "jpeg", bytes: new Uint8Array(await jpeg.arrayBuffer()) };
    }
    return { kind: "png", bytes: new Uint8Array(await png.arrayBuffer()) };
  }
  const jpeg = await canvasBlob(canvas, "image/jpeg", JPEG_QUALITY);
  if (!jpeg) {
    throw new Error(t("bookbindin_097"));
  }
  return { kind: "jpeg", bytes: new Uint8Array(await jpeg.arrayBuffer()) };
}

/**
 * 開いている文書から、指定のページを指定の順に並べた PDF を作る(暗号化なし)。
 * @param {PDFDocumentProxy} doc
 * @param {number[]} order 出力順の 0始まりのページ番号(重複なし)
 */
async function extractInOrder(doc, order, edited = null) {
  const sorted = [...order].sort((a, b) => a - b);
  const position = new Map(order.map((pageIndex, pos) => [pageIndex, pos]));
  // 空白の1ページを末尾に足して「複数の文書の結合」として書き出す(元の暗号化を引き継がないため)。足したページは後で消す
  // フォームの入力内容などを書き込んでいれば、それを反映した文書から抜き出す
  const bytes = await doc.extractPages([
    { document: edited, includePages: sorted, pageIndices: sorted.map(i => position.get(i)) },
    { document: blankPdfBytes(), pageIndices: [order.length] },
  ]);
  if (!bytes?.length) {
    throw new Error(t("bookbindin_098"));
  }
  const { PDFDocument } = await pdfLib();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  pdf.removePage(pdf.getPageCount() - 1);
  // pdf-lib 1.17.1 は removePage の後にページの一覧を作り直さないため、ここで作り直させる
  pdf.pageCache?.invalidate?.();
  if (pdf.getPages().length !== order.length) {
    throw new Error(t("bookbindin_099"));
  }
  return pdf;
}

/** 注釈の「印刷される見た目」をページの内容に描き込み、注釈を取り除く */
async function flattenAnnotations(pdf) {
  const lib = await pdfLib();
  const { PDFName, PDFDict, PDFArray, PDFStream, PDFRef, PDFNumber } = lib;
  const { pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = lib;
  const ctx = pdf.context;
  for (const page of pdf.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) {
      continue;
    }
    const ops = [];
    for (let i = 0; i < annots.size(); i++) {
      try {
        const annot = annots.lookupMaybe(i, PDFDict);
        if (!annot) {
          continue;
        }
        const subtype = annot.lookupMaybe(PDFName.of("Subtype"), PDFName)?.asString();
        if (subtype === "/Popup" || subtype === "/Link") {
          continue;
        }
        const flags = annot.lookupMaybe(PDFName.of("F"), PDFNumber)?.asNumber() ?? 0;
        if (flags & 2 || !(flags & 4)) {
          continue; // 非表示、または印刷しない注釈
        }
        const ap = annot.lookupMaybe(PDFName.of("AP"), PDFDict);
        if (!ap) {
          continue;
        }
        let entry = ap.get(PDFName.of("N"));
        let stream = entry instanceof PDFRef ? ctx.lookup(entry) : entry;
        if (stream instanceof PDFDict && !(stream instanceof PDFStream)) {
          const state = annot.lookupMaybe(PDFName.of("AS"), PDFName);
          if (!state) {
            continue;
          }
          entry = stream.get(state);
          stream = entry instanceof PDFRef ? ctx.lookup(entry) : entry;
        }
        if (!(stream instanceof PDFStream)) {
          continue;
        }
        const ref = entry instanceof PDFRef ? entry : ctx.register(stream);
        stream.dict.set(PDFName.of("Type"), PDFName.of("XObject"));
        stream.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
        const rectArr = annot.lookupMaybe(PDFName.of("Rect"), PDFArray);
        const bboxArr = stream.dict.lookupMaybe(PDFName.of("BBox"), PDFArray);
        if (!rectArr || !bboxArr) {
          continue;
        }
        const nums = arr => arr.asArray().map(o => (o instanceof PDFNumber ? o.asNumber() : Number(ctx.lookup(o)?.asNumber?.() ?? 0)));
        const [rx1, ry1, rx2, ry2] = nums(rectArr);
        const rect = { x: Math.min(rx1, rx2), y: Math.min(ry1, ry2), w: Math.abs(rx2 - rx1), h: Math.abs(ry2 - ry1) };
        const [bx1, by1, bx2, by2] = nums(bboxArr);
        const matrixArr = stream.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray);
        const [a, b, c, d, e, f] = matrixArr ? nums(matrixArr) : [1, 0, 0, 1, 0, 0];
        // 見た目の枠(BBox)を Matrix で変換した範囲を、注釈の位置(Rect)に合わせる(PDF の仕様 12.5.5)
        const corners = [
          [bx1, by1],
          [bx2, by1],
          [bx1, by2],
          [bx2, by2],
        ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
        const minX = Math.min(...corners.map(p => p[0]));
        const maxX = Math.max(...corners.map(p => p[0]));
        const minY = Math.min(...corners.map(p => p[1]));
        const maxY = Math.max(...corners.map(p => p[1]));
        const sx = maxX - minX > 0 ? rect.w / (maxX - minX) : 1;
        const sy = maxY - minY > 0 ? rect.h / (maxY - minY) : 1;
        page.node.normalize();
        const name = page.node.newXObject("SeihonAnnot", ref);
        ops.push(
          pushGraphicsState(),
          concatTransformationMatrix(sx, 0, 0, sy, rect.x - minX * sx, rect.y - minY * sy),
          drawObject(name),
          popGraphicsState()
        );
      } catch (e) {
        console.warn("[製本ビューア] 注釈を描き込めませんでした", e);
      }
    }
    if (ops.length) {
      page.pushOperators(...ops);
    }
    page.node.delete(PDFName.of("Annots"));
  }
}

function setMetadata(pdf, title) {
  pdf.setTitle(title);
  pdf.setCreator(t("extShortName"));
  pdf.setProducer(t("bookbindin_100"));
  pdf.setCreationDate(new Date());
  pdf.setModificationDate(new Date());
}

/**
 * 0.9: 製本用 PDF を「印刷互換性重視」で作るとき、1面(印刷用紙まるごと)を画像にして、
 * 画像だけの PDF を作り直す。ページの大きさ・配置・順序は元の(画像化する前の)PDF と同じ。
 * @param {Uint8Array} bytes 画像化する前の PDF
 * @param {object} o
 * @param {number} o.dpi 画像の細かさ(面の 72pt = 1in をdpi で割った倍率)
 * @param {"none"|"standard"|"strong"} [o.tone] 文字の濃度補正(0.13.0。初期値は補正なし)
 * @param {(message:string) => void} [o.progress]
 * @returns {Promise<import("../../lib/pdf-lib.esm.min.js").PDFDocument>}
 */
export async function rasterizePdf(bytes, { dpi, tone = "none", progress }) {
  const doc = await loadPdfFromBytes(bytes);
  const { PDFDocument } = await pdfLib();
  const out = await PDFDocument.create();
  const level = normalizeToneLevel(tone);
  const count = doc.numPages;
  try {
    for (let i = 1; i <= count; i++) {
      progress?.(t("bookbindin_101", i, count));
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const pixels = rasterPixels(vp.width, vp.height, dpi);
      const canvas = document.createElement("canvas");
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, viewport: page.getViewport({ scale: pixels.scale }), background: "#ffffff" }).promise;
      // 濃度補正と圧縮方式は、補正する前の画素から決める。
      // 補正・判定に失敗しても、画像化そのものは止めない(以前と同じ JPEG の経路で続ける)
      let stats = null;
      try {
        stats = inkStats(canvas, ctx);
      } catch (e) {
        console.warn("[製本ビューア] 面の内容を調べられませんでした", e);
      }
      if (level !== "none") {
        try {
          applyRasterTone(canvas, level, stats);
        } catch (e) {
          console.warn("[製本ビューア] 文字の濃度補正を行えませんでした", e);
        }
      }
      const image = await encodeRaster(canvas, stats);
      canvas.width = canvas.height = 0;
      const img = image.kind === "png" ? await out.embedPng(image.bytes) : await out.embedJpg(image.bytes);
      out.addPage([vp.width, vp.height]).drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
      page.cleanup?.();
    }
  } finally {
    await doc.loadingTask?.destroy().catch(() => {});
  }
  return out;
}

/**
 * 製本用の PDF を作る。
 * @param {object} o
 * @param {PDFDocumentProxy} o.doc 開いている文書
 * @param {object} o.plan planBook() の結果
 * @param {{width:number,height:number}} o.refSize 白紙の大きさ(基準のページの大きさ)
 * @param {boolean} o.impose 面付けする
 * @param {"ltr"|"rtl"} o.direction 綴じ方向
 * @param {{width:number,height:number,label:string}} o.paper 用紙(横向き)
 * @param {"short"|"long"} o.duplex 両面の綴じ方向
 * @param {"separate"|"append"|"none"} o.obiOutput 付属の出力
 * @param {{book:string, imposed:string, obi:string, front?:string, back?:string}} o.fileNames
 * @param {number} [o.signatureSheets] 分冊: 1冊あたりの用紙の枚数(0 = 1冊)
 * @param {boolean} [o.manualDuplex] 手動両面: 表面だけ・裏面だけの2ファイル("imposed-front" / "imposed-back")に分ける
 * @param {boolean} [o.reverseBacks] 手動両面で、裏面の並びを逆順にする
 * @param {boolean} [o.foldMarks] 表面の折り目に短い印を入れる(分冊のときは冊の番号も)
 * @param {boolean} [o.onlyFirstSheet] 試し刷り: 用紙1枚目(表+裏)だけ作る。付属は作らない
 * @param {number} [o.gutterMm] 綴じ代(mm)。折り目側に余白を取り、ページをその分縮めて外へ寄せる
 * @param {(message:string) => void} [o.progress]
 * @param {boolean} [o.includeEdits] 書き込み・フォームの入力を反映する(初期値 true。パスワード付きの PDF では false)
 * @param {{dpi:number, tone?:"none"|"standard"|"strong"}|null} [o.rasterize] 0.9: 「印刷互換性重視」で出すとき、1面まるごとを dpi の画像にする
 * @returns {Promise<Array<{kind:string, fileName:string, bytes:Uint8Array, pages:number}>>}
 */
export async function buildBookbindingFiles(o) {
  const { doc, plan, refSize, impose, direction, paper, duplex, obiOutput, fileNames, includeEdits = true } = o;
  const progress = o.progress || (() => {});
  const lib = await pdfLib();
  const { PDFDocument, degrees, Duplex, PrintScaling, rgb, StandardFonts, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } = lib;
  const files = [];

  // ---- 1. 本体(最初のページ + 本文 + 最後のページ)を読む順に並べ、白紙を入れる ----
  progress(t("bookbindin_102"));
  const edited = includeEdits ? await editedDocumentBytes(doc) : null;
  const order = plan.sequence.filter(s => s.kind === "page").map(s => s.pageIndex);
  const book = await extractInOrder(doc, order, edited);
  plan.sequence.forEach((item, index) => {
    if (item.kind === "blank") {
      book.insertPage(index, [refSize.width, refSize.height]);
    }
  });
  if (book.getPageCount() !== plan.N) {
    throw new Error(t("bookbindin_103", book.getPageCount(), plan.N));
  }

  // ---- 付属(表紙・裏表紙・帯・折り返し・しおり) ----
  // 試し刷り(onlyFirstSheet)では付属を作らない。手動両面では「同梱」ができないので別ファイルにする
  const testOnly = !!(impose && o.onlyFirstSheet);
  const manualDuplex = !!(impose && o.manualDuplex);
  const effObiOutput = manualDuplex && obiOutput === "append" ? "separate" : obiOutput;
  let obiPdf = null;
  if (plan.obi.length && effObiOutput !== "none" && !testOnly) {
    progress(t("bookbindin_104"));
    obiPdf = await extractInOrder(doc, plan.obi, edited);
  }

  /** @type {Array<{pdf:any, kind:string, name:string, duplexMode?:string}>} */
  const outputs = [];
  if (!impose) {
    outputs.push({ pdf: book, kind: "book", name: fileNames.book });
  } else {
    // ---- 2. 面付け ----
    progress(t("bookbindin_105"));
    await flattenAnnotations(book);
    const pages = book.getPages();
    const blank = new Set(plan.sequence.map((s, i) => (s.kind === "blank" ? i : -1)).filter(i => i >= 0));
    const W = paper.width;
    const H = paper.height;
    // 綴じ代(折り目側の余白)。0 なら従来どおり
    const gutter = Math.max(0, Number(o.gutterMm) || 0) * 72 / 25.4;
    const signatureSheets = Math.max(0, Math.floor(Number(o.signatureSheets) || 0));
    let sheets = imposition(plan.N, direction, { signatureSheets });
    if (testOnly) {
      sheets = sheets.slice(0, 1);
    }
    const sidesOf = sheets.map(sheet => sheetSides(sheet, duplex));
    const gray = rgb(0.5, 0.5, 0.5);
    const markLen = (6 * 72) / 25.4;

    // 指定の面(front / back)だけを持つ(または表裏を交互に持つ "both")PDF を作る
    const makeImposed = async which => {
      const main = await PDFDocument.create();
      // 使うページだけを部品として取り込む(部品は文書ごとに取り込む必要がある)
      const needed = new Set();
      for (const sd of sidesOf) {
        if (which !== "back") {
          sd.front.forEach(p => needed.add(p - 1));
        }
        if (which !== "front") {
          sd.back.forEach(p => needed.add(p - 1));
        }
      }
      const embedded = new Map();
      for (const i of needed) {
        if (blank.has(i) || !pages[i]) {
          continue;
        }
        const page = pages[i];
        const box = page.getCropBox();
        try {
          const [emb] = await main.embedPages([page], [
            { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height },
          ]);
          embedded.set(i, { emb, box, rotate: ((page.getRotation().angle % 360) + 360) % 360 });
        } catch (e) {
          // 中身の無いページなどは白紙として扱う
          console.warn("[製本ビューア] ページを配置できませんでした", i + 1, e);
        }
      }
      const draw = (sheet, position, cellIndex, extraRotate) => {
        const item = embedded.get(position - 1);
        if (!item) {
          return;
        }
        const { emb, box } = item;
        const rot = (item.rotate + extraRotate) % 360;
        const w = box.width;
        const h = box.height;
        const dw = rot % 180 ? h : w;
        const dh = rot % 180 ? w : h;
        const halfW = W / 2;
        // 折り目の側(左の枠は右端、右の枠は左端)に綴じ代を取る
        const cellW = halfW - gutter;
        const cellX = cellIndex * halfW + (cellIndex === 0 ? 0 : gutter);
        const place = placeInCell(dw, dh, cellW, H, o.fit || "fit");
        const s = place.s;
        const X = cellX + place.x;
        const Y = place.y;
        // pdf-lib の rotate は左下を中心に反時計回り。表示上の回転(時計回り)に合わせて位置を補正する
        let x = X;
        let y = Y;
        let r = 0;
        if (rot === 90) {
          y = Y + w * s;
          r = -90;
        } else if (rot === 180) {
          x = X + w * s;
          y = Y + h * s;
          r = 180;
        } else if (rot === 270) {
          x = X + h * s;
          r = 90;
        }
        if (place.clip) {
          // 枠からはみ出す分は切る(隣のページや折り目にかからないように)
          sheet.pushOperators(pushGraphicsState(), rectangle(cellX, 0, cellW, H), clip(), endPath());
          sheet.drawPage(emb, { x, y, xScale: s, yScale: s, rotate: degrees(r) });
          sheet.pushOperators(popGraphicsState());
        } else {
          sheet.drawPage(emb, { x, y, xScale: s, yScale: s, rotate: degrees(r) });
        }
      };
      const font = o.foldMarks && signatureSheets > 0 ? await main.embedFont(StandardFonts.Helvetica) : null;
      const drawFoldMarks = (page, sheet) => {
        const line = (y1, y2) => page.drawLine({ start: { x: W / 2, y: y1 }, end: { x: W / 2, y: y2 }, thickness: 0.3, color: gray });
        line(H, H - markLen);
        line(0, markLen);
        // 分冊: 各冊の最初の用紙の、下の折り目の印の脇に冊の番号を小さく入れる
        if (font && sheet.sheetInSignature === 1) {
          page.drawText(String(sheet.signature), { x: W / 2 + 2, y: markLen + 1.5, size: 6, font, color: gray });
        }
      };
      let order = sheets.map((_, i) => i);
      if (which === "back" && o.reverseBacks) {
        order = order.reverse();
      }
      for (const i of order) {
        const sheet = sheets[i];
        const sides = sidesOf[i];
        if (which !== "back") {
          const f = main.addPage([W, H]);
          draw(f, sides.front[0], 0, 0);
          draw(f, sides.front[1], 1, 0);
          if (o.foldMarks) {
            drawFoldMarks(f, sheet);
          }
        }
        if (which !== "front") {
          const b = main.addPage([W, H]);
          // 長辺とじでは、裏面を左右入れ替えて180度回して作る(プレビューと同じ並び)
          draw(b, sides.back[0], 0, sides.backRotate);
          draw(b, sides.back[1], 1, sides.backRotate);
        }
      }
      // 印刷の設定の目安(対応している印刷画面では、この設定が初期値になる)
      const prefs = main.catalog.getOrCreateViewerPreferences();
      prefs.setDuplex(which === "both" ? (duplex === "long" ? Duplex.DuplexFlipLongEdge : Duplex.DuplexFlipShortEdge) : Duplex.Simplex);
      prefs.setPrintScaling(PrintScaling.None);
      return main;
    };

    if (manualDuplex) {
      const base = fileNames.imposed || "imposed.pdf";
      const frontName = fileNames.front || base.replace(/(\.pdf)?$/i, "_front.pdf");
      const backName = fileNames.back || base.replace(/(\.pdf)?$/i, "_back.pdf");
      outputs.push({ pdf: await makeImposed("front"), kind: "imposed-front", name: frontName, duplexMode: "simplex" });
      outputs.push({ pdf: await makeImposed("back"), kind: "imposed-back", name: backName, duplexMode: "simplex" });
    } else {
      outputs.push({ pdf: await makeImposed("both"), kind: "imposed", name: fileNames.imposed, duplexMode: "duplex" });
    }
  }

  // ---- 3. 付属を本体の後ろに同梱する場合 ----
  if (obiPdf && effObiOutput === "append") {
    const main = outputs[0].pdf;
    const copied = await main.copyPages(obiPdf, obiPdf.getPageIndices());
    for (const p of copied) {
      main.addPage(p);
    }
  }

  for (const out of outputs) {
    let main = out.pdf;
    progress(t("bookbindin_073"));
    if (o.rasterize) {
      // 0.9: 印刷互換性重視。でき上がった面(印刷用紙まるごと)を画像にして載せ直す
      progress(t("bookbindin_106"));
      const bytes = await main.save({ useObjectStreams: false });
      main = await rasterizePdf(bytes, { dpi: o.rasterize.dpi, tone: o.rasterize.tone, progress });
      // 文書を作り直したので、印刷の設定(倍率100%・面付け版は両面の向き)を付け直す
      const rasterPrefs = main.catalog.getOrCreateViewerPreferences();
      rasterPrefs.setPrintScaling(PrintScaling.None);
      if (out.duplexMode === "duplex") {
        rasterPrefs.setDuplex(duplex === "long" ? Duplex.DuplexFlipLongEdge : Duplex.DuplexFlipShortEdge);
      } else if (out.duplexMode === "simplex") {
        rasterPrefs.setDuplex(Duplex.Simplex);
      }
    }
    setMetadata(main, out.name.replace(/\.pdf$/i, ""));
    files.push({ kind: out.kind, fileName: out.name, bytes: await main.save({ useObjectStreams: true }), pages: main.getPageCount() });
  }
  if (obiPdf && effObiOutput === "separate") {
    let obiOut = obiPdf;
    if (o.rasterize) {
      progress(t("bookbindin_107"));
      obiOut = await rasterizePdf(await obiPdf.save({ useObjectStreams: false }), { dpi: o.rasterize.dpi, tone: o.rasterize.tone, progress });
      obiOut.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
    }
    const obiName = fileNames.obi;
    setMetadata(obiOut, obiName.replace(/\.pdf$/i, ""));
    files.push({ kind: "obi", fileName: obiName, bytes: await obiOut.save({ useObjectStreams: true }), pages: obiOut.getPageCount() });
  }
  return files;
}

/**
 * ページの見た目の大きさ(回転を反映)を調べる。
 * @returns {Promise<Array<{width:number,height:number}>>} pageIndices の順
 */
export async function pageDisplaySizes(doc, pageIndices) {
  const out = [];
  for (const i of pageIndices) {
    const page = await doc.getPage(i + 1);
    const vp = page.getViewport({ scale: 1 });
    out.push({ width: vp.width, height: vp.height });
  }
  return out;
}
