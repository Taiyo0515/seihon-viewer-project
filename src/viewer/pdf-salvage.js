/**
 * 0.22.3: 参照表(xref)も末尾の情報(trailer)も無い・読めない PDF から、中の部品(「n g obj … endobj」)を
 * 探し出して、新しい参照表と末尾の情報を付け直す(PDF ツール「PDFの構造を修復」の3段目。B24)。
 *
 * - 部品は、ファイルの頭から「数 数 obj」を探して見つける(同じ番号が何度もあれば後のもの = 追記された新しい版)。
 * - 本の表紙にあたる情報(/Type /Catalog)を探し、見つからなければ、ページの束(/Type /Pages)か、
 *   ばらばらのページ(/Type /Page)から作る。
 * - 元のデータは書き換えず、後ろに足した部品・参照表・末尾の情報だけを付ける(位置は元のデータの中の位置のまま)。
 * 出来上がりは、そのあと PDF.js で読み直して、きれいな PDF に作り直す(document-processing.js)。
 */

const OBJ_RE = /(\d+)\s+(\d+)\s+obj\b/g;

/** バイト列を 1バイト = 1文字 の文字列にする(位置がバイトの位置と一致する) */
function latin1(bytes) {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return out;
}

/**
 * @param {Uint8Array} bytes
 * @returns {{bytes: Uint8Array, objects: number, madeCatalog: boolean}|null} 付け直した PDF。部品が無ければ null
 */
export function salvagePdf(bytes) {
  const text = latin1(bytes);
  /** 番号 → {offset, gen, body} */
  const objects = new Map();
  for (const m of text.matchAll(OBJ_RE)) {
    const num = Number(m[1]);
    const gen = Number(m[2]);
    if (!Number.isSafeInteger(num) || num <= 0 || num > 10_000_000) {
      continue;
    }
    // 直前が数字・英字なら、別の語の途中(例: "12 0 obj" の前の "1")なので使わない
    const before = m.index > 0 ? text[m.index - 1] : "\n";
    if (/[0-9A-Za-z]/.test(before)) {
      continue;
    }
    const end = text.indexOf("endobj", m.index);
    const body = end > 0 ? text.slice(m.index, end) : text.slice(m.index, m.index + 4096);
    objects.set(num, { offset: m.index, gen, body });
  }
  if (!objects.size) {
    return null;
  }
  const isType = (body, type) => new RegExp(`/Type\\s*/${type}(?![A-Za-z])`).test(body);
  let root = null;
  for (const [num, o] of objects) {
    if (isType(o.body, "Catalog")) {
      root = num;
    }
  }
  const extra = [];
  let next = Math.max(...objects.keys()) + 1;
  let madeCatalog = false;
  if (root === null) {
    // ページの束のうち、親の無いもの(いちばん上)を探す。無ければ、ばらばらのページから束を作る
    let pagesRoot = null;
    for (const [num, o] of objects) {
      if (isType(o.body, "Pages") && !/\/Parent\s+\d+\s+\d+\s+R/.test(o.body)) {
        pagesRoot = num;
      }
    }
    if (pagesRoot === null) {
      const pages = [...objects].filter(([, o]) => isType(o.body, "Page")).map(([num]) => num).sort((a, b) => a - b);
      if (!pages.length) {
        return null;
      }
      pagesRoot = next++;
      extra.push(`${pagesRoot} 0 obj\n<< /Type /Pages /Kids [${pages.map(n => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`);
    }
    root = next++;
    extra.push(`${root} 0 obj\n<< /Type /Catalog /Pages ${pagesRoot} 0 R >>\nendobj\n`);
    madeCatalog = true;
  }
  // 後ろに足す部品と、新しい参照表・末尾の情報
  const parts = [];
  let offset = bytes.length;
  const pad = "\n";
  parts.push(pad);
  offset += pad.length;
  for (const chunk of extra) {
    const num = Number(chunk.split(" ", 1)[0]);
    objects.set(num, { offset, gen: 0, body: chunk });
    parts.push(chunk);
    offset += chunk.length;
  }
  const size = Math.max(...objects.keys()) + 1;
  const rows = ["0000000000 65535 f \n"];
  for (let n = 1; n < size; n++) {
    const o = objects.get(n);
    rows.push(o ? `${String(o.offset).padStart(10, "0")} ${String(Math.min(o.gen, 65535)).padStart(5, "0")} n \n` : "0000000000 65535 f \n");
  }
  const xrefAt = offset;
  parts.push(`xref\n0 ${size}\n${rows.join("")}trailer\n<< /Size ${size} /Root ${root} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  const tail = new TextEncoder().encode(parts.join(""));
  const out = new Uint8Array(bytes.length + tail.length);
  out.set(bytes, 0);
  out.set(tail, bytes.length);
  return { bytes: out, objects: objects.size, madeCatalog };
}
