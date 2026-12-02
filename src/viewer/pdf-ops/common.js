/** PDF 操作の共通部品(pdf-lib を使う処理用)。 */
import { parseOutputPages } from "../ui/output-dialog.js";
import { t } from "../../common/i18n.js";

export const pdfLib = () => import("../../lib/pdf-lib.esm.min.js");
export const saveOptions = { useObjectStreams: true, updateFieldAppearances: false };

/** pdf-lib で読み込む(暗号化された PDF は例外)。 */
export async function readPdf(bytes) {
  const { PDFDocument } = await pdfLib();
  return PDFDocument.load(bytes, { updateMetadata: false });
}

/**
 * ページ指定の文字列("1-3, 5")を 0 始まりの番号の配列にする。空なら全ページ。
 * @param {boolean} required 空を許さない
 */
export function requestedPages(input, count, required = false) {
  const text = String(input ?? "").normalize("NFKC").trim().replace(/[–−ー〜~]/g, "-");
  if (required && !text) { throw new Error(t("pdftoolope_002")); }
  return parseOutputPages(text, count);
}

/** mm → pt */
export const mm = value => value * 72 / 25.4;

/**
 * ページの見えている範囲と回転。画面上の左下を原点とした座標 (u, v) を PDF の座標に直す point() を持つ。
 * width/height は回転後(画面上)の大きさ。
 */
export function pageFrame(page, lib) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const w = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const h = Math.min(media.y + media.height, crop.y + crop.height) - y;
  if (!(w > 0 && h > 0)) { throw new Error(t("pdftoolope_015")); }
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  const unit = page.node.lookupMaybe(lib.PDFName.of("UserUnit"), lib.PDFNumber)?.asNumber() || 1;
  const point = (u, v) => {
    if (r === 90) { return { x: x + w - v, y: y + u }; }
    if (r === 180) { return { x: x + w - u, y: y + h - v }; }
    if (r === 270) { return { x: x + v, y: y + h - u }; }
    return { x: x + u, y: y + v };
  };
  return { x, y, w, h, width: r % 180 ? h : w, height: r % 180 ? w : h, r, unit, point };
}

/** 用紙サイズ(pt, 縦向き)。 */
export const PAPER = {
  a3: [841.89, 1190.55], a4: [595.28, 841.89], a5: [419.53, 595.28],
  b4: [728.5, 1031.81], b5: [515.91, 728.5], letter: [612, 792], legal: [612, 1008],
};

export function throwIfAborted(signal) { signal?.throwIfAborted(); }
