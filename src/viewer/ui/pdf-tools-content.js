/**
 * 内容を加工する PDF ツールの画面。
 * 圧縮・透かし・ページ番号・文書のプロパティ・しおり・白黒・白紙ページの削除・平坦化・注釈の削除・公開前の情報除去。
 * 処理そのものは pdf-ops/content.js。複数のファイルを選べるツールは、1つずつ処理して ZIP にまとめる。
 */
import { baseName, formatBytes } from "../../common/files.js";
import { t, uiLang } from "../../common/i18n.js";
import * as ops from "../pdf-ops/content.js";
import { bundle, button, el, fieldSet, fileIntake, friendlyError, integer, number, outputName, pdfBlob, toolDialog } from "./tool-kit.js";

const keyOf = id => id.replace(/-/g, "_");

export const CONTENT_TOOLS = [
  ["compress", "kitcat_optimize"], ["watermark", "kitcat_edit"], ["stamp", "kitcat_edit"], ["metadata", "kitcat_security"],
  ["bookmarks", "kitcat_edit"], ["grayscale", "kitcat_optimize"], ["remove-blank", "kitcat_optimize"], ["flatten", "kitcat_edit"],
  ["remove-annots", "kitcat_edit"], ["sanitize", "kitcat_security"],
].map(([id, category]) => ({
  id, title: t(`cnt_${keyOf(id)}_title`), description: t(`cnt_${keyOf(id)}_desc`), category: t(category),
}));

const pagesField = { key: "pages", label: t("cnt_pages"), placeholder: t("cnt_pages_all") };
const choices = (prefix, values) => values.map(v => [v, t(`${prefix}${keyOf(v)}`)]);
const POSITIONS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];
const INPUT_STYLE = "box-sizing:border-box;padding:4px 7px;font:inherit;color:var(--sh-panel-fg);background:var(--sh-panel-bg);"
  + "border:1px solid var(--sh-btn-border);border-radius:6px";

/** 0 始まりのページ番号を「1-3, 6」の形にする。 */
function pageRanges(indexes) {
  const parts = [];
  for (let i = 0; i < indexes.length; i++) {
    let j = i;
    while (j + 1 < indexes.length && indexes[j + 1] === indexes[j] + 1) { j++; }
    parts.push(i === j ? `${indexes[i] + 1}` : `${indexes[i] + 1}-${indexes[j] + 1}`);
    i = j;
  }
  return parts.join(", ");
}

/** 0 でない件数だけを「ラベル n」の形で並べる。 */
const countList = (counts, prefix) => new Intl.ListFormat(uiLang(), { type: "conjunction" })
  .format(Object.entries(counts).filter(([, n]) => n > 0).map(([key, n]) => t(`${prefix}${key}`, n)));

/**
 * ファイルごとに処理するツール。process は {bytes?, note?} を返す(bytes が無ければそのファイルの出力なし)。
 * @param {{fields:Array, prepare?:Function, process:Function, multiple?:boolean, ready?:Function, onChange?:Function}} o
 */
function batchTool(kit, k, { fields, prepare = v => v, process, multiple = true, ready = () => true, onChange }) {
  const intake = fileIntake(kit, { multiple, onChange: entries => onChange?.(entries, form) });
  const form = fieldSet(kit, fields);
  kit.canRun = () => intake.ready && ready(form.values());
  kit.task = async (progress, signal) => {
    const options = await prepare(form.values());
    const suffix = t(`cnt_${k}_suffix`);
    const many = intake.entries.length > 1;
    const outputs = [];
    const notes = [];
    for (const entry of intake.entries) {
      signal.throwIfAborted();
      const tag = many ? `${entry.name}: ` : "";
      let result;
      try {
        result = await process(await entry.read(), entry, options, message => progress(tag + message), signal);
      } catch (error) {
        if (signal.aborted) { throw error; }
        throw new Error(tag + friendlyError(error));
      }
      if (result.note) { notes.push(tag + result.note); }
      if (result.bytes) { outputs.push({ blob: pdfBlob(result.bytes), fileName: outputName(entry.name, suffix, "pdf") }); }
    }
    const message = notes.join(" / ") || undefined;
    if (!outputs.length) { return { message: message || t("cnt_nothing") }; }
    return { ...await bundle(outputs, outputName(intake.entries[0].name, suffix, "zip")), message };
  };
  return { intake, form };
}

// ---------------------------------------------------------------------------
// 各ツール
// ---------------------------------------------------------------------------

function compress(kit, k) {
  batchTool(kit, k, {
    fields: [
      { key: "level", label: t("cnt_cmp_level"), type: "select", value: "images150", hint: t("cnt_cmp_level_hint"),
        choices: choices("cnt_cmp_", ["lossless", "images150", "images100", "raster"]) },
      { key: "dpi", label: t("cnt_resolution"), type: "select", value: "100", choices: [["150", "150 dpi"], ["100", "100 dpi"]],
        hint: t("cnt_cmp_raster_hint"), when: v => v.level === "raster" },
    ],
    async process(bytes, entry, o, progress, signal) {
      const out = o.level === "raster"
        ? await ops.rasterizePdf(bytes, { dpi: Number(o.dpi), quality: o.dpi === "150" ? 0.8 : 0.7 }, progress, signal)
        : (await ops.compressPdf(bytes, { level: o.level, progress, signal })).bytes;
      if (out.length >= bytes.length) { return { bytes, note: t("cnt_cmp_not_smaller", formatBytes(bytes.length)) }; }
      const ratio = Math.round(100 * (1 - out.length / bytes.length));
      return { bytes: out, note: t("cnt_cmp_result", formatBytes(bytes.length), formatBytes(out.length), ratio) };
    },
  });
}

/** 画像ファイルを PNG/JPEG のまま読む(形式は中身で見分ける)。 */
async function imageMark(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x89 && bytes[1] === 0x50) { return { bytes, type: "png" }; }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) { return { bytes, type: "jpg" }; }
  throw new Error(t("cnt_wm_err_image"));
}

function watermark(kit, k) {
  batchTool(kit, k, {
    fields: [
      { key: "kind", label: t("cnt_wm_kind"), type: "select", value: "text", choices: choices("cnt_wm_kind_", ["text", "image"]) },
      { key: "text", label: t("cnt_wm_text"), value: t("cnt_wm_default"), maxLength: 200, when: v => v.kind === "text" },
      { key: "image", label: t("cnt_wm_image"), type: "file", accept: ".png,.jpg,.jpeg,image/png,image/jpeg", when: v => v.kind === "image" },
      { key: "position", label: t("cnt_position"), type: "select", value: "diagonal",
        choices: choices("cnt_pos_", ["center", "diagonal", "tiled", "top-left", "top-right", "bottom-left", "bottom-right"]) },
      { key: "size", label: t("cnt_wm_size"), type: "number", value: 50, min: 5, max: 100 },
      { key: "color", label: t("cnt_color"), type: "color", value: "#808080", when: v => v.kind === "text" },
      { key: "opacity", label: t("cnt_wm_opacity"), type: "number", value: 30, min: 1, max: 100 },
      pagesField,
    ],
    ready: v => (v.kind === "text" ? !!v.text.trim() : !!v.image),
    async prepare(v) {
      const mark = v.kind === "image" ? await imageMark(v.image) : await ops.textImage(v.text.trim(), { color: v.color, px: 200, bold: true });
      return {
        mark, position: v.position, pages: v.pages,
        size: integer(v.size, 5, 100, t("cnt_wm_size")), opacity: integer(v.opacity, 1, 100, t("cnt_wm_opacity")),
        tileAngle: v.kind === "text" ? 45 : 0,
      };
    },
    process: async (bytes, entry, o, progress, signal) => ({ bytes: await ops.watermarkPdf(bytes, o, progress, signal) }),
  });
}

const STAMP_PRESETS = { n: "{n}", n_total: "{n} / {total}", dash: "- {n} -" };

function stamp(kit, k) {
  batchTool(kit, k, {
    fields: [
      { key: "preset", label: t("cnt_st_preset"), type: "select", value: "n",
        choices: [["n", "1"], ["n_total", "1 / 10"], ["dash", "- 1 -"], ["page", t("cnt_st_preset_page")], ["custom", t("cnt_st_custom")]] },
      { key: "template", label: t("cnt_st_template"), value: "{n}", hint: t("cnt_st_tokens"), wide: true, when: v => v.preset === "custom" },
      { key: "position", label: t("cnt_position"), type: "select", value: "bottom-center", choices: choices("cnt_pos_", POSITIONS) },
      { key: "start", label: t("cnt_st_start"), type: "number", value: 1, min: 0, max: 99999999 },
      { key: "skip", label: t("cnt_st_skip"), type: "number", value: 0, min: 0, max: 9999 },
      { key: "countSkipped", label: t("cnt_st_count_skipped"), type: "checkbox", value: true, when: v => Number(v.skip) > 0 },
      { key: "size", label: t("cnt_st_size"), type: "number", value: 10, min: 4, max: 72, step: "any" },
      { key: "margin", label: t("cnt_st_margin"), type: "number", value: 10, min: 0, max: 100, step: "any" },
      { key: "color", label: t("cnt_color"), type: "color", value: "#000000" },
      pagesField,
    ],
    ready: v => v.preset !== "custom" || !!v.template.trim(),
    prepare: v => ({
      template: v.preset === "custom" ? v.template : v.preset === "page" ? t("cnt_st_preset_page_template") : STAMP_PRESETS[v.preset],
      position: v.position, color: v.color, pages: v.pages, countSkipped: v.countSkipped,
      start: integer(v.start, 0, 99999999, t("cnt_st_start")), skip: integer(v.skip, 0, 9999, t("cnt_st_skip")),
      size: number(v.size, 4, 72, t("cnt_st_size")), margin: number(v.margin, 0, 100, t("cnt_st_margin")),
      date: new Date().toLocaleDateString(),
    }),
    process: async (bytes, entry, o, progress, signal) =>
      ({ bytes: await ops.stampPdf(bytes, { ...o, file: baseName(entry.name) }, progress, signal) }),
  });
}

function metadata(kit, k) {
  let filled = null;
  const keys = ops.INFO_KEYS;
  batchTool(kit, k, {
    multiple: false,
    fields: [
      ...keys.map(key => ({ key, label: t(`cnt_md_${key.toLowerCase()}`), wide: key === "Title" || key === "Keywords", when: v => !v.clear })),
      { key: "removeXmp", label: t("cnt_md_remove_xmp"), type: "checkbox", hint: t("cnt_md_remove_xmp_hint"), wide: true, when: v => !v.clear },
      { key: "clear", label: t("cnt_md_clear"), type: "checkbox", wide: true },
    ],
    // 選んだファイルの今の値を入れておく
    async onChange([entry], form) {
      if (!entry?.ready || entry.error || entry === filled) { return; }
      filled = entry;
      try {
        const info = await ops.readInfo(await entry.read());
        if (filled !== entry) { return; }
        for (const key of keys) { form.inputs[key].value = info[key]; }
        form.inputs.removeXmp.checked = false;
        form.rows.removeXmp.querySelector("input").dataset.off = String(!info.xmp);
        kit.invalidate();
      } catch (error) { kit.status(friendlyError(error)); }
    },
    process: async (bytes, entry, v) => ({
      bytes: await ops.writeInfo(bytes, { values: Object.fromEntries(keys.map(key => [key, v[key]])), clear: v.clear, removeXmp: v.removeXmp }),
    }),
  });
}

function grayscale(kit, k) {
  batchTool(kit, k, {
    fields: [{ key: "dpi", label: t("cnt_resolution"), type: "select", value: "200",
      choices: [["150", "150 dpi"], ["200", "200 dpi"], ["300", "300 dpi"]] }],
    process: async (bytes, entry, v, progress, signal) =>
      ({ bytes: await ops.rasterizePdf(bytes, { dpi: Number(v.dpi), gray: true, quality: 0.85 }, progress, signal) }),
  });
}

function removeBlank(kit, k) {
  batchTool(kit, k, {
    fields: [{ key: "sensitivity", label: t("cnt_blank_sensitivity"), type: "select", value: "normal", hint: t("cnt_blank_hint"),
      choices: choices("cnt_blank_", ["strict", "normal", "loose"]) }],
    async process(bytes, entry, v, progress, signal) {
      const { blank, count } = await ops.findBlankPages(bytes, v.sensitivity, progress, signal);
      if (!blank.length) { return { note: t("cnt_blank_none") }; }
      if (blank.length >= count) { return { note: t("cnt_blank_all") }; }
      return { bytes: await ops.removePages(bytes, blank), note: t("cnt_blank_removed", pageRanges(blank), blank.length) };
    },
  });
}

function flatten(kit, k) {
  batchTool(kit, k, {
    fields: [
      { key: "forms", label: t("cnt_flat_forms"), type: "checkbox", value: true, wide: true },
      { key: "annots", label: t("cnt_flat_annots"), type: "checkbox", value: true, hint: t("cnt_flat_annots_hint"), wide: true },
    ],
    ready: v => v.forms || v.annots,
    async process(bytes, entry, v, progress, signal) {
      const { bytes: out, counts } = await ops.flattenPdf(bytes, v, progress, signal);
      if (!counts.forms && !counts.annots) { return { note: t("cnt_flat_none") }; }
      return { bytes: out, note: t("cnt_flat_done", counts.forms, counts.annots) };
    },
  });
}

function removeAnnots(kit, k) {
  const kinds = ["comments", "links", "forms", "files"];
  batchTool(kit, k, {
    fields: kinds.map(key => ({ key, label: t(`cnt_ra_${key}`), type: "checkbox", value: key === "comments", wide: true })),
    ready: v => kinds.some(key => v[key]),
    async process(bytes, entry, v) {
      const { bytes: out, counts } = await ops.removeAnnotations(bytes, v);
      const list = countList(counts, "cnt_ra_count_");
      return list ? { bytes: out, note: t("cnt_removed", list) } : { note: t("cnt_ra_none") };
    },
  });
}

function sanitize(kit, k) {
  batchTool(kit, k, {
    fields: [
      { key: "links", label: t("cnt_san_links"), type: "checkbox", wide: true },
      { key: "comments", label: t("cnt_san_comments"), type: "checkbox", wide: true },
    ],
    async process(bytes, entry, v) {
      const { bytes: out, counts } = await ops.sanitizePdf(bytes, v);
      const list = countList(counts, "cnt_san_count_");
      return { bytes: out, note: list ? t("cnt_removed", list) : t("cnt_san_none") };
    },
  });
}

// ---------------------------------------------------------------------------
// しおりの編集
// ---------------------------------------------------------------------------

function bookmarks(kit, k) {
  let rows = [];
  let pages = 0;
  let loaded = null;
  let loading = false;
  const note = el("p", { class: "sh-kit-help" });
  const list = el("ol", { class: "sh-kit-files", style: "max-height:none" });
  const add = (row, focus = true) => {
    rows.push(row);
    draw();
    kit.invalidate();
    if (focus) { list.lastElementChild?.querySelector("input")?.focus(); }
  };
  const actions = el("div", { class: "sh-kit-actions" },
    button(t("cnt_bm_add"), () => add({ title: "", page: Math.min(1, pages) || null, level: rows.at(-1)?.level || 1 })),
    button(t("cnt_bm_add_pages"), () => {
      for (let n = 1; n <= pages; n++) { rows.push({ title: t("cnt_bm_page_title", n), page: n, level: 1 }); }
      draw(); kit.invalidate();
    }),
    button(t("cnt_bm_clear"), () => { rows = []; draw(); kit.invalidate(); }));
  const intake = fileIntake(kit, { onChange: ([entry]) => load(entry) });
  kit.body.append(note, actions, list);

  async function load(entry) {
    if (entry === loaded) { return; }
    if (!entry?.ready || entry.error) {
      if (!entry) { loaded = null; loading = false; rows = []; draw(); }
      return;
    }
    loaded = entry;
    loading = true;
    note.textContent = t("cnt_bm_loading");
    draw();
    let outline = null;
    try { outline = await ops.readOutline(await entry.read()); } catch (error) { note.textContent = friendlyError(error); }
    if (loaded !== entry) { return; }
    loading = false;
    if (outline) {
      ({ rows, pages } = outline);
      note.textContent = rows.length ? t("cnt_bm_found", rows.length) : t("cnt_bm_none");
    } else { loaded = null; rows = []; }
    draw();
    kit.invalidate();
  }

  function draw() {
    list.replaceChildren();
    actions.hidden = !loaded || loading;
    rows.forEach((row, index) => {
      const label = t("cnt_bm_row", index + 1);
      const title = el("input", { type: "text", value: row.title, style: `${INPUT_STYLE};flex:1;min-width:8em`, "aria-label": `${label} ${t("cnt_bm_title")}`,
        placeholder: t("cnt_bm_title"), oninput: () => { row.title = title.value; kit.invalidate(); } });
      const page = el("input", { type: "number", min: 1, max: pages, value: row.page ?? "", style: `${INPUT_STYLE};width:5.5em`,
        "aria-label": `${label} ${t("cnt_bm_page")}`, title: t("cnt_bm_page"),
        oninput: () => { row.page = page.value === "" ? null : Number(page.value); kit.invalidate(); } });
      const level = el("select", { style: INPUT_STYLE, "aria-label": `${label} ${t("cnt_bm_level")}`, title: t("cnt_bm_level"),
        onchange: () => { row.level = Number(level.value); draw(); kit.invalidate(); } });
      for (let n = 1; n <= 3; n++) { level.add(new Option(t("cnt_bm_level_n", n), n)); }
      level.value = row.level;
      const item = el("li", { style: `padding-inline-start:${(row.level - 1) * 1.4}em` }, title, page, level);
      const move = dir => {
        [rows[index], rows[index + dir]] = [rows[index + dir], rows[index]];
        draw(); kit.invalidate();
        list.children[index + dir]?.querySelector("button")?.focus();
      };
      for (const [dir, text, word] of [[-1, "↑", "cnt_bm_up"], [1, "↓", "cnt_bm_down"]]) {
        const b = button(text, () => move(dir), { label: `${label} ${t(word)}` });
        if (index + dir < 0 || index + dir >= rows.length) { b.dataset.off = "true"; b.disabled = true; }
        item.append(b);
      }
      item.append(button("×", () => { rows.splice(index, 1); draw(); kit.invalidate(); }, { label: `${label} ${t("cnt_bm_delete")}` }));
      list.append(item);
    });
    list.hidden = !rows.length;
  }

  kit.canRun = () => intake.ready && !!loaded && !loading;
  kit.task = async () => {
    const entry = intake.entries[0];
    const valid = rows.filter(row => String(row.title).trim());
    for (const row of valid) {
      if (row.page !== null && !(Number.isInteger(row.page) && row.page >= 1 && row.page <= pages)) {
        throw new Error(t("cnt_bm_err_page", row.title.trim(), pages));
      }
    }
    const bytes = await ops.writeOutline(await entry.read(), valid);
    return {
      blob: pdfBlob(bytes), fileName: outputName(entry.name, t(`cnt_${k}_suffix`), "pdf"),
      message: valid.length ? t("cnt_bm_done", valid.length) : t("cnt_bm_done_none"),
    };
  };
  draw();
}

const SETUP = {
  compress, watermark, stamp, metadata, bookmarks, grayscale, "remove-blank": removeBlank, flatten, "remove-annots": removeAnnots, sanitize,
};

export function runContentTool(id) {
  const setup = SETUP[id];
  if (!setup) { throw new Error(t("cnt_err_unknown")); }
  const k = keyOf(id);
  const kit = toolDialog({ title: t(`cnt_${k}_title`), help: t(`cnt_${k}_help`), wide: id === "bookmarks" });
  setup(kit, k);
  kit.open();
}
