/**
 * ページ整理: サムネイルを見ながら、並べ替え・回転・削除・複製・空白ページの挿入・抜き出し・結合を1つの画面で行う。
 *
 * - サムネイルは見えている付近だけ PDF.js で描く(IntersectionObserver)。描いた画像は上限を超えたら古いものから捨てる
 * - 並びは「キー付きの要素」の配列。要素は書き換えずに作り直し、元に戻す/やり直すは配列の控えで行う
 * - 出力は pdf-ops/organize.js(pdf-lib)で作る
 */
import { formatBytes } from "../../common/files.js";
import { loadPdfFromBytes } from "../page-export.js";
import { disposeCanvas } from "../pdf-review.js";
import { pdfLib, saveOptions } from "../pdf-ops/common.js";
import { buildOrganizedPdfs, normalizeAngle } from "../pdf-ops/organize.js";
import { bundle, button, el, fileIntake, friendlyError, outputName, pdfBlob, toolDialog, yieldToUi } from "./tool-kit.js";
import { t } from "../../common/i18n.js";

export const ORGANIZE_TOOLS = [
  { id: "organize", title: t("org_title"), description: t("org_description"), category: t("kitcat_pages") },
];

/** 以前の個別ツール(抜き出し・並べ替え・削除・回転・空白ページ)もこの画面で扱う。 */
const LEGACY_IDS = new Set(["extract", "reorder", "delete", "rotate", "insert-blank"]);

export function runOrganizeTool(id) {
  if (id !== "organize" && !LEGACY_IDS.has(id)) { throw new Error(t("pdftools_063")); }
  openOrganizer();
}

// サムネイルの枠の大きさ(CSS の .sh-org-thumb と合わせる)
const BOX_W = 132;
const BOX_H = 150;
const MAX_CANVASES = 180;   // 同時に持つサムネイル画像の上限
const MAX_RENDERS = 2;      // 同時に描く数
const HISTORY_LIMIT = 200;
const DEFAULT_SIZE = { w: 595.28, h: 841.89, rotate: 0 };
const COLORS = ["#1a73e8", "#e37400", "#188038", "#a142f4", "#d93025", "#12a4af", "#b06000", "#c2185b"];
const letterOf = index => index < 26 ? String.fromCharCode(65 + index) : `${String.fromCharCode(65 + Math.floor(index / 26) - 1)}${String.fromCharCode(65 + index % 26)}`;

export function openOrganizer({ useCurrent = false } = {}) {
  const kit = toolDialog({ title: t("org_title"), help: t("org_help"), wide: true, runLabel: t("org_run") });
  kit.dialog.classList.add("sh-org-dialog");
  kit.body.classList.add("sh-org-body");

  /** @type {{name:string, bytes:Uint8Array, doc:any, color:string, letter:string, sizes:Map<number,object>}[]} */
  const sources = [];
  let items = [];               // 今の並び
  let undoStack = [];
  let redoStack = [];
  const selected = new Set();   // 選ばれている要素のキー
  let anchorKey = null;         // Shift で範囲を選ぶときの起点
  let focusKey = null;          // キーボードの位置(roving tabindex)
  let keySeq = 0;
  let orderBase = 0;            // 「元の順」の通し番号
  let loading = 0;
  let loadChain = Promise.resolve();
  let closed = false;
  let mode = "all";             // 実行する出力の種類(all / extract / split)
  let resultMode = "all";
  const nextKey = () => `k${++keySeq}`;

  // ---------------------------------------------------------------- 画面の部品
  const intake = fileIntake(kit, { multiple: true, current: true, pageCount: false, onChange: consumeEntries });
  const tb = (text, action, { title, shortcut, cls = "" } = {}) => {
    const b = button(text, action, { cls: `sh-org-tb ${cls}`.trim() });
    const tip = title || text;
    b.title = shortcut ? `${tip} (${shortcut})` : tip;
    if (title && title !== text) { b.setAttribute("aria-label", title); }
    return b;
  };
  const group = (label, ...nodes) => el("div", { class: "sh-org-group", role: "group", "aria-label": label }, ...nodes);
  const controls = {
    all: tb(t("org_sel_all"), () => selectWhere(() => true), { title: t("org_sel_all_long"), shortcut: "Ctrl+A" }),
    none: tb(t("org_sel_none"), () => selectWhere(() => false), { title: t("org_sel_none_long"), shortcut: "Esc" }),
    odd: tb(t("org_sel_odd"), () => selectWhere((_, i) => i % 2 === 0), { title: t("org_sel_odd_long") }),
    even: tb(t("org_sel_even"), () => selectWhere((_, i) => i % 2 === 1), { title: t("org_sel_even_long") }),
    invert: tb(t("org_sel_invert"), () => selectWhere(item => !selected.has(item.key)), { title: t("org_sel_invert_long") }),
    left: tb("⟲", () => rotate(270), { title: t("org_rotate_left"), shortcut: "Shift+R" }),
    right: tb("⟳", () => rotate(90), { title: t("org_rotate_right"), shortcut: "R" }),
    half: tb("180°", () => rotate(180), { title: t("org_rotate_180") }),
    remove: tb(t("org_delete"), () => removeSelected(), { shortcut: "Delete", cls: "sh-org-danger" }),
    duplicate: tb(t("org_duplicate"), () => duplicate(), { title: t("org_duplicate_long"), shortcut: "Ctrl+D" }),
    blank: tb(t("org_blank_insert"), () => insertBlank(), { title: t("org_blank_insert_long") }),
    start: tb(t("org_to_start"), () => moveToEdge(true), { title: t("org_to_start_long"), shortcut: "Alt+Home" }),
    end: tb(t("org_to_end"), () => moveToEdge(false), { title: t("org_to_end_long"), shortcut: "Alt+End" }),
    reverse: tb(t("org_reverse"), () => reverse(), { title: t("org_reverse_long") }),
    sort: tb(t("org_sort"), () => sortOriginal(), { title: t("org_sort_long") }),
    undo: tb("↶", () => undo(), { title: t("org_undo"), shortcut: "Ctrl+Z" }),
    redo: tb("↷", () => redo(), { title: t("org_redo"), shortcut: "Ctrl+Y" }),
    add: tb(t("pdftools_065"), () => intake.picker.click(), { title: t("org_add_long") }),
  };
  const counter = el("span", { class: "sh-org-count", "aria-live": "polite" });
  const toolbar = el("div", { class: "sh-org-toolbar", "data-keep-enabled": "", role: "toolbar", "aria-label": t("org_toolbar") },
    group(t("org_group_select"), el("span", { class: "sh-org-glabel", text: t("org_group_select") }),
      controls.all, controls.none, controls.odd, controls.even, controls.invert),
    group(t("org_group_rotate"), controls.left, controls.right, controls.half),
    group(t("org_group_edit"), controls.remove, controls.duplicate, controls.blank),
    group(t("org_group_order"), controls.start, controls.end, controls.reverse, controls.sort),
    group(t("org_group_history"), controls.undo, controls.redo),
    group(t("org_group_file"), controls.add),
    counter);
  const legend = el("div", { class: "sh-org-legend" });
  const grid = el("div", { class: "sh-org-grid", role: "listbox", "aria-multiselectable": "true", "aria-label": t("org_grid_label") });
  const empty = el("p", { class: "sh-org-empty", text: t("org_empty") });
  const marker = el("div", { class: "sh-org-marker", "aria-hidden": "true" });
  const scroller = el("div", { class: "sh-org-scroller" }, grid, empty, marker);
  const workspace = el("div", { class: "sh-org-workspace", hidden: true }, toolbar, legend, scroller);
  kit.body.append(workspace);

  const extract = button(t("org_extract"), () => runMode("extract"));
  const split = button(t("org_split"), () => runMode("split"));
  extract.title = t("org_extract_long");
  split.title = t("org_split_long");
  kit.extra.append(extract, split);

  kit.canRun = () => items.length > 0 && !loading;
  kit.onRefresh = updateControls;

  // ---------------------------------------------------------------- ファイルの読み込み
  function consumeEntries(entries) {
    // 入力欄の一覧には残さず、読み込んだ順に並びの末尾へ足す
    const fresh = entries.splice(0, entries.length);
    intake.list.hidden = true;
    for (const entry of fresh) {
      loading++;
      updateControls();
      loadChain = loadChain.then(() => loadEntry(entry)).finally(() => { loading--; if (!closed) { kit.refresh(); } });
    }
  }

  async function loadEntry(entry) {
    if (closed) { return; }
    kit.status(t("org_loading", entry.name));
    let doc = null;
    try {
      const bytes = await entry.read();
      doc = await loadPdfFromBytes(bytes);
      if (closed) { await doc.loadingTask.destroy(); return; }
      const index = sources.length;
      sources.push({ name: entry.name, bytes, doc, color: COLORS[index % COLORS.length], letter: letterOf(index), sizes: new Map() });
      const base = orderBase;
      orderBase += doc.numPages;
      const added = Array.from({ length: doc.numPages }, (_, page) => ({ key: nextKey(), src: index, page, rot: 0, order: base + page }));
      // 最初の読み込みは元に戻す対象にしない
      const firstLoad = workspace.hidden;
      const lostFocus = !kit.dialog.contains(document.activeElement) || intake.zone.contains(document.activeElement);
      drawLegend();
      commit([...items, ...added], { record: items.length > 0 || undoStack.length > 0 });
      intake.zone.style.display = "none";
      workspace.hidden = false;
      kit.status(t("org_loaded", entry.name, doc.numPages));
      // 入力欄を隠すので、キーボードの位置を一覧へ移す
      if ((firstLoad || lostFocus) && focusKey) { focusTile(focusKey, false); }
    } catch (error) {
      if (doc && !sources.some(s => s.doc === doc)) { doc.loadingTask.destroy(); }
      if (!closed) { kit.status(t("org_load_failed", entry.name, friendlyError(error))); console.warn(error); }
    }
  }

  function drawLegend() {
    legend.replaceChildren();
    legend.hidden = sources.length < 2;
    for (const source of sources) {
      legend.append(el("span", { class: "sh-org-legend-item", title: source.name },
        el("b", { class: "sh-org-tag", style: `--org-c:${source.color}`, text: source.letter }),
        el("span", { text: t("org_legend_item", source.name, source.doc.numPages) })));
    }
    grid.classList.toggle("sh-org-multi", sources.length > 1);
  }

  /** ページの大きさ(回転前の見た目の幅・高さと、元の回転)。まだ分からなければ既定値。 */
  function knownSize(item) {
    if (item.blank) { return { w: item.blank.w, h: item.blank.h, rotate: 0 }; }
    return sources[item.src].sizes.get(item.page) || null;
  }
  async function sizeOf(item) {
    const known = knownSize(item);
    if (known) { return known; }
    const source = sources[item.src];
    const page = await source.doc.getPage(item.page + 1);
    return rememberSize(source, item.page, page);
  }
  function rememberSize(source, index, page) {
    const [x0, y0, x1, y1] = page.view;
    const rotate = normalizeAngle(page.rotate);
    const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
    // 元の回転を反映した見た目の大きさ
    const size = rotate % 180 ? { w: h, h: w, rotate } : { w, h, rotate };
    source.sizes.set(index, size);
    return size;
  }

  // ---------------------------------------------------------------- タイル
  /** @type {Map<string, {key, el, thumb, sheet, num, meta, canvas, task, src, page, blank, rendering, failed, rot}>} */
  const tiles = new Map();
  const visible = new Set();
  const rendered = new Map();
  const queue = [];
  let active = 0;
  const positionOf = new Map();
  const io = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const rec = tiles.get(entry.target.dataset.key);
      if (!rec) { continue; }
      if (entry.isIntersecting) {
        visible.add(rec);
        if (!rec.canvas && !rec.blank && !rec.rendering && !rec.failed) { queue.push(rec); }
      } else { visible.delete(rec); }
    }
    pump();
  }, { root: scroller, rootMargin: "400px 0px" });

  function createTile(item) {
    const sheet = el("div", { class: "sh-org-sheet" });
    const thumb = el("div", { class: "sh-org-thumb" }, sheet);
    const num = el("span", { class: "sh-org-num" });
    const meta = el("span", { class: "sh-org-meta" });
    const node = el("div", { class: "sh-org-tile", role: "option", tabindex: "-1", dataset: { key: item.key } },
      thumb, el("div", { class: "sh-org-cap" }, num, meta));
    const rec = { key: item.key, el: node, thumb, sheet, num, meta, canvas: null, task: null,
      src: item.src, page: item.page, blank: !!item.blank, rendering: false, failed: false, rot: null, geo: "" };
    if (item.blank) { node.classList.add("sh-org-is-blank"); }
    tiles.set(item.key, rec);
    io.observe(node);
    return rec;
  }

  function destroyTile(rec) {
    io.unobserve(rec.el);
    visible.delete(rec);
    rendered.delete(rec.key);
    rec.dead = true;
    rec.task?.cancel();
    disposeCanvas(rec.canvas);
    rec.canvas = null;
    rec.el.remove();
    tiles.delete(rec.key);
  }

  /** タイルの用紙の形と回転(回転は CSS で表す)。 */
  function placeSheet(rec, item) {
    const size = knownSize(item) || DEFAULT_SIZE;
    const rot = normalizeAngle(item.rot);
    const turned = rot % 180 !== 0;
    const dw = turned ? size.h : size.w, dh = turned ? size.w : size.h;
    const scale = Math.min(BOX_W / dw, BOX_H / dh);
    const geo = `${size.w}x${size.h}@${rot}`;
    if (rec.geo === geo) { return; }
    rec.geo = geo;
    rec.sheet.style.width = `${Math.round(size.w * scale)}px`;
    rec.sheet.style.height = `${Math.round(size.h * scale)}px`;
    rec.sheet.style.transform = `translate(-50%, -50%) rotate(${rot}deg)`;
  }

  function describe(item, index) {
    if (item.blank) { return t("org_tile_blank", index + 1); }
    const source = sources[item.src];
    return t("org_tile_label", index + 1, source.name, item.page + 1);
  }

  function updateTile(rec, item, index) {
    const multi = sources.length > 1;
    if (rec.num.textContent !== String(index + 1)) { rec.num.textContent = String(index + 1); }
    let meta = "";
    if (item.blank) { meta = t("org_blank"); }
    else if (multi) { meta = `${sources[item.src].letter}·${item.page + 1}`; }
    else if (item.page !== index) { meta = t("org_orig_page", item.page + 1); }
    if (rec.meta.textContent !== meta) { rec.meta.textContent = meta; }
    if (multi && !item.blank) { rec.el.style.setProperty("--org-c", sources[item.src].color); }
    const label = describe(item, index) + (normalizeAngle(item.rot) ? t("org_tile_rotated", normalizeAngle(item.rot)) : "");
    if (rec.el.getAttribute("aria-label") !== label) { rec.el.setAttribute("aria-label", label); rec.el.title = label; }
    placeSheet(rec, item);
  }

  function pump() {
    while (!closed && active < MAX_RENDERS && queue.length) {
      const rec = queue.shift();
      if (rec.dead || rec.canvas || rec.rendering || rec.failed || !visible.has(rec)) { continue; }
      renderTile(rec);
    }
  }

  async function renderTile(rec) {
    active++;
    rec.rendering = true;
    let canvas = null;
    try {
      const source = sources[rec.src];
      const page = await source.doc.getPage(rec.page + 1);
      if (!source.sizes.has(rec.page)) {
        rememberSize(source, rec.page, page);
        const item = items[positionOf.get(rec.key)];
        if (item) { placeSheet(rec, item); }
      }
      if (closed || rec.dead || !visible.has(rec)) { return; }
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = parseFloat(rec.sheet.style.width) || BOX_W;
      const viewport = page.getViewport({ scale: Math.min(4, width * dpr / base.width) });
      canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      rec.task = page.render({ canvas, viewport, background: "#fff" });
      await rec.task.promise;
      page.cleanup();
      if (closed || rec.dead) { return; }
      rec.sheet.append(canvas);
      rec.canvas = canvas;
      canvas = null;
      rendered.set(rec.key, rec);
      evict();
    } catch (error) {
      if (error?.name !== "RenderingCancelledException" && !closed) {
        rec.failed = true;
        rec.el.classList.add("sh-org-failed");
        console.warn(error);
      }
    } finally {
      disposeCanvas(canvas);
      rec.task = null;
      rec.rendering = false;
      active--;
      pump();
    }
  }

  /** 画像が多くなったら、見えていないものから古い順に捨てる(見えたら描き直す)。 */
  function evict() {
    if (rendered.size <= MAX_CANVASES) { return; }
    for (const rec of rendered.values()) {
      if (rendered.size <= MAX_CANVASES) { break; }
      if (visible.has(rec)) { continue; }
      disposeCanvas(rec.canvas);
      rec.canvas?.remove();
      rec.canvas = null;
      rendered.delete(rec.key);
    }
  }

  /** 並びを画面に反映する。タイルは使い回し、順番が変わったときだけ DOM を並べ直す。 */
  function draw() {
    positionOf.clear();
    const nodes = items.map((item, index) => {
      positionOf.set(item.key, index);
      const rec = tiles.get(item.key) || createTile(item);
      updateTile(rec, item, index);
      return rec.el;
    });
    for (const rec of [...tiles.values()]) { if (!positionOf.has(rec.key)) { destroyTile(rec); } }
    let same = grid.children.length === nodes.length;
    for (let i = 0; same && i < nodes.length; i++) { same = grid.children[i] === nodes[i]; }
    if (!same) { grid.replaceChildren(...nodes); }
    empty.hidden = items.length > 0 || !sources.length;
    paint();
  }

  /** 選択・フォーカスの見た目と件数を更新する。 */
  function paint() {
    for (const key of [...selected]) { if (!positionOf.has(key)) { selected.delete(key); } }
    if (focusKey && !positionOf.has(focusKey)) { focusKey = items[0]?.key ?? null; }
    if (!focusKey && items.length) { focusKey = items[0].key; }
    for (const rec of tiles.values()) {
      const on = String(selected.has(rec.key));
      if (rec.el.getAttribute("aria-selected") !== on) { rec.el.setAttribute("aria-selected", on); }
      const tab = rec.key === focusKey ? "0" : "-1";
      if (rec.el.getAttribute("tabindex") !== tab) { rec.el.setAttribute("tabindex", tab); }
    }
    counter.textContent = selected.size ? t("org_count_selected", items.length, selected.size) : t("org_count", items.length);
    updateControls();
  }

  function updateControls() {
    const off = kit.busy || closed;
    const none = !selected.size;
    const set = (node, disabled) => { node.disabled = !!(off || disabled); };
    for (const key of ["all", "none", "odd", "even", "invert"]) { set(controls[key], !items.length); }
    set(controls.none, !selected.size);
    for (const key of ["left", "right", "half", "remove", "duplicate", "blank", "start", "end"]) { set(controls[key], none); }
    set(controls.reverse, items.length < 2);
    set(controls.sort, isSorted());
    set(controls.undo, !undoStack.length);
    set(controls.redo, !redoStack.length);
    set(controls.add, loading > 0);
    set(extract, none || loading > 0);
    set(split, !items.length || loading > 0);
  }

  const isSorted = () => items.every((item, i) => i === 0 || compareOrder(items[i - 1], item) <= 0);
  const compareOrder = (a, b) => a.order - b.order;

  // ---------------------------------------------------------------- 並びの変更と履歴
  function commit(next, { record = true, select = null, focus = null } = {}) {
    if (record) {
      undoStack.push(items);
      if (undoStack.length > HISTORY_LIMIT) { undoStack.shift(); }
      redoStack = [];
    }
    items = next;
    if (select) { selected.clear(); select.forEach(key => selected.add(key)); }
    if (focus) { focusKey = focus; }
    draw();
    kit.invalidate();
  }

  function undo() {
    if (!undoStack.length || kit.busy) { return; }
    redoStack.push(items);
    items = undoStack.pop();
    draw();
    kit.invalidate();
  }
  function redo() {
    if (!redoStack.length || kit.busy) { return; }
    undoStack.push(items);
    items = redoStack.pop();
    draw();
    kit.invalidate();
  }

  const selectedItems = () => items.filter(item => selected.has(item.key));

  function selectionChanged() {
    // 抜き出しの結果は選択が変わると古くなる
    if (kit.result && resultMode === "extract") { kit.invalidate(); }
    paint();
  }

  function selectWhere(test) {
    if (kit.busy) { return; }
    selected.clear();
    items.forEach((item, i) => { if (test(item, i)) { selected.add(item.key); } });
    anchorKey = focusKey;
    selectionChanged();
  }

  function rotate(delta) {
    if (kit.busy || !selected.size) { return; }
    commit(items.map(item => selected.has(item.key) ? { ...item, rot: normalizeAngle(item.rot + delta) } : item));
  }

  function removeSelected(keys = selected) {
    if (kit.busy || !keys.size) { return; }
    const first = items.findIndex(item => keys.has(item.key));
    const count = items.filter(item => keys.has(item.key)).length;
    const next = items.filter(item => !keys.has(item.key));
    const focus = next[Math.min(first, next.length - 1)]?.key ?? null;
    selected.clear();
    commit(next, { focus });
    kit.status(t("org_deleted", count));
    focusTile(focus, false);
  }

  function duplicate() {
    if (kit.busy || !selected.size) { return; }
    const copies = [];
    const next = items.flatMap(item => {
      if (!selected.has(item.key)) { return [item]; }
      const copy = { ...item, key: nextKey() };
      copies.push(copy.key);
      return [item, copy];
    });
    commit(next, { select: copies, focus: copies[0] });
  }

  async function insertBlank() {
    if (kit.busy || !selected.size) { return; }
    const targets = selectedItems();
    const blanks = new Map();
    try {
      for (const item of targets) {
        // 直前のページと同じ大きさ・向き(見た目どおり)
        const size = await sizeOf(item);
        const turned = normalizeAngle(item.rot) % 180 !== 0;
        const w = turned ? size.h : size.w, h = turned ? size.w : size.h;
        blanks.set(item.key, { key: nextKey(), blank: { w, h }, rot: 0, order: item.order + 1 / 1024 });
      }
    } catch (error) { kit.status(friendlyError(error)); return; }
    if (closed) { return; }
    const next = items.flatMap(item => blanks.has(item.key) ? [item, blanks.get(item.key)] : [item]);
    const keys = [...blanks.values()].map(b => b.key);
    commit(next, { select: keys, focus: keys[0] });
  }

  /** 選んだページをまとめて、位置 index(選んだページを除いた並びでの位置)へ移す。 */
  function moveSelectedTo(index) {
    const moving = selectedItems();
    const rest = items.filter(item => !selected.has(item.key));
    const at = Math.max(0, Math.min(rest.length, index));
    const next = [...rest.slice(0, at), ...moving, ...rest.slice(at)];
    if (next.every((item, i) => item === items[i])) { return false; }
    commit(next);
    return true;
  }

  function moveToEdge(toStart) {
    if (kit.busy || !selected.size) { return; }
    moveSelectedTo(toStart ? 0 : Infinity);
    focusTile(selectedItems()[toStart ? 0 : selected.size - 1]?.key);
  }

  /** Alt+矢印: 選んだページを1つ(上下は1行)ずらす。 */
  function nudge(offset) {
    if (!selected.size) { return; }
    const first = items.findIndex(item => selected.has(item.key));
    if (moveSelectedTo(first + offset)) { focusTile(focusKey, true); }
  }

  function reverse() {
    if (kit.busy || items.length < 2) { return; }
    if (selected.size >= 2) {
      // 選んだページの位置はそのままで、中身の順を逆にする
      const picked = selectedItems().reverse();
      let i = 0;
      commit(items.map(item => selected.has(item.key) ? picked[i++] : item));
    } else {
      commit([...items].reverse());
    }
  }

  function sortOriginal() {
    if (kit.busy || isSorted()) { return; }
    commit([...items].sort(compareOrder));   // 並べ替えは安定なので、複製は元のページの後ろに並ぶ
  }

  // ---------------------------------------------------------------- フォーカスとキーボード
  function focusTile(key, scroll = true) {
    if (!key || !tiles.has(key)) { return; }
    focusKey = key;
    paint();
    const node = tiles.get(key).el;
    node.focus({ preventScroll: true });
    if (scroll) { node.scrollIntoView({ block: "nearest" }); }
  }

  function columns() {
    const value = getComputedStyle(grid).gridTemplateColumns;
    return Math.max(1, value && value !== "none" ? value.split(" ").filter(Boolean).length : 1);
  }

  function selectRange(fromKey, toKey, add = false) {
    const a = positionOf.get(fromKey ?? toKey) ?? 0;
    const b = positionOf.get(toKey) ?? 0;
    if (!add) { selected.clear(); }
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) { selected.add(items[i].key); }
  }

  function toggle(key) {
    if (selected.has(key)) { selected.delete(key); } else { selected.add(key); }
    anchorKey = key;
  }

  const workspaceKeys = event => {
    if (kit.busy || closed || drag) { return; }
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (mod && !event.altKey) {
      if (key === "a") { selectWhere(() => true); }
      else if (key === "z" && !event.shiftKey) { undo(); }
      else if (key === "y" || (key === "z" && event.shiftKey)) { redo(); }
      else if (key === "d") { duplicate(); }
      else { return; }
      event.preventDefault();
    }
  };
  workspace.addEventListener("keydown", workspaceKeys);

  grid.addEventListener("keydown", event => {
    if (kit.busy || closed) { return; }
    if (event.key === "Escape") {
      if (drag) { cancelDrag(); event.preventDefault(); return; }
      if (selected.size) { selected.clear(); selectionChanged(); event.preventDefault(); }
      return;
    }
    if (drag || event.ctrlKey && !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(event.key)) { return; }
    const index = positionOf.get(focusKey) ?? 0;
    const cols = columns();
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[event.key];
    if (step !== undefined || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (event.altKey) {
        if (step !== undefined) { nudge(step); } else { moveToEdge(event.key === "Home"); }
        return;
      }
      const target = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
        : Math.max(0, Math.min(items.length - 1, index + step));
      const key = items[target]?.key;
      if (!key) { return; }
      if (event.shiftKey) { selectRange(anchorKey ?? focusKey, key); selectionChanged(); }
      else { anchorKey = key; }
      focusTile(key);
      return;
    }
    if (event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      if (!focusKey) { return; }
      if (event.shiftKey) { selectRange(anchorKey, focusKey, event.ctrlKey || event.metaKey); } else { toggle(focusKey); }
      selectionChanged();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removeSelected(selected.size ? selected : new Set(focusKey ? [focusKey] : []));
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === "r") {
      event.preventDefault();
      if (!selected.size && focusKey) { selected.add(focusKey); }
      rotate(event.shiftKey ? 270 : 90);
    }
  });

  // ---------------------------------------------------------------- マウス(選択とドラッグでの並べ替え)
  let press = null;   // 押したときの情報
  let drag = null;    // ドラッグ中の情報
  const ghost = el("div", { class: "sh-org-ghost", "aria-hidden": "true" });

  grid.addEventListener("pointerdown", event => {
    if (kit.busy || closed || event.button !== 0 || drag) { return; }
    const tile = event.target.closest(".sh-org-tile");
    if (!tile) {
      // 何もないところを押したら選択を解除
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey && selected.size) { selected.clear(); selectionChanged(); }
      return;
    }
    const key = tile.dataset.key;
    press = { key, x: event.clientX, y: event.clientY, id: event.pointerId,
      shift: event.shiftKey, mod: event.ctrlKey || event.metaKey };
    focusKey = key;
    tile.focus({ preventScroll: true });
    paint();
  });

  grid.addEventListener("pointermove", event => {
    if (drag && event.pointerId === drag.id) { drag.x = event.clientX; drag.y = event.clientY; moveDrag(); return; }
    if (!press || event.pointerId !== press.id) { return; }
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) { return; }
    startDrag(event);
  });

  grid.addEventListener("pointerup", event => {
    if (drag && event.pointerId === drag.id) { finishDrag(); return; }
    if (!press || event.pointerId !== press.id) { return; }
    const { key, shift, mod } = press;
    press = null;
    if (shift) { selectRange(anchorKey, key, mod); }
    else if (mod) { toggle(key); }
    else { selected.clear(); selected.add(key); anchorKey = key; }
    selectionChanged();
  });

  grid.addEventListener("pointercancel", () => { press = null; if (drag) { cancelDrag(); } });
  grid.addEventListener("lostpointercapture", () => { if (drag) { cancelDrag(); } });

  function startDrag(event) {
    const { key, mod } = press;
    press = null;
    if (!selected.has(key)) {
      if (!mod) { selected.clear(); }
      selected.add(key);
      anchorKey = key;
      selectionChanged();
    }
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, index: null, frame: 0 };
    try { grid.setPointerCapture(event.pointerId); } catch { /* 取れなくても動く */ }
    for (const k of selected) { tiles.get(k)?.el.classList.add("sh-org-dragging"); }
    ghost.textContent = t("org_drag_count", selected.size);
    kit.dialog.append(ghost);
    grid.classList.add("sh-org-drag-active");
    moveDrag();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  /** ポインタの位置から、差し込む位置を求めて印を出す。 */
  function moveDrag() {
    ghost.style.transform = `translate(${drag.x + 14}px, ${drag.y + 12}px)`;
    let best = null, bestScore = Infinity, bestRect = null;
    for (const rec of visible) {
      const r = rec.el.getBoundingClientRect();
      if (!r.width) { continue; }
      const dy = drag.y < r.top ? r.top - drag.y : drag.y > r.bottom ? drag.y - r.bottom : 0;
      const dx = drag.x < r.left ? r.left - drag.x : drag.x > r.right ? drag.x - r.right : 0;
      const score = dy * 1000 + dx;   // 同じ行を優先する
      if (score < bestScore) { best = rec; bestScore = score; bestRect = r; }
    }
    if (!best) { drag.index = items.length; marker.hidden = true; return; }
    const after = drag.x > bestRect.left + bestRect.width / 2;
    drag.index = positionOf.get(best.key) + (after ? 1 : 0);
    const box = scroller.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
    const x = (after ? bestRect.right + gap / 2 : bestRect.left - gap / 2) - box.left + scroller.scrollLeft;
    marker.style.transform = `translate(${Math.round(x - 1.5)}px, ${Math.round(bestRect.top - box.top + scroller.scrollTop)}px)`;
    marker.style.height = `${Math.round(bestRect.height)}px`;
    marker.hidden = false;
  }

  function autoScroll() {
    if (!drag) { return; }
    const box = scroller.getBoundingClientRect();
    const edge = 48;
    let delta = 0;
    if (drag.y < box.top + edge) { delta = -Math.ceil((box.top + edge - drag.y) / 3); }
    else if (drag.y > box.bottom - edge) { delta = Math.ceil((drag.y - box.bottom + edge) / 3); }
    if (delta) {
      const before = scroller.scrollTop;
      scroller.scrollTop += Math.max(-40, Math.min(40, delta));
      if (scroller.scrollTop !== before) { moveDrag(); }
    }
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function endDrag() {
    if (!drag) { return null; }
    const done = drag;
    drag = null;
    cancelAnimationFrame(done.frame);
    try { grid.releasePointerCapture(done.id); } catch { /* 解放済み */ }
    for (const rec of tiles.values()) { rec.el.classList.remove("sh-org-dragging"); }
    grid.classList.remove("sh-org-drag-active");
    ghost.remove();
    marker.hidden = true;
    return done;
  }

  function cancelDrag() { endDrag(); }

  function finishDrag() {
    const done = endDrag();
    if (!done || done.index === null || kit.busy) { return; }
    // 差し込む位置を、選んだページを除いた並びでの位置に直す
    let at = 0;
    for (let i = 0; i < done.index && i < items.length; i++) { if (!selected.has(items[i].key)) { at++; } }
    moveSelectedTo(at);
  }

  // ---------------------------------------------------------------- 出力
  function runMode(next) {
    if (kit.busy) { return; }
    if (kit.result) { kit.invalidate(); }
    mode = next;
    kit.execute();      // task は同期的に呼ばれ、最初に mode を読む
    mode = "all";
  }

  kit.task = async (progress, signal) => {
    const current = mode;
    resultMode = current;
    const strip = ({ src, page, rot, blank }) => ({ src, page, rot, blank });
    const chosen = current === "extract" ? selectedItems() : items;
    if (!chosen.length) { throw new Error(t("org_err_nothing")); }
    const groups = current === "split" ? chosen.map(item => [strip(item)]) : [chosen.map(strip)];
    const lib = await pdfLib();
    const outputs = await buildOrganizedPdfs(lib, sources, groups, {
      signal, saveOptions, yieldToUi,
      onProgress: (done, total) => progress(t("org_progress", done, total)),
    });
    // 保存名は最初に入れたファイルにそろえる(抜き出しのときは選んだページの元ファイル)
    const lead = current === "extract" ? chosen.find(item => !item.blank)?.src ?? 0 : 0;
    const first = sources[lead]?.name || sources[0]?.name || "document.pdf";
    if (current === "split") {
      const width = Math.max(3, String(outputs.length).length);
      const files = outputs.map((bytes, i) => ({ blob: pdfBlob(bytes), fileName: outputName(first, `p${String(i + 1).padStart(width, "0")}`, "pdf") }));
      const result = await bundle(files, outputName(first, t("org_suffix_split"), "zip"));
      return { ...result, message: t("org_done_split", result.fileName, files.length, formatBytes(result.blob.size)) };
    }
    const blob = pdfBlob(outputs[0]);
    const fileName = outputName(first, t(current === "extract" ? "org_suffix_extract" : "org_suffix"), "pdf");
    return { blob, fileName, message: t("org_done", fileName, chosen.length, formatBytes(blob.size)) };
  };

  // ---------------------------------------------------------------- 後始末
  kit.onClose = () => {
    closed = true;
    endDrag();
    io.disconnect();
    queue.length = 0;
    for (const rec of [...tiles.values()]) { destroyTile(rec); }
    visible.clear();
    rendered.clear();
    for (const source of sources) { source.doc.loadingTask.destroy().catch(() => {}); source.bytes = null; }
    sources.length = 0;
    items = [];
    undoStack = [];
    redoStack = [];
  };

  kit.open();
  if (useCurrent && intake.addCurrent) { intake.addCurrent(); }
  return kit;
}
