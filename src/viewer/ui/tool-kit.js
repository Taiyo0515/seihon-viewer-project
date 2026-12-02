/**
 * PDF ツール共通の部品。
 * - toolDialog: 見出し・本文・状態表示・実行ボタンをそろえたダイアログ。実行 → 保存の2段階を受け持つ
 * - fileIntake: ファイル選択・ドロップ・開いている PDF の利用・並べ替えをまとめた入力欄
 * - fieldSet: 設定項目(選択・数値・文字・チェック)を定義から作る
 */
import { baseName, createZip, formatBytes, sanitizeFileName, saveBlobAs } from "../../common/files.js";
import { loadPdfFromBytes } from "../page-export.js";
import { t } from "../../common/i18n.js";

export const PDF_ACCEPT = ".pdf,application/pdf";

const KINDS = [
  ["pdf", /\.pdf$/i, /^application\/pdf$/],
  ["image", /\.(jpe?g|png|webp|bmp|gif|tiff?|avif)$/i, /^image\//],
  ["docx", /\.docx$/i, null],
  ["pptx", /\.pptx$/i, null],
  ["xlsx", /\.xlsx$/i, null],
  ["text", /\.(txt|md|markdown|log|csv)$/i, /^text\/plain$/],
  ["html", /\.html?$/i, /^text\/html$/],
];

/** ファイルの種類("pdf" / "image" / "docx" / ... / "other")。 */
export function kindOf(file) {
  for (const [kind, ext, mime] of KINDS) {
    if (ext.test(file.name || "") || (mime && mime.test(file.type || ""))) { return kind; }
  }
  return "other";
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) { continue; }
    if (key === "class") { node.className = value; }
    else if (key === "text") { node.textContent = value; }
    else if (key === "dataset") { Object.assign(node.dataset, value); }
    else if (key.startsWith("on")) { node.addEventListener(key.slice(2), value); }
    else if (key in node && typeof value !== "string") { node[key] = value; }
    else { node.setAttribute(key, value === true ? "" : value); }
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

export function button(text, onclick, { primary = false, label, cls = "" } = {}) {
  return el("button", { type: "button", class: `sh-btn${primary ? " sh-btn-primary" : ""} ${cls}`.trim(), text, onclick, "aria-label": label });
}

/** 画面で開いている PDF(書き込み・ページ編集を反映したもの)を取り出す手段。無ければ null。 */
export function currentPdfSource() {
  const info = window.__seihonViewer;
  const doc = info?.app?.pdfDocument;
  if (!doc || !info.pageEditor) { return null; }
  return {
    name: sanitizeFileName(info.docSource?.baseName?.() || "document") + ".pdf",
    async read() {
      info.pageEditor.sweepDeletedEditors?.();
      const bytes = await info.pageEditor.buildEditedBytes(doc);
      if (info.app.pdfDocument !== doc) { throw new Error(t("conversion_038")); }
      return new Uint8Array(bytes);
    },
  };
}

/** PDF のよくある失敗を、利用者向けの文に直す。 */
export function friendlyError(error) {
  const message = String(error?.message || error || "");
  if (error?.name === "PasswordException" || /password|encrypted/i.test(message)) { return t("kit_err_password"); }
  if (/Failed to parse PDF|parse PDF document|Invalid PDF|No PDF header|InvalidPDFException/i.test(message) || error?.name === "InvalidPDFException") {
    return t("kit_err_broken");
  }
  return message || t("pdftools_062");
}

export const outputName = (name, suffix, extension) =>
  `${sanitizeFileName(baseName(name))}${suffix ? "_" + suffix : ""}.${extension}`;

export const pdfBlob = bytes => new Blob([bytes], { type: "application/pdf" });

/** 複数の結果を1つにまとめる(1つならそのまま、2つ以上なら ZIP)。 */
export async function bundle(outputs, zipName) {
  if (outputs.length === 1) { return outputs[0]; }
  const names = new Set();
  const parts = outputs.map(o => {
    let name = o.fileName;
    for (let i = 2; names.has(name.toLowerCase()); i++) { name = o.fileName.replace(/(\.[^.]*)?$/, ` (${i})$1`); }
    names.add(name.toLowerCase());
    return { name, blob: o.blob };
  });
  return { blob: await createZip(parts), fileName: zipName };
}

/**
 * ツールのダイアログ。
 * @param {{title:string, help?:string, wide?:boolean, runLabel?:string}} o
 * @returns 操作用のオブジェクト。kit.task に (progress, signal) => 結果 を設定すると、実行ボタンで呼ばれる。
 *   結果は {blob, fileName, message?} (保存へ進む) または {message} (完了のみ)。
 */
export function toolDialog({ title, help = "", wide = false, runLabel = t("pdftools_067") }) {
  document.querySelector(".sh-kit-dialog")?.remove();
  const status = el("p", { class: "sh-kit-status", role: "status", "aria-live": "polite" });
  const run = button(runLabel, () => kit.execute(), { primary: true });
  const close = button(t("ceClose"), () => kit.close());
  const heading = el("h2", { id: "shKitTitle", text: title });
  const body = el("div", { class: "sh-kit-body" });
  const extra = el("div", { class: "sh-kit-actions" });
  const openInViewer = button(t("coll2_viewer"), async () => {
    const r = kit.result;
    if (!r?.blob) { return; }
    const bytes = new Uint8Array(await r.blob.arrayBuffer());
    kit.close();
    await window.__seihonViewer?.openPdf?.(bytes, r.fileName);
  });
  openInViewer.hidden = true;
  openInViewer.title = t("kit_viewer_title");
  const dialog = el("dialog", { class: `sh-dialog sh-kit-dialog${wide ? " sh-kit-wide" : ""}`, "aria-labelledby": "shKitTitle" },
    el("header", {}, heading, close),
    body,
    el("footer", {}, status, extra, openInViewer, run));
  if (help) { body.append(el("p", { class: "sh-kit-help", text: help })); }
  const opener = document.activeElement;
  let controller = null;
  const kit = {
    dialog, body, footer: dialog.querySelector("footer"), extra, run, heading,
    result: null, busy: false, saving: false, task: null, canRun: () => true,
    status(message = "") { status.textContent = message; },
    invalidate() {
      kit.result = null;
      openInViewer.hidden = true;
      run.textContent = runLabel;
      status.textContent = "";
      kit.refresh();
    },
    refresh() {
      run.disabled = kit.busy || (!kit.result && !kit.canRun());
      close.disabled = kit.saving;
      for (const node of body.querySelectorAll("input,select,button,textarea")) {
        if (!node.closest("[data-keep-enabled]")) { node.disabled = kit.busy || node.dataset.off === "true"; }
      }
      kit.onRefresh?.();
    },
    async execute() {
      if (kit.busy || run.disabled) { return; }
      kit.busy = true;
      controller = new AbortController();
      const signal = controller.signal;
      const progress = message => { if (!signal.aborted && dialog.open) { status.textContent = message; } };
      kit.refresh();
      try {
        if (kit.result?.blob) {
          kit.saving = true; kit.refresh();
          const saved = await saveBlobAs(kit.result.blob, kit.result.fileName);
          if (!saved.ok && !saved.canceled) { throw new Error(saved.error || t("options_310")); }
          progress(saved.ok ? t("kit_saved", kit.result.fileName) : t("regioncapt_020"));
          return;
        }
        progress(t("pdftools_076"));
        const result = await kit.task(progress, signal);
        signal.throwIfAborted();
        if (!dialog.open) { return; }
        if (result?.blob) {
          kit.result = result;
          // 0.19: PDF の結果は、保存しないでビューアで開くこともできる(続けて印刷・製本などに使う)
          openInViewer.hidden = !(window.__seihonViewer?.openPdf && /\.pdf$/i.test(result.fileName || ""));
          run.textContent = t("outputdial_011");
          progress(result.message || `${result.fileName}（${formatBytes(result.blob.size)}）`);
          run.focus();
        } else if (result?.message) { progress(result.message); }
      } catch (error) {
        if (!signal.aborted && dialog.open) { kit.result = null; openInViewer.hidden = true; progress(friendlyError(error)); console.warn(error); }
      } finally {
        kit.busy = kit.saving = false;
        controller = null;
        if (dialog.open) { kit.refresh(); }
      }
    },
    close() { if (!kit.saving) { controller?.abort(); dialog.close(); } },
    open() {
      document.body.append(dialog);
      kit.refresh();
      dialog.showModal();
      (body.querySelector("[data-autofocus]") || run).focus();
    },
  };
  dialog.addEventListener("cancel", event => {
    if (kit.saving) { event.preventDefault(); } else { controller?.abort(); }
  });
  dialog.addEventListener("close", () => {
    controller?.abort();
    kit.result = null;
    kit.onClose?.();
    dialog.remove();
    if (opener?.isConnected) { opener.focus(); }
  }, { once: true });
  for (const name of ["dragover", "drop"]) {
    dialog.addEventListener(name, event => {
      if (!event.dataTransfer?.types?.includes("Files")) { return; }
      event.preventDefault();
      if (name === "drop" && kit.onDrop && !kit.busy) { kit.onDrop([...event.dataTransfer.files]); }
    });
  }
  return kit;
}

/**
 * ファイルの入力欄。entries の各要素は {name, size, kind, pages?, error?, read(): Promise<Uint8Array>}。
 * @param kit toolDialog の戻り値
 * @param {{accept?:string, multiple?:boolean, kinds?:string[]|null, current?:boolean, pageCount?:boolean,
 *   min?:number, onChange?:Function, hint?:string}} o
 */
export function fileIntake(kit, { accept = PDF_ACCEPT, multiple = false, kinds = ["pdf"], current = true, pageCount = true, min = 1, onChange, hint } = {}) {
  const entries = [];
  const picker = el("input", { type: "file", accept, multiple, hidden: true });
  const choose = button(multiple ? t("pdftools_065") : t("pdftools_066"), () => picker.click());
  choose.dataset.autofocus = "";
  const source = current ? currentPdfSource() : null;
  const useCurrent = source ? button(t("kit_use_current"), () => addCurrent()) : null;
  const zone = el("div", { class: "sh-kit-drop" }, choose, useCurrent, el("span", { text: hint || t("kit_or_drop") }), picker);
  const list = el("ol", { class: "sh-kit-files" });
  kit.body.append(zone, list);
  const intake = { entries, zone, list, picker, get ready() { return entries.length >= min && entries.every(e => e.ready && !e.error); } };

  const changed = () => { draw(); kit.invalidate(); onChange?.(entries); };
  async function inspect(entry) {
    try {
      if (entry.kind === "pdf" && pageCount) {
        const doc = await loadPdfFromBytes(await entry.read());
        entry.pages = doc.numPages;
        await doc.loadingTask.destroy();
      }
    } catch (error) { entry.error = friendlyError(error); }
    entry.ready = true;
    if (entries.includes(entry)) { changed(); }
  }
  function accepts(file) {
    const kind = kindOf(file);
    return !kinds || kinds.includes(kind);
  }
  function add(files) {
    if (kit.busy || !files.length) { return; }
    const usable = files.filter(accepts);
    if (!usable.length) { kit.status(t("kit_err_type")); return; }
    if (!multiple) { entries.length = 0; }
    const added = (multiple ? usable : usable.slice(0, 1)).map(file => ({
      name: file.name, size: file.size, kind: kindOf(file), file,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    }));
    entries.push(...added);
    changed();
    if (usable.length < files.length) { kit.status(t("kit_skipped_type", files.length - usable.length)); }
    added.forEach(inspect);
  }
  async function addCurrent() {
    if (kit.busy) { return; }
    let data;
    try { data = await source.read(); } catch (error) { kit.status(friendlyError(error)); return; }
    if (!multiple) { entries.length = 0; }
    const entry = { name: source.name, size: data.length, kind: "pdf", current: true, read: async () => data.slice() };
    entries.push(entry);
    changed();
    inspect(entry);
  }
  intake.add = add;
  intake.addCurrent = source ? addCurrent : null;
  picker.onchange = () => { add([...picker.files]); picker.value = ""; };
  kit.onDrop = add;

  function draw() {
    list.replaceChildren();
    entries.forEach((entry, index) => {
      const detail = entry.error || (!entry.ready ? t("pdftools_071")
        : [entry.current ? t("kit_current_label") : "", entry.pages ? t("kit_pages", entry.pages) : "", formatBytes(entry.size)].filter(Boolean).join(" · "));
      const row = el("li", { class: entry.error ? "sh-kit-error" : "" },
        el("span", { title: entry.name }, entry.name, el("small", { text: detail })));
      if (multiple && entries.length > 1) {
        for (const [dir, text] of [[-1, "↑"], [1, "↓"]]) {
          const b = button(text, () => {
            [entries[index], entries[index + dir]] = [entries[index + dir], entries[index]];
            changed();
            list.children[index + dir]?.querySelector("button")?.focus();
          }, { label: t("pdftools_072", entry.name, dir < 0 ? t("pdftools_077") : t("pdftools_078")) });
          if (index + dir < 0 || index + dir >= entries.length) { b.dataset.off = "true"; b.disabled = true; }
          row.append(b);
        }
      }
      row.append(button(t("pdftools_073"), () => { entries.splice(index, 1); changed(); choose.focus(); }, { label: t("pdftools_074", entry.name) }));
      list.append(row);
    });
    list.hidden = !entries.length;
  }
  draw();
  return intake;
}

/**
 * 設定項目を定義から作る。
 * 定義: {key, label, type:"select"|"number"|"text"|"checkbox"|"color"|"file"|"textarea", choices?:[[value,label]], value?, min?, max?, step?,
 *   placeholder?, hint?, accept?, when?(values)=>boolean}
 */
export function fieldSet(kit, defs, host = kit.body) {
  const box = el("div", { class: "sh-kit-fields" });
  const inputs = {};
  const rows = {};
  for (const def of defs) {
    let input;
    if (def.type === "select") {
      input = el("select", { name: def.key });
      for (const [value, text] of def.choices) { input.add(new Option(text, value)); }
      if (def.value !== undefined) { input.value = def.value; }
    } else if (def.type === "textarea") {
      input = el("textarea", { name: def.key, rows: def.rows || 4, placeholder: def.placeholder });
      input.value = def.value ?? "";
    } else {
      input = el("input", { name: def.key, type: def.type || "text", placeholder: def.placeholder, accept: def.accept });
      for (const key of ["min", "max", "step", "maxLength"]) { if (def[key] !== undefined) { input[key] = def[key]; } }
      if (def.type === "checkbox") { input.checked = !!def.value; } else if (def.value !== undefined) { input.value = def.value; }
    }
    inputs[def.key] = input;
    const row = def.type === "checkbox"
      ? el("label", { class: "sh-kit-check" }, input, el("span", { text: def.label }))
      : el("label", {}, el("span", { text: def.label }), input);
    if (def.hint) { row.append(el("small", { text: def.hint })); }
    if (def.wide) { row.classList.add("sh-kit-wide-field"); }
    rows[def.key] = row;
    box.append(row);
  }
  const values = () => Object.fromEntries(Object.entries(inputs).map(([k, i]) =>
    [k, i.type === "checkbox" ? i.checked : i.type === "file" ? i.files[0] || null : i.value]));
  const update = () => {
    const v = values();
    for (const def of defs) { if (def.when) { rows[def.key].hidden = !def.when(v); } }
  };
  box.addEventListener("input", () => { update(); kit.invalidate(); });
  box.addEventListener("change", () => { update(); kit.invalidate(); });
  host.append(box);
  update();
  return { box, inputs, rows, values, update };
}

/** 数値を検査して返す。 */
export function integer(value, min, max, label) {
  const n = Number(value);
  if (value === "" || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new Error(t("pdftoolope_001", label, min, max));
  }
  return n;
}

export function number(value, min, max, label) {
  const n = Number(value);
  if (value === "" || !Number.isFinite(n) || n < min || n > max) {
    throw new Error(t("kit_err_number", label, min, max));
  }
  return n;
}

/** UI スレッドを止めないよう、ときどき処理を譲る。 */
export const yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0));
