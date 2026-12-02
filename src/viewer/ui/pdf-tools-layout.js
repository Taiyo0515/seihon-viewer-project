/** ページの配置に関わる PDF ツールの画面: 結合・分割・余白の切り取り・ページサイズの統一・N-up・重ね合わせ。 */
import { bundle, fieldSet, fileIntake, integer, number, outputName, pdfBlob, toolDialog } from "./tool-kit.js";
import { cropPdf, mergePdfs, nupPdf, overlayPdf, resizePdf, splitPdf } from "../pdf-ops/layout.js";
import { t } from "../../common/i18n.js";

export const LAYOUT_TOOLS = [
  { id: "merge", title: t("lay_merge_title"), description: t("lay_merge_desc"), category: t("kitcat_pages") },
  { id: "split", title: t("lay_split_title"), description: t("lay_split_desc"), category: t("kitcat_pages") },
  { id: "crop", title: t("lay_crop_title"), description: t("lay_crop_desc"), category: t("kitcat_pages") },
  { id: "resize", title: t("lay_resize_title"), description: t("lay_resize_desc"), category: t("kitcat_pages") },
  { id: "nup", title: t("lay_nup_title"), description: t("lay_nup_desc"), category: t("kitcat_pages") },
  { id: "overlay", title: t("lay_overlay_title"), description: t("lay_overlay_desc"), category: t("kitcat_edit") },
];

const PAPERS = [["a4", "A4"], ["a3", "A3"], ["a5", "A5"], ["b4", "B4 (JIS)"], ["b5", "B5 (JIS)"], ["letter", "Letter"], ["legal", "Legal"]];
const FIRST_PAGE = ["first", t("lay_paper_first")];
const ORIENTATIONS = [["auto", t("lay_orient_auto")], ["portrait", t("lay_orient_portrait")], ["landscape", t("lay_orient_landscape")]];
const PAGES_FIELD = { key: "pages", label: t("pdftools_027"), placeholder: t("pdftools_028") };
const mmField = (key, label, value, extra = {}) => ({ key, label, type: "number", value, min: 0, step: "any", ...extra });
const mmValue = (value, label, max = 500) => number(value, 0, max, label);

/** 1つの PDF を選ぶダイアログの共通部分。 */
function singleTool(id, defs) {
  const tool = LAYOUT_TOOLS.find(item => item.id === id);
  const kit = toolDialog({ title: tool.title, help: t(`lay_${id}_help`) });
  const intake = fileIntake(kit);
  const fields = fieldSet(kit, defs);
  kit.canRun = () => intake.ready;
  return { kit, intake, fields, source: async () => ({ name: intake.entries[0].name, bytes: await intake.entries[0].read() }) };
}

const tools = {
  merge() {
    const kit = toolDialog({ title: t("lay_merge_title"), help: t("lay_merge_help") });
    const intake = fileIntake(kit, { multiple: true, min: 2 });
    const fields = fieldSet(kit, [
      { key: "mode", label: t("lay_merge_mode"), type: "select", wide: true,
        choices: [["append", t("lay_merge_append")], ["alternate", t("lay_merge_alternate")]] },
      { key: "reverseBack", label: t("lay_merge_reverse"), type: "checkbox", value: true, wide: true, when: v => v.mode === "alternate" },
      { key: "bookmarks", label: t("lay_merge_bookmarks"), type: "checkbox", value: true, wide: true, when: v => v.mode === "append" },
    ]);
    const alternate = () => fields.values().mode === "alternate";
    kit.canRun = () => intake.ready && (!alternate() || intake.entries.length === 2);
    kit.onRefresh = () => {
      if (!kit.busy && !kit.result && alternate() && intake.entries.length > 2) { kit.status(t("lay_err_alternate")); }
    };
    kit.task = async (progress, signal) => {
      const sources = [];
      for (const [i, entry] of intake.entries.entries()) {
        signal.throwIfAborted();
        progress(t("lay_reading", i + 1, intake.entries.length));
        sources.push({ name: entry.name, pages: entry.pages, bytes: await entry.read() });
      }
      const bytes = await mergePdfs(sources, fields.values(), progress, signal);
      return { blob: pdfBlob(bytes), fileName: outputName(sources[0].name, t("lay_suffix_merge"), "pdf") };
    };
    return kit;
  },

  split() {
    const { kit, fields, source } = singleTool("split", [
      { key: "mode", label: t("lay_split_mode"), type: "select", choices: [
        ["pages", t("lay_split_by_pages")], ["ranges", t("lay_split_by_ranges")],
        ["bookmarks", t("lay_split_by_bookmarks")], ["size", t("lay_split_by_size")]] },
      { key: "step", label: t("lay_split_step"), type: "number", value: 1, min: 1, when: v => v.mode === "pages" },
      { key: "ranges", label: t("lay_split_ranges"), placeholder: t("lay_split_ranges_ph"), hint: t("lay_split_ranges_hint"), when: v => v.mode === "ranges" },
      { key: "size", label: t("lay_split_size"), type: "number", value: 10, min: 0.1, step: "any", hint: t("lay_split_size_hint"), when: v => v.mode === "size" },
    ]);
    kit.task = async (progress, signal) => {
      const v = fields.values();
      const options = { mode: v.mode, ranges: v.ranges };
      if (v.mode === "pages") { options.step = integer(v.step, 1, 100000, t("lay_split_step")); }
      if (v.mode === "size") { options.maxBytes = Math.floor(number(v.size, 0.1, 10000, t("lay_split_size")) * 1024 * 1024); }
      const src = await source();
      const { parts, oversized } = await splitPdf(src, options, progress, signal);
      const result = await bundle(parts.map(p => ({ blob: pdfBlob(p.bytes), fileName: p.name })),
        outputName(src.name, t("lay_suffix_split"), "zip"));
      const message = [t("lay_split_done", parts.length, result.fileName), oversized ? t("lay_split_oversized", oversized) : ""];
      return { ...result, message: message.filter(Boolean).join(" ") };
    };
    return kit;
  },

  crop() {
    const manual = v => v.mode === "manual";
    const { kit, fields, source } = singleTool("crop", [
      { key: "mode", label: t("lay_crop_mode"), type: "select", choices: [["manual", t("lay_crop_manual")], ["auto", t("lay_crop_auto")]] },
      PAGES_FIELD,
      { key: "same", label: t("lay_crop_same"), type: "checkbox", value: true, wide: true, when: manual },
      mmField("all", t("lay_crop_all"), 10, { when: v => manual(v) && v.same }),
      ...["top", "right", "bottom", "left"].map(side => mmField(side, t(`lay_side_${side}`), 10, { when: v => manual(v) && !v.same })),
      mmField("padding", t("lay_crop_padding"), 3, { when: v => !manual(v) }),
    ]);
    kit.task = async (progress, signal) => {
      const v = fields.values();
      const options = { mode: v.mode, pages: v.pages };
      if (manual(v)) {
        for (const side of ["top", "right", "bottom", "left"]) {
          options[side] = v.same ? mmValue(v.all, t("lay_crop_all")) : mmValue(v[side], t(`lay_side_${side}`));
        }
      } else { options.padding = mmValue(v.padding, t("lay_crop_padding"), 100); }
      const src = await source();
      const result = await cropPdf(src.bytes, options, progress, signal);
      const fileName = outputName(src.name, t("lay_suffix_crop"), "pdf");
      const notes = [t("lay_crop_done", result.changed, fileName)];
      if (result.blank) { notes.push(t("lay_crop_blank", result.blank)); }
      if (result.tooSmall) { notes.push(t("lay_crop_skipped", result.tooSmall)); }
      return { blob: pdfBlob(result.bytes), fileName, message: notes.join(" ") };
    };
    return kit;
  },

  resize() {
    const { kit, fields, source } = singleTool("resize", [
      { key: "paper", label: t("lay_paper"), type: "select", choices: [...PAPERS, FIRST_PAGE] },
      { key: "orientation", label: t("lay_orientation"), type: "select", choices: [
        ["auto", t("lay_orient_follow")], ORIENTATIONS[1], ORIENTATIONS[2]] },
      { key: "fit", label: t("lay_resize_fit"), type: "select", wide: true, choices: [
        ["fit", t("lay_resize_fit_scale")], ["center", t("lay_resize_fit_center")]] },
    ]);
    kit.task = async (progress, signal) => {
      const src = await source();
      const bytes = await resizePdf(src.bytes, fields.values(), progress, signal);
      return { blob: pdfBlob(bytes), fileName: outputName(src.name, t("lay_suffix_resize"), "pdf") };
    };
    return kit;
  },

  nup() {
    const { kit, fields, source } = singleTool("nup", [
      { key: "per", label: t("lay_nup_per"), type: "select", value: "4",
        choices: [2, 4, 6, 8, 9, 16].map(n => [String(n), t("lay_nup_per_value", n)]) },
      { key: "paper", label: t("lay_nup_sheet"), type: "select", choices: [PAPERS[0], PAPERS[1], PAPERS[5], FIRST_PAGE] },
      { key: "orientation", label: t("lay_orientation"), type: "select", choices: ORIENTATIONS },
      { key: "order", label: t("lay_nup_order"), type: "select", choices: [["rows", t("lay_nup_rows")], ["columns", t("lay_nup_columns")]] },
      mmField("margin", t("lay_nup_margin"), 5),
      mmField("gap", t("lay_nup_gap"), 3),
      { key: "rtl", label: t("lay_nup_rtl"), type: "checkbox", wide: true },
      { key: "border", label: t("lay_nup_border"), type: "checkbox", wide: true },
    ]);
    kit.task = async (progress, signal) => {
      const v = fields.values();
      const options = { ...v, per: Number(v.per), margin: mmValue(v.margin, t("lay_nup_margin"), 100), gap: mmValue(v.gap, t("lay_nup_gap"), 100) };
      const src = await source();
      const bytes = await nupPdf(src.bytes, options, progress, signal);
      return { blob: pdfBlob(bytes), fileName: outputName(src.name, t("lay_suffix_nup", options.per), "pdf") };
    };
    return kit;
  },

  overlay() {
    const { kit, intake, fields, source } = singleTool("overlay", [
      { key: "overlay", label: t("lay_overlay_file"), type: "file", accept: ".pdf,application/pdf", wide: true },
      { key: "position", label: t("lay_overlay_position"), type: "select", choices: [["above", t("lay_overlay_above")], ["below", t("lay_overlay_below")]] },
      { key: "mapping", label: t("lay_overlay_mapping"), type: "select", choices: [
        ["first", t("lay_overlay_first")], ["cycle", t("lay_overlay_cycle")], ["each", t("lay_overlay_each")]] },
    ]);
    kit.canRun = () => intake.ready && !!fields.inputs.overlay.files?.length;
    kit.task = async (progress, signal) => {
      const v = fields.values();
      const src = await source();
      const overlayBytes = new Uint8Array(await v.overlay.arrayBuffer());
      const result = await overlayPdf(src.bytes, overlayBytes, v, progress, signal);
      const fileName = outputName(src.name, t("lay_suffix_overlay"), "pdf");
      return { blob: pdfBlob(result.bytes), fileName, message: t("lay_overlay_done", result.applied, fileName) };
    };
    return kit;
  },
};

export function runLayoutTool(id) {
  if (!Object.hasOwn(tools, id)) { throw new Error(t("pdftools_063")); }
  tools[id]().open();
}
