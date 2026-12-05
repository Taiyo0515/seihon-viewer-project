/** OCR・パスワードの設定と解除・修復。 */
import { formatBytes } from "../../common/files.js";
import { recognizePdf, rewritePdf } from "../document-processing.js";
import { bundle, fieldSet, fileIntake, outputName, toolDialog } from "./tool-kit.js";
import { t } from "../../common/i18n.js";

export const DOCUMENT_TOOLS = [
  { id: "ocr", title: t("documentto_001"), description: t("documentto_002"), category: t("kitcat_review") },
  { id: "protect", title: t("documentto_004"), description: t("documentto_005"), category: t("kitcat_security") },
  { id: "unlock", title: t("documentto_006"), description: t("documentto_007"), category: t("kitcat_security") },
  { id: "repair", title: t("documentto_008"), description: t("documentto_009"), category: t("kitcat_optimize") },
];

const validPassword = value =>
  new TextEncoder().encode(value).length <= 127 && !value.startsWith("@") && !/[\x00-\x1F]/u.test(value);

export function runDocumentTool(id) {
  const tool = DOCUMENT_TOOLS.find(item => item.id === id);
  if (!tool) { throw new Error(t("documentto_010")); }
  const help = { ocr: t("doc_help_ocr"), protect: t("doc_help_protect"), unlock: t("doc_help_unlock"), repair: t("doc_help_repair") }[id];
  const kit = toolDialog({ title: tool.title, help });
  // パスワードは開いている PDF からは使えない(画面上の文書は解除済みのことがあるため、元のファイルを選ぶ)
  // 0.22.3: 修復は壊れた PDF を受け付けるのが目的なので、足したときにページ数を数えない(数えられないファイルをはじいていた)
  const intake = fileIntake(kit, { multiple: id !== "unlock" && id !== "protect", current: id === "ocr" || id === "repair", pageCount: id !== "unlock" && id !== "repair" });
  const defs = {
    ocr: [
      { key: "lang", label: t("doc_ocr_lang"), type: "select", choices: [["jpn+eng", t("doc_ocr_lang_ja")], ["eng", t("doc_ocr_lang_en")]] },
      { key: "format", label: t("doc_ocr_format"), type: "select", choices: [["pdf", t("doc_ocr_pdf")], ["txt", t("doc_ocr_txt")]] },
    ],
    protect: [
      { key: "password", label: t("doc_open_password"), type: "password" },
      { key: "confirm", label: t("doc_confirm_password"), type: "password" },
      { key: "owner", label: t("doc_owner_password"), type: "password", hint: t("doc_owner_hint") },
      { key: "print", label: t("doc_restrict_print"), type: "checkbox" },
      { key: "modify", label: t("doc_restrict_modify"), type: "checkbox" },
      { key: "extract", label: t("doc_restrict_copy"), type: "checkbox" },
    ],
    unlock: [{ key: "password", label: t("doc_current_password"), type: "password" }],
    repair: [],
  }[id];
  const fields = defs.length ? fieldSet(kit, defs) : null;
  for (const input of kit.body.querySelectorAll("input[type=password]")) { input.autocomplete = "off"; input.maxLength = 127; }
  kit.canRun = () => intake.ready && (id !== "protect" && id !== "unlock" || !!fields.values().password);
  kit.task = async (progress, signal) => {
    const v = fields?.values() || {};
    if (id === "protect") {
      if (v.password !== v.confirm) { throw new Error(t("doc_mismatch")); }
      if (!validPassword(v.password) || !validPassword(v.owner)) { throw new Error(t("documentto_012")); }
    }
    const outputs = [];
    let warned = false;
    let rebuiltPages = 0;
    for (const [index, entry] of intake.entries.entries()) {
      signal.throwIfAborted();
      const prefix = intake.entries.length > 1 ? `${index + 1}/${intake.entries.length} ` : "";
      progress(prefix + t("documentto_013"));
      const bytes = await entry.read();
      const textOnly = id === "ocr" && v.format === "txt";
      const output = id === "ocr"
        ? await recognizePdf(bytes, { language: v.lang, textOnly, signal, progress: msg => progress(prefix + msg) })
        : await rewritePdf(id, bytes, v.password || "", signal, {
          owner: v.owner, restrict: id === "protect" ? { print: v.print, modify: v.modify, extract: v.extract } : null,
        });
      warned ||= !!output.warning;
      if (output.rebuilt) { rebuiltPages += output.pages; }
      const suffix = { ocr: "OCR", protect: t("documentto_014"), unlock: t("documentto_015"), repair: t("documentto_016") }[id];
      outputs.push({ blob: output.blob, fileName: outputName(entry.name, suffix, textOnly ? "txt" : "pdf") });
    }
    const result = await bundle(outputs, outputName(intake.entries[0].name, tool.title, "zip"));
    return { ...result, message: `${result.fileName}（${formatBytes(result.blob.size)}）` + (warned ? " " + t("documentto_018") : "") + (rebuiltPages ? ` ${t("doc_rebuilt")} (${t("kit_pages", rebuiltPages)})` : "") };
  };
  kit.open();
}
