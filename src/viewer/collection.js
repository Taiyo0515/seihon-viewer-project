import { editedCollectionPdf } from "./collection-edit.js";
/**
 * ページ収集(裏で溜めておき、まとめて取り出す)。
 *
 * - 収集の内容は IndexedDB に保存するので、ブラウザを閉じても残る。複数の PDF をまたげる。
 * - 元の PDF のデータも保存する(同じ PDF は内容の指紋で見分けて1回だけ保存)。
 * - どのタブで変更しても、開いているすべてのビューアの表示が更新される。
 */

import {
  addCollectionItems,
  clearCollection,
  getCollection,
  getPdfBytes,
  onDataChanged,
  removeCollectionItems,
} from "../common/db.js";
import { baseName } from "../common/files.js";
import { sourceIndex, viewPageCount } from "./page-map.js";
import { t } from "../common/i18n.js";

export class Collection {
  /**
   * @param {object} o
   * @param {object} o.app
   * @param {object} o.docSource
   * @param {object} o.pageCopy ページのコピー・書き出し(page-copy.js)
   * @param {object} o.toast
   * @param {() => object} o.getSettings
   * @param {() => void} o.onShowPanel 「収集を表示」が押されたとき
   */
  constructor({ app, docSource, pageCopy, toast, getSettings, onShowPanel }) {
    this.app = app;
    this.docSource = docSource;
    this.pageCopy = pageCopy;
    this.toast = toast;
    this.getSettings = getSettings;
    this.onShowPanel = onShowPanel;
    this.items = [];
    this.listeners = new Set();
    this.ready = this.refresh();
    onDataChanged(({ kind }) => {
      if (kind === "collection") {
        this.refresh();
      }
    });
  }

  async refresh() {
    try {
      this.items = await getCollection();
    } catch (e) {
      console.error("[製本ビューア] 収集を読み込めませんでした", e);
      this.items = [];
    }
    for (const fn of this.listeners) {
      fn(this.items);
    }
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get count() {
    return this.items.length;
  }

  /** 指定の PDF のページが収集済みか */
  has(pdfKey, pageIndex) {
    return this.items.some(i => i.pdfKey === pdfKey && i.pageIndex === pageIndex);
  }

  pageLabel(pageNumber) {
    const label = this.app.pdfViewer?.getPageView?.(pageNumber - 1)?.pageLabel;
    return label && label !== String(pageNumber) ? label : "";
  }

  /** 開いている PDF の表示上のページ(1始まり)が収集済みか */
  hasCurrentPage(pdfKey, pageNumber) {
    return this.has(pdfKey, sourceIndex(this.app.pdfDocument, pageNumber));
  }

  /**
   * 開いている PDF のページを収集に追加する。
   * 収集には元の PDF のデータを保存するので、ページは元の PDF のページ番号で記録する
   * (ページを削除した後でも、表示しているページそのものが収集される)。
   * @param {number[]} pageNumbers 表示上のページ番号(1始まり)
   */
  async addCurrentPages(pageNumbers) {
    const doc = this.app.pdfDocument;
    const count = viewPageCount(doc);
    const unique = [...new Set(pageNumbers)].filter(n => n >= 1 && n <= count);
    if (!doc || !unique.length) {
      return false;
    }
    // 表示上のページ番号は削除・元に戻すで変わるので、先に元のページ番号にしておく
    const sourceOf = new Map(unique.map(n => [n, sourceIndex(doc, n)]));
    // 大きな PDF は指紋の計算と保存に少し時間がかかるので、その間は表示を出す
    let busy = null;
    const timer = setTimeout(() => {
      busy = this.toast.show(t("collection_001"), { duration: 0 });
    }, 300);
    const stopBusy = () => {
      clearTimeout(timer);
      busy?.();
      busy = null;
    };
    try {
      const key = await this.docSource.ensureStored();
      if (!key) {
        stopBusy();
        return false;
      }
      await this.ready;
      await this.refresh();
      const existing = new Set(this.items.filter(i => i.pdfKey === key).map(i => i.pageIndex));
      const toAdd = unique.filter(n => !existing.has(sourceOf.get(n)));
      const skipped = unique.length - toAdd.length;
      if (toAdd.length) {
        await addCollectionItems(
          key,
          this.docSource.displayName(),
          toAdd.map(n => ({ pageIndex: sourceOf.get(n), label: this.pageLabel(n) }))
        );
        await this.refresh();
      }
      stopBusy();
      let message;
      if (!toAdd.length) {
        message = unique.length === 1 ? t("collection_002", unique[0]) : t("collection_003");
      } else {
        const what = toAdd.length === 1 ? t("cePageN", toAdd[0]) : t("tsPageN", toAdd.length);
        message = t("collection_004", what, this.count);
        if (skipped) {
          message += t("collection_005", skipped);
        }
      }
      this.toast.show(message, { action: { label: t("cmShowCollection"), onClick: () => this.onShowPanel() } });
      return toAdd.length > 0;
    } catch (e) {
      stopBusy();
      console.error(e);
      this.toast.show(t("collection_006", e.message || e), { kind: "error", duration: 8000 });
      return false;
    }
  }

  /** 開いている PDF のページ(表示上のページ番号)を収集から外す */
  async removeCurrentPage(pageNumber) {
    const key = await this.docSource.key();
    const index = sourceIndex(this.app.pdfDocument, pageNumber);
    const ids = this.items.filter(i => i.pdfKey === key && i.pageIndex === index).map(i => i.id);
    if (ids.length) {
      await removeCollectionItems(ids);
      this.toast.show(t("collection_007", pageNumber));
    }
  }

  /**
   * 収集したページを、保存・コピーの指定にする(元の PDF のデータを読み込む)。
   * @returns {Promise<Array<{source:Uint8Array, pageIndex:number, name:string}>|null>}
   */
  async collectPages() {
    await this.ready;
    await this.refresh();
    const items = this.items;
    if (!items.length) {
      this.toast.show(t("ceEmpty"));
      return null;
    }
    const bytesByKey = new Map();
    const missing = [];
    for (const item of items) {
      if (bytesByKey.has(item.pdfKey)) {
        continue;
      }
      const bytes = await getPdfBytes(item.pdfKey);
      if (bytes) {
        bytesByKey.set(item.pdfKey, bytes);
      } else {
        missing.push(item.name);
      }
    }
    const pages = [];
    for (const item of items.filter(i => bytesByKey.has(i.pdfKey))) {
      let source = bytesByKey.get(item.pdfKey);
      let pageIndex = item.pageIndex;
      if (item.edits?.rotation || item.edits?.crop) {
        source = await editedCollectionPdf(source, item);
        pageIndex = 0;
      }
      pages.push({ source, pageIndex, name: baseName(item.name) });
    }
    if (missing.length) {
      this.toast.show(t("collection_008", [...new Set(missing)].join("、")), {
        kind: "error",
        duration: 8000,
      });
    }
    return pages.length ? pages : null;
  }

  /**
   * 収集したページをファイルに保存する。
   * @param {"pdf"|"zip"} format
   */
  async exportAll(format) {
    let pages;
    try { pages = await this.collectPages(); }
    catch (e) {
      this.toast.show(t("collection_009", e.message || e), { kind: "error", duration: 8000 });
      return false;
    }
    if (!pages) {
      return false;
    }
    const ok = await this.pageCopy.saveMultiple(pages, format);
    await this.afterExport(ok, t("hSave"));
    return ok;
  }

  /**
   * 収集したページをコピーする(「PDF としてコピー」「画像としてコピー」)。
   * 裏で PDF・画像のファイルを作って保存し、クリップボードに入れる(file-clipboard.js)。
   * @param {"pdf"|"images"} format
   */
  async copyAll(format) {
    let pages;
    try { pages = await this.collectPages(); }
    catch (e) {
      this.toast.show(t("collection_010", e.message || e), { kind: "error", duration: 8000 });
      return false;
    }
    if (!pages) {
      return false;
    }
    const ok = format === "images" ? await this.pageCopy.copyImages(pages) : await this.pageCopy.copyPdf(pages);
    await this.afterExport(ok, t("cmCopy"));
    return ok;
  }

  /**
   * 0.19: 収集したページを1つの PDF にして、ビューアで新しい文書として開く。
   * 開いたあとは、ふつうの PDF と同じように印刷・製本・PDFツールに使える。収集の中身はそのまま残す。
   */
  async openInViewer() {
    if (!this.openPdf) {
      return false;
    }
    let pages;
    try { pages = await this.collectPages(); }
    catch (e) {
      this.toast.show(t("collection_009", e.message || e), { kind: "error", duration: 8000 });
      return false;
    }
    if (!pages) {
      return false;
    }
    const busy = this.toast.show(t("coll2_opening", pages.length), { duration: 0 });
    try {
      const bytes = await this.pageCopy.buildPdf(pages);
      busy();
      return await this.openPdf(new Uint8Array(bytes), this.pageCopy.excerptFileName(pages, "pdf"));
    } catch (e) {
      busy();
      console.error(e);
      this.toast.show(t("coll2_open_failed", e.message || e), { kind: "error", duration: 8000 });
      return false;
    }
  }

  async afterExport(ok, action) {
    if (ok && this.getSettings().collectClearAfterExport) {
      await clearCollection();
      this.toast.show(t("collection_011", action));
    }
  }
}

/**
 * 「3-7, 10」のようなページ範囲の指定を読み取る。
 * 全角数字・「、」「〜」なども受け付ける。「5-」は5ページ目から最後まで、「-3」は最初から3ページ目まで。
 * @returns {{pages:number[], error:string|null}}
 */
export function parsePageRanges(text, numPages) {
  const s = String(text || "")
    .normalize("NFKC")
    .replace(/[〜~ー－–—]/g, "-")
    .replace(/[、,;]/g, " ")
    .replace(/\s*-\s*/g, "-")
    .trim();
  if (!s) {
    return { pages: [], error: t("collection_012") };
  }
  const pages = [];
  const seen = new Set();
  for (const token of s.split(/\s+/)) {
    const m = token.match(/^(\d*)\s*-\s*(\d*)$/);
    let from;
    let to;
    if (/^\d+$/.test(token)) {
      from = to = Number(token);
    } else if (m && (m[1] || m[2])) {
      from = m[1] ? Number(m[1]) : 1;
      to = m[2] ? Number(m[2]) : numPages;
    } else {
      return { pages: [], error: t("collection_013", token) };
    }
    if (from < 1 || to < 1 || from > numPages || to > numPages) {
      return { pages: [], error: t("collection_014", numPages, token) };
    }
    const step = from <= to ? 1 : -1;
    for (let n = from; step > 0 ? n <= to : n >= to; n += step) {
      if (!seen.has(n)) {
        seen.add(n);
        pages.push(n);
      }
    }
  }
  return { pages, error: null };
}
