import { convertPdf } from "../ebook/pdf-convert.js";
import { loadPdfFromBytes } from "../page-export.js";
import { baseName, sanitizeFileName, saveBlobAs } from "../../common/files.js";
import { t } from "../../common/i18n.js";

const summary = { type: "key-points", length: "medium", expectedInputLanguages: ["ja", "en"], outputLanguage: "ja", format: "plain-text" };
const choices = [
  { id: "summarize", title: t("locallangu_001"), description: t("locallangu_002"), api: "Summarizer", options: summary },
  { id: "translate-ja", title: t("locallangu_003"), description: t("locallangu_004"), api: "Translator", options: { sourceLanguage: "en", targetLanguage: "ja" } },
  { id: "translate-en", title: t("locallangu_005"), description: t("locallangu_006"), api: "Translator", options: { sourceLanguage: "ja", targetLanguage: "en" } },
];

// ブラウザがモデルを用意済みの項目だけ表示する。文書を外部サービスへ送信しない。
export async function availableLanguageTools() {
  const usable = await Promise.all(choices.map(async item => {
    try { return await globalThis[item.api]?.availability(item.options) === "available"; } catch { return false; }
  }));
  return choices.filter((_, i) => usable[i]).map(item => ({ ...item, category: t("kitcat_review") }));
}

export function runLanguageTool(id) {
  const item = choices.find(t => t.id === id);
  const d = document.createElement("dialog");
  d.className = "sh-local-tool";
  d.setAttribute("aria-label", item.title);
  d.innerHTML = t("locallangu_008");
  const q = s => d.querySelector(s), input = q("input"), submit = q("[type=submit]"), save = q("[data-save]"), output = q("textarea"), status = q("[role=status]");
  q("h2").textContent = item.title;
  const controller = new AbortController(), signal = controller.signal;
  let filename = "";
  input.onchange = () => { output.value = ""; output.hidden = true; save.disabled = true; status.textContent = ""; };
  q("form").onsubmit = async e => {
    e.preventDefault();
    const file = input.files[0];
    if (submit.disabled || !file) { return; }
    input.disabled = submit.disabled = save.disabled = true;
    output.hidden = true; output.value = "";
    let session, doc;
    try {
      session = await globalThis[item.api].create({ ...item.options, signal });
      doc = await loadPdfFromBytes(new Uint8Array(await file.arrayBuffer()));
      const { blob, emptyText } = await convertPdf(doc, "text", { isCanceled: () => signal.aborted });
      if (emptyText) { throw new Error(t("locallangu_009")); }
      const pages = (await blob.text()).split("\f"), blocks = [];
      for (const [i, page] of pages.entries()) {
        signal.throwIfAborted();
        status.textContent = (i + 1) + " / " + pages.length + t("locallangu_010");
        const segments = [];
        const chars = Array.from(page.trim());
        for (let start = 0; start < chars.length; start += 1800) {
          const part = chars.slice(start, start + 1800).join("");
          segments.push(id === "summarize" ? await session.summarize(part, { signal }) : await session.translate(part, { signal }));
        }
        blocks.push("［" + (i + 1) + t("locallangu_011") + segments.join("\n"));
      }
      output.value = blocks.join("\n\n"); output.hidden = false; save.disabled = false;
      filename = sanitizeFileName(baseName(file.name)) + "_" + item.title + ".txt";
      status.textContent = t("locallangu_012");
    } catch (err) { status.textContent = err.message || String(err); }
    finally {
      input.disabled = submit.disabled = false;
      try { session?.destroy(); } finally { await doc?.loadingTask.destroy(); }
    }
  };
  save.onclick = async () => {
    const r = await saveBlobAs(new Blob([output.value], { type: "text/plain;charset=utf-8" }), filename);
    if (!r.ok && !r.canceled) { status.textContent = r.error || t("options_310"); }
  };
  q("[data-close]").onclick = () => d.close();
  d.addEventListener("close", () => { controller.abort(); d.remove(); }, { once:true });
  document.body.append(d); d.showModal();
}
