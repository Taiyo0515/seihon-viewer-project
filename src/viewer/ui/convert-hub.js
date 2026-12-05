/**
 * 「変換」ツール。追加したファイルの種類を判別し、選べる変換先だけを表示する。
 * - PDF(1つ以上): Word・PowerPoint・Excel・画像・テキスト・Markdown・EPUB・CBZ・PDF/A・埋め込み画像・添付ファイル
 * - 画像: PDF にまとめる(カメラ撮影も可)
 * - Word・PowerPoint・Excel・テキスト・HTML(1つ): 印刷プレビューから「PDF に保存」
 */
import { formatBytes } from "../../common/files.js";
import { t } from "../../common/i18n.js";
import { loadPdfFromBytes } from "../page-export.js";
import { convertPdf } from "../ebook/pdf-convert.js";
import { pdfToOffice } from "../office-export.js";
import { renderForPrint } from "../office-print.js";
import { imagesToPdf } from "../image-input.js";
import { archivePdf } from "./archive-tool.js";
import { extractAssets } from "./extract-assets.js";
import { bindScanCamera } from "./scan-camera.js";
import { bundle, button, el, fieldSet, fileIntake, friendlyError, outputName, pdfBlob, toolDialog } from "./tool-kit.js";

export const CONVERT_TOOLS = [
  { id: "convert", title: t("conv_title"), description: t("conv_desc"), category: t("kitcat_convert") },
];

export function runConvertTool(id) {
  if (id !== "convert") { throw new Error(t("pdftools_063")); }
  openConvert();
}

const ACCEPT = ".pdf,application/pdf,image/*,.tif,.tiff,.docx,.pptx,.xlsx,.txt,.md,.markdown,.log,.csv,.html,.htm";
const DOC_KINDS = { docx: "docx", pptx: "pptx", xlsx: "xlsx", text: "txt", html: "html" };
const kindLabel = kind => ({ pdf: "PDF", image: t("conv_kind_image"), docx: "Word", pptx: "PowerPoint", xlsx: "Excel",
  text: t("conv_kind_text"), html: "HTML" })[kind] || kind;
const groupOf = kind => kind === "pdf" || kind === "image" ? kind : "doc";

// PDF の変換先: [id, 表示名, 説明, 見出し]
// 0.22.0: ビューアの「ほかの形式で保存…」と1つにまとめたので、種類ごとの見出しを付ける
const PDF_TARGETS = () => [
  ["docx", "Word", t("conversion_001"), t("conv_group_office")],
  ["pptx", "PowerPoint", t("conversion_002"), t("conv_group_office")],
  ["xlsx", "Excel", t("conversion_003"), t("conv_group_office")],
  ["images", t("conv_to_images"), t("conversion_010"), t("conv_group_image")],
  ["embedded", t("conv_to_embedded"), t("extractass_002"), t("conv_group_image")],
  ["epub", "EPUB", t("conversion_018"), t("conv_group_book")],
  ["cbz", "CBZ", t("conversion_017"), t("conv_group_book")],
  ["text", t("conv_to_text"), t("conversion_012"), t("conv_group_doc")],
  ["md", "Markdown", t("conversion_016"), t("conv_group_doc")],
  ["pdfa", "PDF/A-2b", t("archivetoo_002"), t("conv_group_doc")],
  ["attachments", t("conv_to_attachments"), t("extractass_005"), t("conv_group_doc")],
];
// 0.22.0: 前回の変換先と選択を覚える(「よく変えるものは覚える」)
const PREFS_KEY = "seihon.convertPrefs.v2";
const loadPrefs = () => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "null") || JSON.parse(localStorage.getItem("seihon.convertPrefs") || "null") || {};
  } catch {
    return {};
  }
};
const IMAGE_TARGETS = ["images", "cbz", "epub"];
const PRINT_HELP = { docx: "conversion_023", pptx: "conversion_024", xlsx: "conversion_025", text: "conversion_014", html: "conversion_020" };
const TARGET_HELP = {
  docx: "conversion_021", xlsx: "conversion_022", "image-pdf": "conversion_019", pdfa: "pdftools_068",
  embedded: "extractass_013", attachments: "extractass_014",
};

/**
 * @param {object} [o]
 * @param {boolean} [o.useCurrent] 開いている PDF を最初から入れる(ビューアの「ほかの形式で保存…」から)
 * @param {"ltr"|"rtl"} [o.direction] 綴じ方向の初期値(ビューアの綴じ方向)
 * @param {number} [o.rotation] 表示の回転(開いている PDF に使う)
 */
export function openConvert({ useCurrent = false, direction = null, rotation = 0 } = {}) {
  const prefs = loadPrefs();
  const pref = (key, fallback) => (prefs[key] !== undefined && prefs[key] !== null ? String(prefs[key]) : fallback);
  const kit = toolDialog({ title: t("conv_title"), help: t("conv_help"), runLabel: t("conversion_036") });
  const intake = fileIntake(kit, { accept: ACCEPT, multiple: true, kinds: Object.keys(DOC_KINDS).concat("pdf", "image"), onChange: () => sync() });
  intake.zone.querySelector("button").textContent = t("conv_add_files");

  // カメラ(scan-camera.js が決まった data 属性の要素を使う)
  const cameraOpen = el("button", { type: "button", class: "sh-btn", text: t("conv_camera"), dataset: { cameraOpen: "", keepEnabled: "" } });
  const deviceCamera = el("input", { type: "file", accept: "image/*", capture: "environment", hidden: true, dataset: { deviceCamera: "" } });
  const video = el("video", { muted: true, playsinline: true, style: "display:block;max-width:100%;max-height:32vh;margin:0 auto 8px" });
  const cameraPane = el("div", { hidden: true, dataset: { camera: "", keepEnabled: "" } }, video,
    el("div", { class: "sh-kit-actions" },
      el("button", { type: "button", class: "sh-btn sh-btn-primary", text: t("conv_camera_shot"), dataset: { cameraShot: "" } }),
      el("button", { type: "button", class: "sh-btn", text: t("conv_camera_stop"), dataset: { cameraStop: "" } })));
  intake.zone.append(cameraOpen, deviceCamera);
  intake.zone.after(cameraPane);
  const stopCamera = bindScanCamera(kit.dialog, files => intake.add(files), text => kit.status(text));
  const cameraUsable = !cameraOpen.hidden;

  const heading = el("p", { class: "sh-kit-section-title", text: t("conv_to") });
  const choices = el("div", { class: "sh-kit-choices", role: "group", "aria-label": t("conv_to") });
  const notice = el("p", { class: "sh-kit-help" });
  const optionHost = el("div");
  const preview = el("div");
  kit.body.append(heading, choices, notice, optionHost, preview);

  let targets = [], target = null, wanted = prefs.target || null, frame = null;
  const urls = new Map();
  const is = (...ids) => () => ids.includes(target);
  const fields = fieldSet(kit, [
    { key: "mode", label: t("conversion_029"), type: "select", when: is("docx"),
      choices: [["text", t("conversion_030")], ["appearance", t("conversion_031")]] },
    { key: "imageType", label: t("conversion_032"), type: "select", when: is(...IMAGE_TARGETS), value: pref("imageType", "png"),
      choices: [["png", "PNG"], ["jpeg", "JPEG"]] },
    { key: "imageDpi", label: t("conv_dpi"), type: "select", when: is(...IMAGE_TARGETS), value: pref("dpi", "300"),
      choices: [["150", "150 dpi"], ["200", "200 dpi"], ["300", "300 dpi"], ["400", "400 dpi"], ["600", "600 dpi"]] },
    { key: "keepOriginal", label: t("conv_keep_original"), type: "checkbox", when: is(...IMAGE_TARGETS), value: prefs.keepOriginal !== false },
    { key: "pageMarks", label: t("conv_page_marks"), type: "checkbox", when: is("text"), value: prefs.pageMarks !== false },
    { key: "archiveDpi", label: t("conv_dpi"), type: "select", when: is("pdfa"), value: "200",
      choices: [["150", "150 dpi"], ["200", "200 dpi"], ["300", "300 dpi"]] },
    { key: "direction", label: t("conv_direction"), type: "select", when: is("cbz", "epub"), value: direction === "rtl" ? "rtl" : "ltr",
      choices: [["ltr", t("conv_ltr")], ["rtl", t("conv_rtl")]] },
    { key: "size", label: t("options_156"), type: "select", when: is("image-pdf"),
      choices: [["image", t("conversion_033")], ["a4", t("conversion_034")]] },
  ], optionHost);

  /** 追加されたファイルの種類から、選べる変換先と案内を決める。 */
  function available() {
    const kinds = new Set(intake.entries.map(e => e.kind));
    const groups = new Set([...kinds].map(groupOf));
    if (!kinds.size) { return { list: [], message: t("conv_empty") }; }
    if (groups.size > 1) {
      const names = ["pdf", "image", "doc"].filter(g => groups.has(g)).map(g => g === "doc" ? t("conv_kind_doc") : kindLabel(g));
      return { list: [], message: t("conv_mixed", names.join(" / ")) };
    }
    if (kinds.has("pdf")) { return { list: PDF_TARGETS() }; }
    if (kinds.has("image")) { return { list: [["image-pdf", "PDF", t("conversion_008")]] }; }
    if (intake.entries.length > 1) { return { list: [], message: t("conv_docs_one") }; }
    const kind = intake.entries[0].kind;
    return { list: [["print", "PDF", t(PRINT_HELP[kind])]], message: t("conversion_045") };
  }

  function sync() {
    const state = available();
    targets = state.list;
    const ids = targets.map(([id]) => id);
    target = ids.includes(wanted) ? wanted : ids.length === 1 ? ids[0] : null;
    const buttons = [];
    let lastGroup = null;
    for (const [id, title, description, group] of targets) {
      if (group && group !== lastGroup && targets.length > 1) {
        buttons.push(el("span", { class: "sh-kit-choice-group", text: group }));
      }
      lastGroup = group;
      buttons.push(el("button", {
        type: "button", "aria-pressed": String(id === target),
        onclick: () => { wanted = id; sync(); kit.invalidate(); choices.querySelector("[aria-pressed=true]")?.focus(); },
      }, el("span", { text: title }), el("small", { text: description })));
    }
    choices.replaceChildren(...buttons);
    heading.hidden = !targets.length;
    choices.style.display = targets.length ? "" : "none";
    const help = target && TARGET_HELP[target] ? t(TARGET_HELP[target]) : "";
    notice.textContent = state.message || help || (targets.length > 1 && !target ? t("conv_pick") : "");
    notice.hidden = !notice.textContent;
    fields.update();
    fields.box.style.display = Object.values(fields.rows).every(row => row.hidden) ? "none" : "";
    // 種類を各ファイルの説明の先頭に表示する
    intake.entries.forEach((entry, i) => {
      const small = intake.list.children[i]?.querySelector("small");
      if (small && !entry.error && !small.dataset.kind) {
        small.dataset.kind = entry.kind;
        small.textContent = kindLabel(entry.kind) + " · " + small.textContent;
      }
    });
    const images = intake.entries.every(e => e.kind === "image");
    cameraOpen.hidden = !cameraUsable || !images;
    if (!images || !cameraUsable) { stopCamera(); }
    runLabel();
    kit.refresh();
  }
  const runLabel = () => {
    if (!kit.result && !frame) { kit.run.textContent = target === "print" ? t("conversion_035") : t("conversion_036"); }
  };

  function clearPreview() {
    frame?.remove();
    frame = null;
    for (const url of urls.values()) { URL.revokeObjectURL(url); }
    urls.clear();
    kit.dialog.classList.remove("sh-kit-wide");
  }
  const invalidate = kit.invalidate;
  kit.invalidate = () => { clearPreview(); invalidate(); runLabel(); };
  // 印刷プレビューができたら、実行ボタンは印刷になる
  const execute = kit.execute;
  kit.execute = () => {
    if (frame && target === "print" && !kit.busy) { frame.contentWindow.focus(); frame.contentWindow.print(); return; }
    return execute();
  };
  kit.onClose = () => { stopCamera(); clearPreview(); };
  kit.canRun = () => !!target && intake.ready;

  kit.task = async (progress, signal) => {
    stopCamera();
    const entries = intake.entries.slice();
    const values = fields.values();
    // 0.22.0: 変換先と選択を覚えておく
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ target, imageType: values.imageType, dpi: values.imageDpi,
        keepOriginal: values.keepOriginal, pageMarks: values.pageMarks }));
    } catch {
      // 覚えられなくても変換は続ける
    }
    if (target === "print") { return printPreview(entries[0], progress, signal); }
    if (target === "image-pdf") {
      const blob = await imagesToPdf(entries.map(e => e.file), values.size,
        (n, total, detail) => progress(t("conversion_039", n, total, detail)), signal);
      return { blob, fileName: outputName(entries[0].name, "", "pdf") };
    }
    // PDF を1つずつ変換し、複数なら ZIP にまとめる
    const outputs = [], failed = [];
    for (const [i, entry] of entries.entries()) {
      signal.throwIfAborted();
      const prefix = entries.length > 1 ? t("conv_file_of", i + 1, entries.length) + " " : "";
      try {
        outputs.push(await convertOne(entry, target, { ...values, rotation: entry.current ? rotation : 0 }, message => progress(prefix + message), signal));
      } catch (error) {
        if (signal.aborted || entries.length === 1) { throw error; }
        failed.push(`${entry.name}: ${friendlyError(error)}`);
        console.warn(error);
      }
    }
    signal.throwIfAborted();
    if (!outputs.length) { throw new Error(failed.join(" / ")); }
    const result = await bundle(outputs, outputName(t("conv_zip_base"), target, "zip"));
    const notes = outputs.length === 1 && outputs[0].note ? [outputs[0].note] : [];
    if (failed.length) { notes.push(t("conv_failed", failed.length, failed.join(" / "))); }
    return { ...result, message: [`${result.fileName}（${formatBytes(result.blob.size)}）`, ...notes].join(" ") };
  };

  async function printPreview(entry, progress, signal) {
    clearPreview();
    progress(t("conversion_042"));
    kit.dialog.classList.add("sh-kit-wide");
    frame = el("iframe", { title: t("conversion_043"), sandbox: "allow-same-origin allow-modals",
      style: "display:block;width:100%;height:min(60vh,720px);box-sizing:border-box;border:1px solid var(--sh-btn-border);background:white" });
    preview.append(frame);
    try {
      await renderForPrint(entry.file, DOC_KINDS[entry.kind], frame.contentDocument, urls);
      signal.throwIfAborted();
    } catch (error) { clearPreview(); throw error; }
    kit.run.textContent = t("conversion_044");
    return { message: t("conversion_045") };
  }

  kit.open();
  sync();
  if (useCurrent) { intake.addCurrent?.(); }
  return kit;
}

/** PDF 1つを変換する。戻り値は {blob, fileName, note?}。 */
async function convertOne(entry, target, values, progress, signal) {
  progress(t("extractass_016"));
  const doc = await loadPdfFromBytes(await entry.read());
  const name = entry.name;
  const pages = (n, total) => { signal.throwIfAborted(); progress(t("conversion_039", n, total, "")); };
  try {
    if (["docx", "pptx", "xlsx"].includes(target)) {
      const { blob, note } = await pdfToOffice(doc, target, { mode: values.mode, progress: pages });
      return { blob, note, fileName: outputName(name, "", target) };
    }
    if (target === "pdfa") {
      const bytes = await archivePdf(doc, Number(values.archiveDpi), progress, signal);
      return { blob: pdfBlob(bytes), fileName: outputName(name, "PDF-A-2b", "pdf") };
    }
    if (target === "embedded" || target === "attachments") {
      const images = target === "embedded";
      const { blob, count, note } = await extractAssets(images ? "embedded-images" : "attachments", doc, progress, signal);
      return { blob, note: t("conv_count", count) + (note ? " " + note : ""),
        fileName: outputName(name, t(images ? "conv_sfx_embedded" : "conv_sfx_attachments"), "zip") };
    }
    const markdown = target === "md", format = markdown ? "text" : target;
    const output = await convertPdf(doc, format, {
      // 0.22.0: 画像・EPUB・CBZ は、解像度・形式・元の JPEG を使うかを選べる(ビューアの「ほかの形式で保存…」と同じ)
      baseName: name, dpi: IMAGE_TARGETS.includes(target) ? Number(values.imageDpi) || 300 : 150,
      imageType: IMAGE_TARGETS.includes(target) ? values.imageType || "png" : "png",
      keepOriginal: IMAGE_TARGETS.includes(target) ? values.keepOriginal !== false : false,
      pageMarks: !markdown && values.pageMarks !== false, direction: values.direction, rotation: values.rotation || 0,
      onProgress: pages, isCanceled: () => signal.aborted,
    });
    signal.throwIfAborted();
    if (output.emptyText) { throw new Error(t("conversion_046")); }
    let blob = output.blob;
    if (markdown) {
      const blocks = (await blob.text()).split("\f").map((s, i) => "## " + (i + 1) + t("conversion_047") +
        s.trim().replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]).replace(/([\\`*_{}\[\]#!|~])/g, "\\$1"));
      blob = new Blob([blocks.join("\n\n") + "\n"], { type: "text/markdown;charset=utf-8" });
    }
    const ext = { images: "zip", text: "txt", md: "md", epub: "epub", cbz: "cbz" }[target];
    return { blob, fileName: outputName(name, target === "images" ? t("conv_sfx_images") : "", ext) };
  } finally { await doc.loadingTask.destroy().catch(() => {}); }
}
