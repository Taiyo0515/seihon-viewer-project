/**
 * 0.4: 「ほかの形式に変換して保存」のダイアログ(PDF → 画像の ZIP・CBZ・EPUB・テキスト)。
 */

import { formatBytes, sanitizeFileName, saveBlobAs } from "../../common/files.js";
import { CONVERT_FORMATS, convertPdf } from "../ebook/pdf-convert.js";
import { viewPageCount } from "../page-map.js";
import { hydrateIcons } from "../icons.js";
import { t } from "../../common/i18n.js";

const PREF_KEY = "seihon.convertPrefs";

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function savePrefs(p) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(p));
  } catch {}
}

export class PdfConvertDialog {
  constructor({ app, toast, docSource, getCurrent, getDirection, pageEditor }) {
    Object.assign(this, { app, toast, docSource, getCurrent, getDirection, pageEditor });
    this.dialog = null;
    this.running = false;
    this.canceled = false;
  }

  build() {
    const d = document.createElement("dialog");
    d.id = "shConvertDialog";
    d.className = "sh-dialog sh-bind-dialog sh-convert-dialog";
    d.setAttribute("aria-labelledby", "shConvertTitle");
    d.innerHTML = t("convertdia_001");
    document.body.append(d);
    hydrateIcons(d);
    this.dialog = d;
    const q = s => d.querySelector(s);
    this.el = {
      summary: q("[data-summary]"),
      keep: q("[data-keep-original]"),
      dpi: q("[data-dpi]"),
      type: q("[data-image-type]"),
      marks: q("[data-page-marks]"),
      imageOptions: q("[data-image-options]"),
      textOptions: q("[data-text-options]"),
      directionRow: q("[data-direction-row]"),
      direction: q("[data-direction]"),
      progress: q("[data-progress]"),
      run: q("[data-run]"),
    };
    q("[data-close]").addEventListener("click", () => this.close());
    q("[data-cancel]").addEventListener("click", () => this.close());
    this.el.run.addEventListener("click", () => this.run());
    d.addEventListener("change", () => this.update());
    d.addEventListener("cancel", e => {
      if (this.running) {
        e.preventDefault();
        this.canceled = true;
      }
    });
  }

  get format() {
    return this.dialog.querySelector('input[name="shConvFormat"]:checked')?.value || "cbz";
  }

  open() {
    if (!this.app.pdfDocument) {
      return;
    }
    if (!this.dialog) {
      this.build();
    }
    const p = loadPrefs();
    const fmt = CONVERT_FORMATS[p.format] ? p.format : "cbz";
    this.dialog.querySelector(`input[name="shConvFormat"][value="${fmt}"]`).checked = true;
    this.el.keep.checked = p.keepOriginal !== false;
    this.el.dpi.value = String(p.dpi || 300);
    this.el.type.value = p.imageType === "jpeg" ? "jpeg" : "png";
    this.el.marks.checked = p.pageMarks !== false;
    this.el.progress.textContent = "";
    const count = viewPageCount(this.app.pdfDocument);
    const edited = this.pageEditor?.dirty ? t("convertdia_002") : "";
    this.el.summary.textContent = t("convertdia_003", this.docSource.baseName(), count, edited);
    this.update();
    this.dialog.showModal();
  }

  update() {
    const fmt = this.format;
    this.el.imageOptions.hidden = fmt === "text";
    this.el.textOptions.hidden = fmt !== "text";
    this.el.directionRow.hidden = fmt !== "cbz" && fmt !== "epub";
    const rtl = this.getDirection() === "rtl";
    this.el.direction.textContent = rtl
      ? t("convertdia_004")
      : t("convertdia_005");
  }

  close() {
    if (this.running) {
      this.canceled = true;
      this.el.progress.textContent = t("convertdia_006");
      return;
    }
    this.dialog.close();
  }

  async run() {
    if (this.running) {
      return;
    }
    const doc = this.app.pdfDocument;
    const format = this.format;
    const prefs = {
      format,
      keepOriginal: this.el.keep.checked,
      dpi: Number(this.el.dpi.value) || 300,
      imageType: this.el.type.value,
      pageMarks: this.el.marks.checked,
    };
    savePrefs(prefs);
    this.running = true;
    this.canceled = false;
    this.el.run.disabled = true;
    const label = CONVERT_FORMATS[format].label;
    try {
      const result = await convertPdf(doc, format, {
        baseName: sanitizeFileName(this.docSource.baseName()),
        direction: this.getDirection(),
        dpi: prefs.dpi,
        imageType: prefs.imageType,
        keepOriginal: prefs.keepOriginal,
        rotation: this.app.pdfViewer?.pagesRotation || 0,
        pageMarks: prefs.pageMarks,
        isCanceled: () => this.canceled || doc !== this.app.pdfDocument,
        onProgress: (done, total) => {
          this.el.progress.textContent = t("convertdia_007", label, done, total);
        },
      });
      if (result.emptyText) {
        this.el.progress.textContent = "";
        this.toast.show(t("convertdia_008"), { kind: "error", duration: 9000 });
        return;
      }
      this.el.progress.textContent = t("convertdia_009", formatBytes(result.blob.size));
      const res = await saveBlobAs(result.blob, result.fileName);
      if (res.ok) {
        const orig = result.originals ? t("convertdia_010", result.originals) : "";
        this.toast.show(t("convertdia_011", label, result.fileName, result.pages, orig), { duration: 7000 });
        this.running = false;
        this.dialog.close();
      } else if (!res.canceled) {
        this.toast.show(t("files_003", res.error || t("options_351")), { kind: "error" });
      }
      this.el.progress.textContent = "";
    } catch (e) {
      if (e?.canceled) {
        this.el.progress.textContent = t("convertdia_012");
      } else {
        console.error("[製本ビューア] 変換できませんでした", e);
        this.el.progress.textContent = "";
        this.toast.show(t("convertdia_013", e?.message || e), { kind: "error", duration: 8000 });
      }
    } finally {
      this.running = false;
      this.el.run.disabled = false;
      if (this.canceled && this.dialog.open) {
        this.dialog.close();
      }
    }
  }
}
