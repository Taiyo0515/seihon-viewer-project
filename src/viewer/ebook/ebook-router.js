/**
 * 0.4: ビューアで開こうとしたファイルが電子書籍・コミックなら、それに合った方法で開く。
 *
 *  - コミック(CBZ・CBR・CB7)・画像だけの EPUB … 画像をそのまま並べた PDF にして、このビューアで表示する
 *  - 文字の EPUB・MOBI・AZW・AZW3 … 電子書籍リーダーの画面(reader/reader.html)に切り替える
 *  - KFX・DRM 付き … 表示できない理由を画面に出す
 *
 * PDF を開くときは何もしない(いままでどおり PDF.js が開く)。
 */

import { putHandoff } from "../../common/handoff.js";
import { looksLikeEbookName, readHead, sniffFormat } from "../../common/ebook-formats.js";
import { saveBlobAs, sanitizeFileName } from "../../common/files.js";
import { EbookUnsupportedError, buildComicPdf, inspectEbook } from "./ebook-open.js";
import { t } from "../../common/i18n.js";

const LOG = "[製本ビューア]";

/** 電子書籍リーダーの画面の URL */
export function readerUrl({ handoff = null, src = null } = {}) {
  const base = chrome.runtime.getURL("reader/reader.html");
  const params = new URLSearchParams();
  if (handoff) {
    params.set("h", handoff);
  }
  if (src) {
    params.set("src", src);
  }
  const q = params.toString();
  return q ? `${base}?${q}` : base;
}

export class EbookRouter {
  /**
   * @param {object} o
   * @param {object} o.app PDFViewerApplication
   * @param {object} o.toast
   * @param {object} o.errorPanel
   * @param {object} o.toolbar
   * @param {object} o.book BookLayout
   * @param {object} o.emptyState
   * @param {() => object} o.getSettings
   * @param {() => object} o.getCurrent
   * @param {(args:object) => Promise<boolean>} o.openDocument main.js の app.open(args.seihon で出どころを渡す)
   * @param {() => void} o.openFilePicker
   */
  constructor({ app, toast, errorPanel, toolbar, book, emptyState, getSettings, getCurrent, openDocument, openFilePicker }) {
    Object.assign(this, { app, toast, errorPanel, toolbar, book, emptyState, getSettings, getCurrent, openDocument, openFilePicker });
    /** いま表示しているコミックの元のファイル({blob, name, url, info, result}) */
    this.source = null;
    /** コミックの綴じ方向に合わせて、綴じ方向を一時的に変えたか(次に PDF を開くとき設定に戻す) */
    this.directionOverridden = false;
    this.busy = null;
  }

  /**
   * 開く前に呼ぶ。電子書籍・コミックならここで開き、true / false(開けたか)を返す。
   * PDF(または分からないもの)なら null を返す(呼ぶ側が PDF.js で開く)。
   */
  async intercept(args) {
    if (!args || args.data || typeof args.url !== "string") {
      this.restoreDirection();
      return null;
    }
    const url = args.url;
    const isBlob = url.startsWith("blob:");
    let name = isBlob ? args.originalUrl || "" : url;
    try {
      name = decodeURIComponent(name);
    } catch {}
    if (!isBlob && !looksLikeEbookName(url)) {
      this.restoreDirection();
      return null;
    }
    let blob;
    try {
      if (isBlob) {
        blob = await (await fetch(url)).blob();
        const head = await readHead(blob, 4096);
        if (sniffFormat(head, name) === "pdf") {
          this.restoreDirection();
          return null;
        }
      } else {
        this.showLoading(t("ebookroute_001", fileLabel(name)));
        const res = await fetch(url, { credentials: /^https?:/i.test(url) ? "include" : "same-origin" });
        if (!res.ok) {
          throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        }
        blob = await res.blob();
      }
    } catch (e) {
      this.hideLoading();
      if (!isBlob) {
        this.showError({
          title: t("main_014"),
          message: e.status ? t("ebookroute_002", e.status) : t("ebookroute_003"),
          details: t("ebookroute_004", url, e.message || e),
        });
        return false;
      }
      return null;
    }
    return this.openBlob(blob, { name, url: isBlob ? null : url });
  }

  /** PDF として開けなかったとき: 中身が電子書籍・コミックなら開く(違えば null) */
  async retryAsEbook(url, originalUrl) {
    let blob;
    try {
      const res = await fetch(url, { credentials: /^https?:/i.test(url) ? "include" : "same-origin" });
      if (!res.ok) {
        return null;
      }
      blob = await res.blob();
    } catch {
      return null;
    }
    let name = url.startsWith("blob:") ? originalUrl || "" : url;
    try {
      name = decodeURIComponent(name);
    } catch {}
    const format = sniffFormat(await readHead(blob, 4096), name);
    if (!format || format === "pdf") {
      return null;
    }
    return this.openBlob(blob, { name, url: url.startsWith("blob:") ? null : url });
  }

  /**
   * 電子書籍・コミックのファイルを開く。PDF なら null。
   * @param {Blob} blob
   * @param {{name:string, url:string|null}} o
   */
  async openBlob(blob, { name, url }) {
    let info;
    try {
      this.showLoading(t("ebookroute_005", fileLabel(name)));
      info = await inspectEbook(blob, name);
    } catch (e) {
      this.hideLoading();
      if (e instanceof EbookUnsupportedError) {
        this.showError({ title: e.title, message: e.message, details: t("main_031", name) });
        return false;
      }
      console.error(LOG, e);
      this.showError({ title: t("ebookroute_006"), message: t("ebookroute_007", e.message || e), details: t("main_031", name) });
      return false;
    }
    if (info.route === "pdf" || !info.route) {
      this.hideLoading();
      if (!info.route) {
        this.showError({
          title: t("reader_053"),
          message: t("ebookroute_008"),
          details: t("main_031", name),
        });
        return false;
      }
      this.restoreDirection();
      return null;
    }
    if (info.route === "reader") {
      return this.openInReader(blob, { name, url, format: info.format });
    }
    return this.openComic(blob, info, { name, url });
  }

  /** 電子書籍リーダーの画面に切り替える */
  async openInReader(blob, { name, url, format }) {
    try {
      this.showLoading(t("ebookroute_009", fileLabel(name)));
      const id = await putHandoff(blob, { name: baseFileName(name), url: url || "", format });
      location.href = readerUrl({ handoff: id });
      return true;
    } catch (e) {
      this.hideLoading();
      console.error(LOG, e);
      this.showError({ title: t("ebookroute_010"), message: String(e.message || e), details: t("main_031", name) });
      return false;
    }
  }

  /** コミック・画像だけの EPUB を PDF にして表示する */
  async openComic(blob, info, { name, url, direction = null }) {
    const settings = this.getSettings();
    const base = baseFileName(name).replace(/\.[a-z0-9-]{1,8}$/i, "") || "comic";
    const started = performance.now();
    try {
      const result = await buildComicPdf(blob, info, {
        baseName: base,
        direction: direction || settings.comicDirection || "auto",
        fallback: settings.comicDirection === "ltr" ? "ltr" : "rtl",
        splitSpreads: settings.comicSplitSpreads !== false,
        onStatus: text => this.showLoading(text),
      });
      this.hideLoading();
      const fileName = `${sanitizeFileName(base)}.pdf`;
      const current = {
        kind: url ? "url" : "file",
        url: url || null,
        name: baseFileName(name),
        converted: {
          format: info.format,
          sourceName: baseFileName(name),
          fileName,
          title: result.title,
          direction: result.direction,
          images: result.images,
          pages: result.pages,
          split: result.split,
          skipped: result.skipped,
        },
      };
      this.source = { blob, name, url, info: { format: info.format }, result };
      // 本の綴じ方向に合わせる(設定は変えない。次に PDF を開くときに設定の向きに戻す)
      if (this.book.direction !== result.direction) {
        this.book.setDirection(result.direction);
        this.directionOverridden = true;
      }
      const opened = await this.openDocument({ data: result.bytes, filename: fileName, seihon: { current } });
      if (opened) {
        const secs = ((performance.now() - started) / 1000).toFixed(1);
        const notes = [];
        if (result.split) {
          notes.push(t("ebookroute_011", result.split));
        }
        if (result.padded) {
          notes.push(t("ebookroute_012", result.padded));
        }
        if (result.skipped.length) {
          notes.push(t("ebookroute_013", result.skipped.length));
        }
        this.toast.show(
          t("ebookroute_014", labelOf(info.format), result.images, secs, notes.join("。"), notes.length ? "。" : ""),
          { duration: 7000 }
        );
      }
      return opened;
    } catch (e) {
      this.hideLoading();
      if (e instanceof EbookUnsupportedError) {
        this.showError({ title: e.title, message: e.message, details: t("main_031", name) });
        return false;
      }
      console.error(LOG, "コミックを PDF にできませんでした", e);
      this.showError({
        title: t("ebookroute_015"),
        message: t("ebookroute_016", e.message || e),
        details: t("main_031", name),
      });
      return false;
    }
  }

  /** 綴じ方向を変えたとき: 見開きの画像を分けていれば、新しい向きで作り直す(右綴じは右半分が先) */
  async onDirectionChanged(direction) {
    const cur = this.getCurrent();
    if (!cur.converted || !this.source || !cur.converted.split) {
      return;
    }
    if (cur.converted.direction === direction) {
      return;
    }
    const { blob, name, url } = this.source;
    const page = this.app.pdfViewer?.currentPageNumber || 1;
    const info = await inspectEbook(blob, name);
    this.app.initialBookmark = page > 1 ? `page=${page}` : null;
    await this.openComic(blob, info, { name, url, direction });
  }

  /** 元のファイル(CBZ など)を保存する */
  async saveSource() {
    if (!this.source) {
      return;
    }
    // 種類(MIME)を付けると Chrome が拡張子を変えることがあるため、種類なしで保存する
    const blob = new Blob([this.source.blob], { type: "application/octet-stream" });
    const res = await saveBlobAs(blob, sanitizeFileName(baseFileName(this.source.name)));
    if (res.ok) {
      this.toast.show(t("reader_089"));
    } else if (!res.canceled) {
      this.toast.show(t("files_003", res.error || t("options_351")), { kind: "error" });
    }
  }

  /** 綴じ方向を設定の向きに戻す(コミックのあとに PDF を開くとき) */
  restoreDirection() {
    if (this.directionOverridden) {
      this.directionOverridden = false;
      const dir = this.getSettings().bindingDirection;
      if (this.book.direction !== dir) {
        this.book.setDirection(dir);
      }
    }
    this.source = null;
  }

  showLoading(text) {
    this.errorPanel.hide();
    this.emptyState.hide();
    this.toolbar.setLoading(true);
    if (this.busy) {
      this.busy.update(text);
    } else {
      this.busy = this.toast.show(text, { duration: 0 });
    }
  }

  hideLoading() {
    this.busy?.();
    this.busy = null;
    this.toolbar.setLoading(false);
  }

  showError({ title, message, details = "" }) {
    this.toolbar.setLoading(false);
    this.errorPanel.show({
      title,
      message,
      details,
      buttons: [{ label: t("reader_023"), primary: true, onClick: () => this.openFilePicker() }],
    });
  }
}

function baseFileName(name) {
  const s = String(name || "").split(/[?#]/, 1)[0];
  return s.split(/[\\/]/).pop() || s;
}

function fileLabel(name) {
  const n = baseFileName(name);
  return n.length > 40 ? `${n.slice(0, 37)}…` : n || t("reader_067");
}

function labelOf(format) {
  return { cbz: t("files_004"), cbr: t("files_005"), cb7: t("files_006"), epub: t("ebookroute_017") }[format] || t("ebookroute_018");
}
