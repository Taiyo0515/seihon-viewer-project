/**
 * ページ整理(並べ替え・回転・削除・複製・空白ページ・結合)の出力を pdf-lib で作る。
 * 画面に依存しない純粋な処理(node でも試せるよう、pdf-lib は呼び出し側から受け取る)。
 *
 * 並びの各要素:
 *  - 原本のページ: { src: 原本の番号, page: 0 始まりのページ番号, rot: 追加の回転(0/90/180/270) }
 *  - 空白ページ: { blank: { w, h }, rot }   w/h は回転前の大きさ(pt)
 */

/** 角度を 0 / 90 / 180 / 270 にそろえる。 */
export const normalizeAngle = angle => ((Math.round((Number(angle) || 0) / 90) * 90) % 360 + 360) % 360;

/**
 * 並び(groups の各要素が1つの出力 PDF)から PDF を作る。原本は1回ずつだけ読み込む。
 * @param lib pdf-lib のモジュール
 * @param {{bytes: Uint8Array}[]} sources 原本
 * @param {object[][]} groups 出力ごとのページの並び
 * @param {{signal?: AbortSignal, onProgress?: (done:number, total:number) => void, saveOptions?: object,
 *   yieldToUi?: () => Promise<void>}} options
 * @returns {Promise<Uint8Array[]>} groups と同じ順の PDF データ
 */
export async function buildOrganizedPdfs(lib, sources, groups, { signal, onProgress, saveOptions = {}, yieldToUi } = {}) {
  const { PDFDocument, degrees } = lib;
  const used = [...new Set(groups.flat().filter(item => !item.blank).map(item => item.src))].sort((a, b) => a - b);
  // 暗号化・破損は最初にまとめて検出する(途中まで作ってから失敗しないように)
  const loaded = new Map();
  for (const index of used) {
    signal?.throwIfAborted();
    const source = sources[index];
    if (!source) { throw new Error(`source ${index} is missing`); }
    loaded.set(index, await PDFDocument.load(source.bytes, { updateMetadata: false }));
  }
  // 文書名は、使われている最初の原本から引き継ぐ
  const title = used.length ? loaded.get(used[0]).getTitle() || "" : "";
  const total = groups.reduce((sum, group) => sum + group.length, 0);
  let done = 0;
  const outputs = [];
  for (const group of groups) {
    signal?.throwIfAborted();
    const out = await PDFDocument.create();
    // 原本ごとに1回で複製する(同じページが2回あっても、別々のページとして複製される)
    const copied = new Map();
    for (const index of used) {
      const wanted = group.filter(item => !item.blank && item.src === index).map(item => item.page);
      if (wanted.length) { copied.set(index, await out.copyPages(loaded.get(index), wanted)); }
    }
    const cursor = new Map();
    for (const item of group) {
      const delta = normalizeAngle(item.rot);
      if (item.blank) {
        const page = out.addPage([item.blank.w, item.blank.h]);
        if (delta) { page.setRotation(degrees(delta)); }
      } else {
        const at = cursor.get(item.src) || 0;
        cursor.set(item.src, at + 1);
        const page = out.addPage(copied.get(item.src)[at]);
        if (delta) { page.setRotation(degrees((normalizeAngle(page.getRotation().angle) + delta) % 360)); }
      }
      done++;
      if (done % 50 === 0) { onProgress?.(done, total); await yieldToUi?.(); signal?.throwIfAborted(); }
    }
    if (title) { out.setTitle(title); }
    outputs.push(await out.save(saveOptions));
    onProgress?.(done, total);
    await yieldToUi?.();
  }
  return outputs;
}
