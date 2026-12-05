/**
 * 注釈ツール(ペン・蛍光ペン・テキスト・消しゴム)。
 *
 * 描画そのものは PDF.js の注釈エディタ(インク・ハイライト・フリーテキスト)を使う。
 * 消しゴムは PDF.js に無いため、この拡張で実装している
 * (なぞった注釈を1つずつ削除。削除は「元に戻す」で戻せる)。
 * 色と太さの選択肢は Chrome 標準ビューアの注釈機能に合わせ、
 * 設定パネルも Chrome と同じく、注釈モードの間だけ画面右側に表示する。
 */

import { createIcon, hydrateIcons } from "../icons.js";
import { PenStroke } from "./pen-stroke.js";
import { t } from "../../common/i18n.js";

const EditorType = { NONE: 0, FREETEXT: 3, HIGHLIGHT: 9, INK: 15 };
const Param = {
  FREETEXT_SIZE: 11,
  FREETEXT_COLOR: 12,
  INK_COLOR: 21,
  INK_THICKNESS: 22,
  INK_OPACITY: 23,
  HIGHLIGHT_COLOR: 31,
  HIGHLIGHT_THICKNESS: 32,
};

// Chrome 標準ビューア(注釈機能)と同じ色
const PEN_COLORS = [
  [t("annotate_001"), "#000000"], [t("annotate_002"), "#5f6368"], [t("annotate_003"), "#9aa0a6"], [t("annotate_004"), "#dadce0"], [t("annotate_005"), "#ffffff"],
  [t("annotate_006"), "#f28b82"], [t("annotate_007"), "#fdd663"], [t("annotate_008"), "#81c995"], [t("annotate_009"), "#8ab4f8"], [t("annotate_010"), "#eec9ae"],
  [t("annotate_011"), "#ea4335"], [t("annotate_012"), "#fbbc04"], [t("annotate_013"), "#34a853"], [t("annotate_014"), "#4285f4"], [t("annotate_015"), "#e2a185"],
  [t("annotate_016"), "#c5221f"], [t("annotate_017"), "#f29900"], [t("annotate_018"), "#188038"], [t("annotate_019"), "#1967d2"], [t("annotate_020"), "#885945"],
];
const HIGHLIGHTER_COLORS = [
  [t("annotate_006"), "#f28b82"], [t("annotate_012"), "#fdd663"], [t("annotate_013"), "#34a853"], [t("annotate_014"), "#4285f4"], [t("annotate_017"), "#ffae80"],
  [t("annotate_011"), "#d93025"], [t("annotate_021"), "#ddf300"], [t("annotate_022"), "#25e387"], [t("annotate_023"), "#5379ff"], [t("annotate_024"), "#ff630c"],
];
const TEXT_COLORS = [
  [t("annotate_001"), "#000000"], [t("annotate_002"), "#5f6368"], [t("annotate_003"), "#9aa0a6"], [t("annotate_004"), "#dadce0"], [t("annotate_005"), "#ffffff"],
  [t("annotate_006"), "#f28b82"], [t("annotate_007"), "#fdd663"], [t("annotate_008"), "#81c995"], [t("annotate_025"), "#78d9ec"], [t("annotate_009"), "#8ab4f8"],
  [t("annotate_011"), "#e94235"], [t("annotate_012"), "#fbbc04"], [t("annotate_013"), "#34a853"], [t("annotate_026"), "#24c1e0"], [t("annotate_014"), "#4285f4"],
  [t("annotate_016"), "#c5221f"], [t("annotate_017"), "#d56e0c"], [t("annotate_018"), "#188038"], [t("annotate_027"), "#12a4af"], [t("annotate_019"), "#1967d2"],
];
// 太さ(Chrome の5段階に合わせ、PDF.js の単位に換算)
const PEN_SIZES = [[t("annotate_028"), 1], [t("annotate_029"), 2], [t("annotate_030"), 3], [t("annotate_031"), 6], [t("annotate_032"), 8]];
const HIGHLIGHTER_SIZES = [[t("annotate_028"), 8], [t("annotate_029"), 10], [t("annotate_030"), 12], [t("annotate_031"), 18], [t("annotate_032"), 24]];
const TEXT_SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64];

const DRAW_TOOLS = [
  { id: "pen", label: t("annotate_033"), icon: "ink-pen" },
  { id: "highlighter", label: t("annotate_034"), icon: "ink-highlighter" },
  { id: "eraser", label: t("annotate_035"), icon: "ink-eraser" },
];

export class AnnotationTools {
  constructor(app, toast) {
    this.app = app;
    this.toast = toast;
    this.uiManager = null;
    this.activeTool = null; // null | "text" | "pen" | "highlighter" | "eraser"
    this.drawTool = "pen";
    this.state = {
      pen: { color: "#000000", size: 2 },
      highlighter: { color: "#fdd663", size: 12 },
      text: { color: "#000000", size: 14 },
    };
    this.textButton = document.getElementById("shTextAnnot");
    this.drawButton = document.getElementById("shDrawAnnot");
    this.undoButton = document.getElementById("shUndo");
    this.redoButton = document.getElementById("shRedo");
    this.viewerContainer = document.getElementById("viewerContainer");
    this.panel = document.getElementById("shAnnotPanel");
    this.panelTitle = document.getElementById("shAnnotPanelTitle");
    this.panelBody = document.getElementById("shAnnotPanelBody");
    this.outer = document.getElementById("outerContainer");
    this.bind();
    // 0.19.1: ペンの入力は自分で受け取り、ページをまたいだ線をページごとの注釈に分ける(pen-stroke.js)
    this.penInput = new PenStroke({
      app,
      container: this.viewerContainer,
      getUiManager: () => this.uiManager,
      isActive: () => this.activeTool === "pen",
      getStyle: () => this.state.pen,
    });
  }

  bind() {
    const bus = this.app.eventBus;
    bus.on("annotationeditoruimanager", ({ uiManager }) => {
      this.uiManager = uiManager;
      this.guardDrop(uiManager);
      this.trackEditorCommands(uiManager);
      this.textButton.disabled = false;
      this.drawButton.disabled = false;
      this.activeTool = null;
      this.updateButtons();
    });
    bus.on("annotationeditormodechanged", ({ mode }) => {
      if (mode === -1) {
        this.textButton.disabled = this.drawButton.disabled = true;
      }
    });
    // 元に戻す/やり直すの可否(PDF.js 6 では "editingstateschanged"、それ以前は別名)
    const onStates = ({ details }) => {
      if ("hasSomethingToUndo" in details) {
        this.canUndoEditor = !!details.hasSomethingToUndo;
        this.updateUndoButton();
      }
      if ("hasSomethingToRedo" in details) {
        this.redoButton.disabled = !details.hasSomethingToRedo;
      }
    };
    bus.on("editingstateschanged", onStates);
    bus.on("annotationeditorstateschanged", onStates);

    this.textButton.addEventListener("click", () => {
      this.setTool(this.activeTool === "text" ? null : "text");
    });
    this.drawButton.addEventListener("click", () => {
      const drawing = this.activeTool && this.activeTool !== "text";
      this.setTool(drawing ? null : this.drawTool);
    });
    document.getElementById("shAnnotPanelClose").addEventListener("click", () => this.setTool(null));
    this.undoButton.addEventListener("click", () => this.undo());
    // 0.19.4: Ctrl+Z(Mac は ⌘Z)も、書き込みとページの削除の新しい方を戻す。
    // 文字の入力欄・ダイアログの中では、それぞれのふつうの動きのままにする
    window.addEventListener(
      "keydown",
      e => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== "KeyZ") {
          return;
        }
        const target = e.target;
        if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName || "") || target?.closest?.("dialog[open]")) {
          return;
        }
        if (this.undo()) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      true
    );
    this.redoButton.addEventListener("click", () => this.uiManager?.redo());

    // ペンの線は pen-stroke.js が1本ずつ別の注釈として作る(消しゴムで1本だけ消せ、「元に戻す」で1本ずつ戻せる)

    // 消しゴム: 注釈の上をクリック/なぞると削除する
    const onPointer = e => this.onEraserPointer(e);
    this.viewerContainer.addEventListener("pointerdown", onPointer, true);
    this.viewerContainer.addEventListener("pointermove", onPointer, true);
    this.viewerContainer.addEventListener(
      "click",
      e => {
        if (this.activeTool === "eraser") {
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true
    );

    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || !this.activeTool || document.querySelector(".sh-popup:not([hidden])")) {
        return;
      }
      const active = document.activeElement;
      if (active?.isContentEditable) {
        return; // テキスト入力中の Esc は PDF.js(入力の確定)に任せる
      }
      this.setTool(null);
    });
  }

  /**
   * 0.19.1: 書き込みをページの外(ページの間の隙間や、表紙の隣の空き枠)へ動かしたときは、元の位置に戻す。
   * PDF.js のままだと、元のページのふちに押し付けられて、思わない所に移ってしまう。
   */
  guardDrop(uiManager) {
    if (!uiManager || uiManager.seihonDropGuard) {
      return;
    }
    uiManager.seihonDropGuard = true;
    let last = null;
    window.addEventListener("pointerup", e => { last = [e.clientX, e.clientY]; }, true);
    const original = uiManager.endDragSession.bind(uiManager);
    uiManager.endDragSession = (...args) => {
      // PDF.js は、書き込みの左上の角が隣のページに入ったときしかページを移さないため、
      // 素早く動かしたときや、真ん中だけ隣のページに置いたときに、元のページのふちに戻されてしまう。
      // 離したときに書き込みの真ん中があるページへ移す(移した位置は「元に戻す」の記録にも入る)
      try {
        this.moveToPageUnderCenter(uiManager);
      } catch (err) {
        console.warn("[製本ビューア] 書き込みを隣のページへ移せませんでした", err);
      }
      const moved = original(...args);
      if (moved && last) {
        const [x, y] = last;
        const onPage = [...document.querySelectorAll(".pdfViewer .page[data-page-number]")].some(page => {
          const r = page.getBoundingClientRect();
          return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
        });
        if (!onPage) {
          uiManager.undo();
          this.toast?.show(t("annot2_drop_outside"), { duration: 3000 });
        }
      }
      return moved;
    };
  }

  /** 選んで動かしている書き込みのうち、真ん中が別のページの上にあるものを、そのページへ移す */
  moveToPageUnderCenter(uiManager) {
    for (const div of document.querySelectorAll(".annotationEditorLayer > .selectedEditor[id]")) {
      const editor = uiManager.getEditor(div.id);
      const from = editor?.parent;
      if (!from) {
        continue;
      }
      const r = div.getBoundingClientRect();
      const layer = uiManager.findParent(r.left + r.width / 2, r.top + r.height / 2);
      if (!layer || layer === from || layer.viewport?.rotation !== from.viewport?.rotation) {
        continue;
      }
      const lr = layer.div.getBoundingClientRect();
      if (!lr.width || !lr.height || (layer.viewport?.rotation || 0) !== 0) {
        continue; // 回したページは PDF.js のままにする
      }
      const x = Math.min(Math.max((r.left - lr.left) / lr.width, 0), 1 - r.width / lr.width);
      const y = Math.min(Math.max((r.top - lr.top) / lr.height, 0), 1 - r.height / lr.height);
      editor._setParentAndPosition(layer, x, y);
    }
  }

  /** 0.19.4: 書き込みの操作をした時刻を覚える(ページの削除とどちらが新しいかを比べるため) */
  trackEditorCommands(uiManager) {
    if (!uiManager || uiManager.seihonTracked) {
      return;
    }
    uiManager.seihonTracked = true;
    const original = uiManager.addCommands.bind(uiManager);
    uiManager.addCommands = (...args) => {
      this.lastEditorCommandAt = performance.now();
      return original(...args);
    };
  }

  /**
   * 0.19.4: 「元に戻す」。書き込みの操作と、ページの削除のうち、新しい方を戻す
   * (ページの削除は PDF.js の仕組みで、直前の1回だけ戻せる)。
   * @returns {boolean} 何かを戻した
   */
  undo() {
    const pages = this.pageEditor;
    // 0.22.0: ページの操作(削除・並べ替え)と書き込みのうち、新しい方を戻す
    if (pages?.canUndoPageOp && (pages.lastPageOpAt || 0) >= (this.lastEditorCommandAt || 0)) {
      return pages.undoPageOp();
    }
    if (this.uiManager && this.canUndoEditor) {
      this.uiManager.undo();
      return true;
    }
    if (pages?.canUndoPageOp) {
      return pages.undoPageOp();
    }
    return false;
  }

  /** 「元に戻す」のボタンを、戻せるものがあるときだけ押せるようにする */
  updateUndoButton() {
    this.undoButton.disabled = !(this.canUndoEditor || this.pageEditor?.canUndoPageOp);
  }

  /** 文書を閉じたとき */
  reset() {
    this.uiManager = null;
    this.canUndoEditor = false;
    this.setTool(null, { silent: true });
    this.textButton.disabled = this.drawButton.disabled = true;
    this.undoButton.disabled = this.redoButton.disabled = true;
  }

  switchMode(mode) {
    this.app.eventBus.dispatch("switchannotationeditormode", { source: this, mode });
  }

  setParam(type, value) {
    this.app.eventBus.dispatch("switchannotationeditorparams", { source: this, type, value });
  }

  /** 描きかけの線(描画のまとまり)を確定させる */
  commitDrawing() {
    try {
      this.uiManager?.unselectAll();
    } catch (e) {
      console.warn("[製本ビューア] 描いた線の確定に失敗", e);
    }
  }

  setTool(tool, { silent = false } = {}) {
    if (!this.uiManager && tool) {
      this.toast?.show(t("annotate_036"));
      return;
    }
    if (this.activeTool && this.activeTool !== tool) {
      // 道具を持ち替える前に、描きかけの線を確定させる(ペン → 消しゴムなど、同じ編集モードどうしでも)
      this.commitDrawing();
    }
    const wasOpen = !!this.activeTool;
    this.activeTool = tool;
    document.body.classList.toggle("sh-erasing", tool === "eraser");
    if (!silent || tool) {
      switch (tool) {
        case "text":
          this.switchMode(EditorType.FREETEXT);
          this.setParam(Param.FREETEXT_COLOR, this.state.text.color);
          this.setParam(Param.FREETEXT_SIZE, this.state.text.size);
          break;
        case "pen":
          this.drawTool = "pen";
          this.switchMode(EditorType.INK);
          this.setParam(Param.INK_COLOR, this.state.pen.color);
          this.setParam(Param.INK_THICKNESS, this.state.pen.size);
          this.setParam(Param.INK_OPACITY, 1);
          break;
        case "highlighter":
          this.drawTool = "highlighter";
          this.switchMode(EditorType.HIGHLIGHT);
          this.setParam(Param.HIGHLIGHT_COLOR, this.state.highlighter.color);
          this.setParam(Param.HIGHLIGHT_THICKNESS, this.state.highlighter.size);
          break;
        case "eraser":
          this.drawTool = "eraser";
          // 注釈をクリックで拾えるよう編集モードにしておき、新しい線は下のハンドラで止める
          this.switchMode(EditorType.INK);
          break;
        default:
          if (this.uiManager) {
            this.switchMode(EditorType.NONE);
          }
      }
    }
    this.renderPanel();
    if (wasOpen !== !!tool) {
      // 右側のパネルの開閉でページ表示の幅が変わるので、PDF.js に再計算させる
      this.app.eventBus.dispatch("resize", { source: window });
    }
    this.updateButtons();
  }

  updateButtons() {
    const t = this.activeTool;
    this.textButton.classList.toggle("sh-pressed", t === "text");
    this.textButton.setAttribute("aria-pressed", t === "text" ? "true" : "false");
    const drawing = !!t && t !== "text";
    this.drawButton.classList.toggle("sh-pressed", drawing);
    this.drawButton.setAttribute("aria-pressed", drawing ? "true" : "false");
  }

  // ---- 消しゴム ----------------------------------------------------------
  onEraserPointer(e) {
    if (this.activeTool !== "eraser") {
      return;
    }
    if (e.type === "pointermove" && !(e.buttons & 1)) {
      return;
    }
    if (e.type === "pointerdown" && e.button !== 0) {
      return;
    }
    e.stopPropagation();
    e.preventDefault();
    this.eraseAt(e.clientX, e.clientY);
  }

  eraseAt(x, y) {
    const ui = this.uiManager;
    if (!ui) {
      return;
    }
    for (const el of document.elementsFromPoint(x, y)) {
      const editorEl = el.closest?.(".annotationEditorLayer > div[id]");
      if (!editorEl) {
        continue;
      }
      const editor = ui.getEditor(editorEl.id);
      if (!editor || editor.isEmpty?.()) {
        continue;
      }
      try {
        this.removeEditor(editor);
      } catch (err) {
        console.warn("[製本ビューア] 注釈の削除に失敗", err);
      }
      return;
    }
  }

  /**
   * 注釈を1つ削除する(「元に戻す」で戻せる)。
   * PDF.js の「選んで削除」を使うと、選んだときに出る小さなツールバーの準備と削除がぶつかって
   * エラーになることがあるため、選ばずに削除の操作として登録する(PDF.js の削除と同じ戻し方)。
   */
  removeEditor(target) {
    const ui = this.uiManager;
    ui.unselectAll();
    // 0.19.1: ページをまたいで描いた線は、仲間(ほかのページの部分)もまとめて消す
    const group = (target.seihonStroke || [target]).filter(e => e === target || ui.getEditor(e.id) === e);
    const restores = group.map(editor => this.restorer(editor));
    ui.addCommands({
      cmd: () => group.forEach(editor => editor.remove()),
      undo: () => restores.forEach(restore => restore()),
      mustExec: true,
    });
  }

  /** 消した書き込みを、元のページに戻す関数を作る */
  restorer(editor) {
    const ui = this.uiManager;
    // 消した書き込みを「元に戻す」で戻すとき、ページを削除・元に戻してページ番号が変わっていても、
    // 元のページに戻す(ページそのものを覚えておく)。そのページを削除していたら戻さない
    const viewer = this.app.pdfViewer;
    const pageView = viewer?.getPageView?.(editor.pageIndex) || null;
    return () => {
      let index = editor.pageIndex;
      if (pageView && viewer?._pages) {
        index = viewer._pages.indexOf(pageView);
        if (index < 0) {
          return; // ページを削除した
        }
        editor.pageIndex = index;
      }
      const layer = ui.getLayer(index);
      if (layer) {
        layer.addOrRebuild(editor);
      } else {
        ui.addEditor(editor);
        ui.addToAnnotationStorage(editor);
      }
    };
  }

  // ---- 右側のパネル ---------------------------------------------------------
  renderPanel() {
    const tool = this.activeTool;
    const open = !!tool;
    this.panel.hidden = !open;
    this.outer.classList.toggle("sh-annot-open", open);
    if (!open) {
      return;
    }
    this.panelBody.textContent = "";
    if (tool === "text") {
      this.panelTitle.textContent = t("files_007");
      this.buildTextPanel(this.panelBody);
    } else {
      this.panelTitle.textContent = t("hDraw");
      this.buildDrawPanel(this.panelBody);
    }
    hydrateIcons(this.panel);
  }

  section(parent, title) {
    const sec = document.createElement("section");
    sec.className = "sh-annot-section";
    const h = document.createElement("h3");
    h.textContent = title;
    sec.append(h);
    parent.append(sec);
    return sec;
  }

  buildDrawPanel(el) {
    const tools = document.createElement("div");
    tools.className = "sh-annot-tools";
    tools.setAttribute("role", "radiogroup");
    tools.setAttribute("aria-label", t("annotate_037"));
    for (const tool of DRAW_TOOLS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sh-annot-tool";
      b.setAttribute("role", "radio");
      const selected = this.activeTool === tool.id;
      b.setAttribute("aria-checked", selected ? "true" : "false");
      b.classList.toggle("sh-selected", selected);
      b.title = tool.label;
      b.append(createIcon(selected ? `${tool.icon}-filled` : tool.icon));
      const label = document.createElement("span");
      label.textContent = tool.label;
      b.append(label);
      b.addEventListener("click", () => this.setTool(tool.id));
      tools.append(b);
    }
    el.append(tools);

    const tool = this.activeTool;
    if (tool === "eraser") {
      const note = document.createElement("p");
      note.className = "sh-annot-note";
      note.textContent = t("annotate_038");
      el.append(note);
      return;
    }
    const highlighter = tool === "highlighter";
    const st = highlighter ? this.state.highlighter : this.state.pen;
    this.section(el, t("annotate_039")).append(
      this.buildSizes(highlighter ? HIGHLIGHTER_SIZES : PEN_SIZES, st.size, size => {
        st.size = size;
        this.setParam(highlighter ? Param.HIGHLIGHT_THICKNESS : Param.INK_THICKNESS, size);
      })
    );
    this.section(el, t("annotate_040")).append(
      this.buildColors(highlighter ? HIGHLIGHTER_COLORS : PEN_COLORS, st.color, color => {
        st.color = color;
        this.setParam(highlighter ? Param.HIGHLIGHT_COLOR : Param.INK_COLOR, color);
      })
    );
    if (highlighter) {
      const note = document.createElement("p");
      note.className = "sh-annot-note";
      note.textContent = t("annotate_041");
      el.append(note);
    }
  }

  buildTextPanel(el) {
    const st = this.state.text;
    const sec = this.section(el, t("annotate_042"));
    const select = document.createElement("select");
    select.className = "sh-select";
    select.setAttribute("aria-label", t("annotate_042"));
    for (const size of TEXT_SIZES) {
      const o = document.createElement("option");
      o.value = String(size);
      o.textContent = `${size} pt`;
      o.selected = size === st.size;
      select.append(o);
    }
    select.addEventListener("change", () => {
      st.size = Number(select.value);
      this.setParam(Param.FREETEXT_SIZE, st.size);
    });
    sec.append(select);
    this.section(el, t("annotate_040")).append(
      this.buildColors(TEXT_COLORS, st.color, color => {
        st.color = color;
        this.setParam(Param.FREETEXT_COLOR, color);
      })
    );
    const note = document.createElement("p");
    note.className = "sh-annot-note";
    note.textContent = t("annotate_043");
    el.append(note);
  }

  buildColors(colors, current, onPick) {
    const grid = document.createElement("div");
    grid.className = "sh-swatches";
    grid.setAttribute("role", "radiogroup");
    grid.setAttribute("aria-label", t("annotate_040"));
    for (const [name, color] of colors) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sh-swatch";
      b.style.setProperty("--swatch", color);
      b.title = name;
      b.setAttribute("aria-label", name);
      b.setAttribute("role", "radio");
      const selected = color.toLowerCase() === String(current).toLowerCase();
      b.setAttribute("aria-checked", selected ? "true" : "false");
      b.addEventListener("click", () => {
        for (const other of grid.children) {
          other.setAttribute("aria-checked", "false");
        }
        b.setAttribute("aria-checked", "true");
        onPick(color);
      });
      grid.append(b);
    }
    return grid;
  }

  buildSizes(sizes, current, onPick) {
    const row = document.createElement("div");
    row.className = "sh-sizes";
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-label", t("annotate_039"));
    sizes.forEach(([name, size], i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sh-size";
      b.title = name;
      b.setAttribute("aria-label", name);
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", size === current ? "true" : "false");
      const dot = document.createElement("span");
      dot.className = "sh-size-dot";
      dot.style.setProperty("--dot", `${4 + i * 3}px`);
      b.append(dot);
      b.addEventListener("click", () => {
        for (const other of row.children) {
          other.setAttribute("aria-checked", "false");
        }
        b.setAttribute("aria-checked", "true");
        onPick(size);
      });
      row.append(b);
    });
    return row;
  }
}
