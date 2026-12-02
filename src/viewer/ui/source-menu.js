/**
 * 元の場所のコピー(ツールバーのタイトルの右のボタン)。
 *
 * - Web の PDF: リンク(URL)をコピー / 表示中のページへのリンク(#page=N)をコピー
 * - パソコン内の PDF(file://): ファイルの場所 / フォルダの場所 / ファイル名をコピー
 * - 強制ダウンロード対策(第3層)で開いた PDF: 上に加えて、ダウンロード元のリンク・ページのリンク、フォルダを開く
 * - 「ファイルを開く」・ドラッグ&ドロップで開いた PDF: ファイル名だけ
 *   (ブラウザの決まりで、選んだファイルの場所はページには知らされない)
 */

import { PopupMenu } from "./popup.js";
import { t } from "../../common/i18n.js";

/**
 * file:// の URL を、パソコン上の場所の書き方にする。
 *   file:///C:/Users/me/x.pdf → C:\Users\me\x.pdf(Windows)
 *   file://server/share/x.pdf → \\server\share\x.pdf(Windows のネットワーク上の場所)
 *   file:///home/me/x.pdf     → /home/me/x.pdf(Mac・Linux)
 */
export function filePathFromUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "";
  }
  if (u.protocol !== "file:") {
    return "";
  }
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {}
  if (u.host) {
    return `\\\\${u.host}${path.replace(/\//g, "\\")}`;
  }
  if (/^\/[A-Za-z]:(\/|$)/.test(path)) {
    return path.slice(1).replace(/\//g, "\\");
  }
  return path;
}

/** パソコン上の場所から、フォルダの場所とファイル名に分ける */
export function splitPath(path) {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (i < 0) {
    return { folder: "", name: path };
  }
  let folder = path.slice(0, i);
  // 「C:\」や「/」のような一番上のフォルダは、区切りを残す
  if (!folder || /^[A-Za-z]:$/.test(folder)) {
    folder = path.slice(0, i + 1);
  }
  return { folder, name: path.slice(i + 1) };
}

function stripHash(url) {
  const i = url.indexOf("#");
  return i >= 0 ? url.slice(0, i) : url;
}

function shorten(text, max = 64) {
  return text.length > max ? `${text.slice(0, max / 2 - 1)}…${text.slice(-(max / 2 - 1))}` : text;
}

export class SourceMenu {
  /**
   * @param {object} o
   * @param {object} o.app
   * @param {HTMLElement} o.button
   * @param {() => {kind:string|null, url:string|null, name:string|null}} o.getCurrent 開いている文書の出どころ
   * @param {() => number|null} o.getDownloadId 強制ダウンロード対策(第3層)で開いたときのダウンロードID
   * @param {object} o.toast
   */
  constructor({ app, button, getCurrent, getDownloadId, toast }) {
    this.app = app;
    this.button = button;
    this.getCurrent = getCurrent;
    this.getDownloadId = getDownloadId;
    this.toast = toast;
    /** ダウンロード元(第3層で開いたとき) */
    this.download = null;
    this.menu = new PopupMenu({ anchor: button, align: "start", items: () => this.items() });
    button.addEventListener("click", () => this.open());
    this.update();
  }

  /** 開いている文書に合わせて、ボタンの説明を変える */
  update() {
    const current = this.getCurrent();
    const kind = this.kindOf(current);
    const title =
      kind === "web"
        ? t("sourcemenu_001")
        : kind === "local"
          ? t("sourcemenu_002")
          : kind === "picked"
            ? t("sourcemenu_003")
            : t("sourcemenu_004");
    this.button.title = title;
    this.button.setAttribute("aria-label", title);
    this.button.disabled = !kind;
  }

  kindOf(current) {
    if (current.kind === "url" && /^https?:/i.test(current.url || "")) {
      return "web";
    }
    if (current.kind === "url" && /^file:/i.test(current.url || "")) {
      return "local";
    }
    if (current.kind === "file" || (current.kind === "data" && current.name)) {
      return "picked";
    }
    return null;
  }

  async open(anchor = this.button) {
    if (this.menu.isOpen) {
      this.menu.close();
      return;
    }
    const id = this.getDownloadId();
    if (id !== null && id !== undefined && this.download?.id !== id) {
      try {
        const [item] = await chrome.downloads.search({ id });
        this.download = item ? { id, url: item.finalUrl || item.url || "", referrer: item.referrer || "" } : { id, url: "", referrer: "" };
      } catch {
        this.download = { id, url: "", referrer: "" };
      }
    }
    this.menu.anchor = anchor;
    this.menu.open();
  }

  items() {
    const current = this.getCurrent();
    const kind = this.kindOf(current);
    const items = [];
    if (kind === "web") {
      const url = current.url;
      items.push({ header: shorten(stripHash(url)) });
      items.push({ label: t("sourcemenu_005"), icon: "link", hint: url, onSelect: () => this.copy(url, t("sourcemenu_006")) });
      const page = this.app.pdfDocument ? this.app.page : 0;
      if (page > 1) {
        const pageUrl = `${stripHash(url)}#page=${page}`;
        items.push({
          label: t("sourcemenu_007", page),
          icon: "link",
          hint: pageUrl,
          onSelect: () => this.copy(pageUrl, t("sourcemenu_008", page)),
        });
      }
    } else if (kind === "local") {
      const path = filePathFromUrl(current.url);
      const { folder, name } = splitPath(path);
      items.push({ header: shorten(path) });
      items.push({ label: t("sourcemenu_009"), icon: "file-pdf", hint: path, onSelect: () => this.copy(path, t("pagecopy_032")) });
      items.push({ label: t("sourcemenu_010"), icon: "folder-open", hint: folder, onSelect: () => this.copy(folder, t("pagecopy_031")) });
      items.push({ label: t("sourcemenu_011"), icon: "copy", hint: name, onSelect: () => this.copy(name, t("viewer_115")) });
      items.push({ separator: true });
      items.push({ label: t("sourcemenu_012"), icon: "link", hint: current.url, onSelect: () => this.copy(stripHash(current.url), t("sourcemenu_006")) });
      const dl = this.download && this.download.id === this.getDownloadId() ? this.download : null;
      if (dl) {
        items.push({ separator: true });
        if (/^https?:/i.test(dl.url)) {
          items.push({ label: t("sourcemenu_013"), icon: "link", hint: dl.url, onSelect: () => this.copy(dl.url, t("sourcemenu_014")) });
        }
        if (/^https?:/i.test(dl.referrer)) {
          items.push({
            label: t("sourcemenu_015"),
            icon: "link",
            hint: dl.referrer,
            onSelect: () => this.copy(dl.referrer, t("sourcemenu_016")),
          });
        }
        items.push({ label: t("sourcemenu_017"), icon: "folder-open", onSelect: () => chrome.downloads.show(dl.id) });
      }
    } else if (kind === "picked") {
      const name = current.name || this.app._docFilename || "";
      items.push({ header: shorten(name) });
      items.push({ label: t("sourcemenu_011"), icon: "copy", hint: name, onSelect: () => this.copy(name, t("viewer_115")) });
      items.push({
        label: t("sourcemenu_018"),
        icon: "info",
        disabled: true,
        hint: t("sourcemenu_019"),
      });
    } else {
      items.push({ label: t("sourcemenu_020"), icon: "info", disabled: true });
    }
    return items;
  }

  async copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      this.toast.show(t("sourcemenu_021", what, shorten(text, 80)), { duration: 4000 });
    } catch (e) {
      this.toast.show(t("pagecopy_007", e?.message || e), { kind: "error" });
    }
  }
}
