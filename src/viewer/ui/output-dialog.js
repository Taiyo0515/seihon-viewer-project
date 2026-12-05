/** 通常の印刷・PDF保存の設定と準備。製本は同じ入口から専用設定へ進む。 */
import { saveBlobAs, sanitizeFileName } from "../../common/files.js";
import { viewPageCount } from "../page-map.js";
import { loadPdfFromBytes, extractPagesToPdf } from "../page-export.js";
import { rasterizePdf } from "../bookbinding-export.js";
import { decryptedCopy } from "../doc-source.js";
import { canPrintWithChrome, printWithChrome } from "../print-native.js";
import { t } from "../../common/i18n.js";

/** 表示上のページ指定。重複は除き、指定した順番を保つ。 */
export function parseOutputPages(text, count) {
  if (!String(text).trim()) { return Array.from({ length: count }, (_, i) => i); }
  const pages = [];
  const seen = new Set();
  for (const token of String(text).replaceAll("、", ",").split(",")) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(token);
    if (!match) { throw new Error(t("outputdial_001")); }
    const start = Number(match[1]);
    const end = Number(match[2] || match[1]);
    if (start < 1 || end > count || start > end) { throw new Error(t("outputdial_002", count)); }
    for (let p = start - 1; p < end; p++) {
      if (!seen.has(p)) { seen.add(p); pages.push(p); }
    }
  }
  return pages;
}

export class OutputDialog {
  constructor(options) {
    Object.assign(this, options);
    this.generation = 0;
    this.dialog = document.createElement("dialog");
    this.dialog.id = "shOutputDialog";
    this.dialog.className = "sh-dialog sh-output-dialog";
    this.dialog.setAttribute("aria-labelledby", "shOutputTitle");
    this.dialog.innerHTML = t("outputdial_003");
    document.body.append(this.dialog);
    const q = selector => this.dialog.querySelector(selector);
    this.pagesInput = q("[data-pages]"); this.quality = q("[data-quality]"); this.status = q("[data-status]");
    this.saveButton = q("[data-save]");
    q("[data-close]").onclick = () => this.dialog.close();
    q("[data-bind]").onclick = () => { this.dialog.close(); this.onBookbinding(); };
    this.saveButton.onclick = () => this.run("save");
    q("[data-print]").onclick = () => this.run("print");
    this.pagesInput.oninput = this.quality.onchange = () => this.clearPrepared();
    this.dialog.addEventListener("cancel", e => { if (this.busy) { e.preventDefault(); } });
    this.dialog.addEventListener("close", () => { if (!this.dialog.open) { this.busy = false; this.clearPrepared(); this.opener?.focus(); } });
    this.app.eventBus.on("documentinit", () => this.dialog.close());
  }

  updateFeatureVisibility() {
    this.dialog.querySelector("[data-bind]").hidden = !this.getSettings().bindingEnabled || this.mode === "save";
  }

  clearPrepared() { this.prepared = null; this.saveButton.textContent = t("cmSavePdf"); }

  /**
   * 0.22.0: 印刷と保存の入口を分けた。mode "print"(ツールバーの印刷・Ctrl+P)は印刷だけ、
   * "save"(保存ボタンの「ページを選んで PDF に保存…」)は保存だけを出す。
   * @param {{mode?: "print"|"save"}} [o]
   */
  open({ mode = "print" } = {}) {
    if (!this.app.pdfDocument || this.dialog.open) { return; }
    this.mode = mode === "save" ? "save" : "print";
    const q = selector => this.dialog.querySelector(selector);
    q("#shOutputTitle").textContent = t(this.mode === "save" ? "outputdial_title_save" : "outputdial_title_print");
    q("[data-print]").hidden = this.mode === "save";
    this.saveButton.hidden = this.mode === "print";
    this.saveButton.classList.toggle("sh-btn-primary", this.mode === "save");
    const note = this.quality.closest("label")?.nextElementSibling;
    if (note) { note.hidden = this.mode === "save"; }
    this.generation++;
    this.busy = false;
    this.dialog.querySelectorAll("button,input,select").forEach(el => { el.disabled = false; });
    this.opener = document.activeElement;
    this.doc = this.app.pdfDocument;
    this.clearPrepared(); this.pagesInput.value = ""; this.status.textContent = "";
    const count = viewPageCount(this.doc);
    const quality = this.getSettings().printQuality;
    this.quality.value = quality === "auto" ? (count <= 50 ? "high" : "standard") : quality;
    this.dialog.querySelector("[data-summary]").textContent = t("outputdial_004", this.docSource.displayName(), count);
    this.updateFeatureVisibility();
    this.dialog.showModal();
    (this.mode === "save" ? this.saveButton : this.dialog.querySelector("[data-print]")).focus();
  }

  /** 未編集の全ページは、題名の追加やPDFの再保存を行わずそのまま渡す。 */
  async prepare(doc, pages, quality, generation = this.generation) {
    const edited = this.hasEdits();
    const password = this.docSource.passwordDocs.has(doc);
    if (password && edited) { throw new Error(t("outputdial_005")); }
    let bytes;
    if (edited) {
      this.pageEditor.sweepDeletedEditors();
      bytes = await this.pageEditor.buildEditedBytes(doc);
    } else { bytes = password ? await decryptedCopy(doc) : await doc.getData(); }
    if (!bytes?.length) { throw new Error(t("outputdial_006")); }
    const all = pages.length === viewPageCount(doc) && pages.every((p, i) => p === i);
    if (!all) {
      const temporary = await loadPdfFromBytes(bytes);
      try { bytes = await extractPagesToPdf(temporary, pages.map(pageIndex => ({ source: "current", pageIndex }))); }
      finally { await temporary.loadingTask.destroy(); }
    }
    if (quality !== "max") {
      const pdf = await rasterizePdf(bytes, { dpi: quality === "high" ? 300 : 150, progress: text => { if (this.generation === generation && this.app.pdfDocument === doc) { this.status.textContent = text; } } });
      bytes = await pdf.save();
    }
    return { bytes, fileName: `${sanitizeFileName(this.docSource.baseName())}${edited ? "_編集済み" : ""}${all ? "" : "_選択ページ"}${quality === "max" ? "" : "_画像"}.pdf` };
  }

  async run(action) {
    if (this.busy || this.app.pdfDocument !== this.doc) { return; }
    const doc = this.doc;
    const generation = this.generation;
    const current = () => this.generation === generation && this.app.pdfDocument === doc && this.dialog.open;
    this.busy = true;
    const controls = [...this.dialog.querySelectorAll("button,input,select")];
    controls.forEach(el => { el.disabled = true; });
    try {
      const pages = parseOutputPages(this.pagesInput.value, viewPageCount(this.doc));
      // 0.22.0: 画質は、よく選び直すものなので、前回の選択を覚える(次に開いたときの初期値)
      this.saveSettings?.({ printQuality: this.quality.value }).catch?.(() => {});
      if (action === "print" && this.docSource.passwordDocs.has(this.doc) && this.hasEdits()) {
        const all = pages.length === viewPageCount(this.doc) && pages.every((p, i) => p === i);
        if (!all) { throw new Error(t("outputdial_007")); }
        this.dialog.close();
        this.toast.show(t("outputdial_008"), { duration: 8000 });
        this.onFallback(this.quality.value); return;
      }
      if (action === "print" && !canPrintWithChrome()) {
        const all = pages.length === viewPageCount(this.doc) && pages.every((p, i) => p === i);
        if (!all) { throw new Error(t("outputdial_009")); }
        this.dialog.close(); this.onFallback(this.quality.value); return;
      }
      this.status.textContent = t("outputdial_010");
      const result = this.prepared || await this.prepare(doc, pages, this.quality.value, generation);
      if (!current()) { return; }
      if (action === "save") {
        if (!this.prepared && navigator.userActivation && !navigator.userActivation.isActive) {
          this.prepared = result; this.saveButton.textContent = t("outputdial_011");
          this.status.textContent = t("outputdial_012"); return;
        }
        const saved = await saveBlobAs(new Blob([result.bytes], { type: "application/pdf" }), result.fileName);
        if (!saved.ok && !saved.canceled) { throw new Error(saved.error || t("options_310")); }
        if (!current()) { return; }
        this.status.textContent = saved.ok ? t("options_278") : t("bookbindin_072"); this.clearPrepared();
      } else {
        this.status.textContent = t("bookbindin_067");
        if (!current()) { return; }
        await this.printBytes(result.bytes);
        if (current()) { this.dialog.close(); }
      }
    } catch (e) { if (current()) { this.status.textContent = e.message || String(e); } }
    finally { if (this.generation === generation) { this.busy = false; controls.forEach(el => { el.disabled = false; }); } }
  }

  /** 実機ではChromeへ渡し、試験時にはこの境界を差し替えて内容を検証する。 */
  printBytes(bytes) { return printWithChrome(bytes); }
}
