/**
 * 「製本用PDF出力」のダイアログ(0.18 で作り直し)。
 *
 * 最初の画面は3つの質問(めくり方・紙・両面印刷)と、できあがりの見開きのプレビューだけにする。
 * 白紙はプレビューの上でドラッグして動かす。そのほかの細かい指定は「詳細設定」にまとめる。
 */

import { printWithChrome } from "../print-native.js";
import { sanitizeFileName, saveFiles } from "../../common/files.js";
import { ACCESSORY_ROLES, PAPERS, fitMarginMm, placeInCell, ROLE_USES, ROLE_USE_LABEL, RASTER_SAFE_BYTES, estimateRasterizedBytes, finishedSize, imposition, planBook, referenceSize, resolvePaper, roleUseFromSettings, sheetSides, signatureCount, sizeLabelMm, useOfRole } from "../bookbinding.js";
import { buildBookbindingFiles, pageDisplaySizes } from "../bookbinding-export.js";
import { sourceIndex, viewPageCount } from "../page-map.js";
import { ROLES, ROLE_LABEL } from "../roles.js";
import { buildRoleItemsEditor } from "./role-items-editor.js";
import { t } from "../../common/i18n.js";

const $ = id => document.getElementById(id);
const THUMB_W = 72;
/** 紙の形で見るときの、ページの画像の幅(px) */
const BIG_W = 420;
/** 紙の選択肢の並び(よく使うものから) */
const PAPER_ORDER = ["auto", "A4", "A3", "B4", "B5", "A5", "Letter", "Tabloid", "double"];
/**
 * 「カバー・表紙・帯などのページ」の欄(詳細設定)の id。決まった項目は 0.4 までと同じにする。
 */
const SINGLE_IDS = Object.freeze({
  cover: "shBindCover",
  back: "shBindBack",
  obiFront: "shBindObiFront",
  obiBack: "shBindObiBack",
  obi: "shBindObiSingle",
  flapFront: "shBindFlapFront",
  flapBack: "shBindFlapBack",
  bookmark: "shBindBookmark",
});
const USE_IDS = Object.freeze({
  obiFront: "shBindUseObiFront",
  obiBack: "shBindUseObiBack",
  obi: "shBindUseObi",
  flapFront: "shBindUseFlapFront",
  flapBack: "shBindUseFlapBack",
  bookmark: "shBindUseBookmark",
});
const singleId = role => SINGLE_IDS[role] || `shBindRole-${role}`;
const useId = role => USE_IDS[role] || `shBindUse-${role}`;
const multiIds = role =>
  role === "obi"
    ? { box: "shBindObiMulti", items: "shBindObiItems", add: "shBindObiAdd", label: "shBindObiLabel" }
    : { box: `shBindMulti-${role}`, items: `shBindMultiItems-${role}`, add: `shBindMultiAdd-${role}`, label: `shBindMultiLabel-${role}` };

/** 並び(白紙を含む)から、白紙の位置(「何ページ目の後ろ」。0 は先頭)の一覧を作る */
function blankPositions(sequence) {
  const after = [];
  let prev = 0;
  for (const item of sequence) {
    if (item.kind === "page") {
      prev = item.pageIndex + 1;
    } else {
      after.push(prev);
    }
  }
  return after;
}

/** 紙の選択肢の名前(「A4(A5 の本)」など) */
function paperLabel(id) {
  return PAPERS[id] || id === "double" ? t(`bind2_paper_${id}`) : id;
}

export class BookbindingDialog {
  /**
   * @param {object} o
   * @param {object} o.app
   * @param {object} o.roles PageRoles
   * @param {object} o.docSource
   * @param {object} o.toast
   * @param {() => object} o.getSettings
   * @param {(patch:object) => Promise<object>} [o.saveSettings]
   * @param {() => string} o.getDirection 表示中の綴じ方向
   * @param {() => void} o.onOpenRoles 役割のパネルを開く
   */
  constructor(o) {
    Object.assign(this, o);
    this.generation = 0;
    this.dialog = $("shBindDialog");
    this.sizes = null;
    this.thumbCache = new Map();
    this.busy = false;
    /** 本の最初・最後のページに使うページ(表示上の 0始まり)。null は自動 */
    this.coverChoice = null;
    this.backChoice = null;
    /** ドラッグで決めた白紙の位置(null は既定の位置) */
    this.blankAfter = null;
    /** 足した白紙の枚数(4 の倍数) */
    this.extraBlanks = 0;
    this.dragFrom = null;
    this.pendingBack = null;
    /** 0.19: 紙への収め方 */
    this.fit = "fit";
    /** 0.19: 紙の形で見る画面(open: 出しているか、index: 何枚目(0始まり)、side: 表・裏) */
    this.sheetView = { open: false, index: 0, side: "front" };
    this.bigCache = new Map();
    this.bind();
  }

  bind() {
    const refresh = () => this.refresh();
    const paper = $("shBindPaper");
    paper.textContent = "";
    for (const id of PAPER_ORDER) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id === "auto" ? t("bind2_paper_auto", "") : paperLabel(id);
      paper.append(opt);
    }
    for (const id of ["shBindImpose", "shBindPaper", "shBindBase", "shBindSuffix", "shBindObiSuffix", "shBindQuality", "shBindDpi", "shBindTone"]) {
      $(id).addEventListener("input", refresh);
      $(id).addEventListener("change", refresh);
    }
    $("shBindDpiCustom").addEventListener("input", refresh);
    $("shBindShowSheets").addEventListener("change", () => {
      this.saveSettings?.({ bindPreviewSheets: $("shBindShowSheets").checked });
      this.refresh();
    });
    $("shBindQuality").addEventListener("change", () => {
      this.saveSettings?.({ bindPrintQuality: $("shBindQuality").value });
    });
    const saveDpi = () => {
      $("shBindDpiCustom").hidden = $("shBindDpi").value !== "custom";
      const raster = this.rasterizeChoice();
      if (raster) {
        this.saveSettings?.({ bindRasterDpi: raster.dpi });
      }
      this.refresh();
    };
    $("shBindDpi").addEventListener("change", saveDpi);
    $("shBindDpiCustom").addEventListener("change", saveDpi);
    $("shBindTone").addEventListener("change", () => this.saveSettings?.({ bindRasterTone: $("shBindTone").value }));
    // 0.18: プリンターの両面印刷・分冊・仕上げは、プリンターや作り方に合わせて覚えておく
    for (const r of document.querySelectorAll('input[name="shBindPrinter"]')) {
      r.addEventListener("change", () => {
        this.saveSettings?.({ bindManualDuplex: this.radio("shBindPrinter") === "manual" });
        this.refresh();
      });
    }
    $("shBindReverseBacks").addEventListener("change", () => this.saveSettings?.({ bindReverseBacks: $("shBindReverseBacks").checked }));
    $("shBindFoldMarks").addEventListener("change", () => this.saveSettings?.({ bindFoldMarks: $("shBindFoldMarks").checked }));
    $("shBindSignature").addEventListener("input", refresh);
    $("shBindSignature").addEventListener("change", () => {
      $("shBindSignature").value = String(this.signatureSheets());
      this.saveSettings?.({ bindSignatureSheets: this.signatureSheets() });
      this.refresh();
    });
    $("shBindGutter").addEventListener("change", () => {
      $("shBindGutter").value = String(this.gutterMm());
      this.saveSettings?.({ bindGutterMm: this.gutterMm() });
    });
    $("shBindSizeRefPage").addEventListener("change", () => {
      this.setRadio("shBindSizeRef", "page");
      refresh();
    });
    this.roleItemsEditor = buildRoleItemsEditor($("shBindRoleItems"), {
      getItems: () => this.getSettings().bindRoleItems,
      save: items => this.saveSettings?.({ bindRoleItems: items }),
      idPrefix: "shBindRi",
      notify: message => this.toast.show(message, { duration: 3000 }),
    });
    this.roles.onChange(() => {
      if (this.dialog.open && this.sizes) {
        this.fillCandidates();
        this.refresh();
      }
    });
    this.app.eventBus.on("pagesedited", ({ type }) => {
      if (type !== "copy" && type !== "cancelCopy" && type !== "cleanSavedData") {
        this.sizes = null;
        this.thumbCache.clear();
        this.bigCache.clear();
      }
    });
    for (const name of ["shBindDirection", "shBindDuplex", "shBindSizeRef", "shBindObiOutput"]) {
      for (const r of document.querySelectorAll(`input[name="${name}"]`)) {
        r.addEventListener("change", refresh);
      }
    }
    // ---- 白紙(ドラッグで動かす・4枚ずつ足す) ----
    $("shBindBlankAdd").addEventListener("click", () => {
      this.extraBlanks += 4;
      this.refresh();
    });
    $("shBindBlankRemove").addEventListener("click", () => {
      if (this.extraBlanks < 4) { return; }
      if (this.blankAfter && this.plan) {
        this.blankAfter = blankPositions(this.plan.sequence).slice(0, -4);
      }
      this.extraBlanks -= 4;
      this.refresh();
    });
    $("shBindBlankReset").addEventListener("click", () => {
      this.blankAfter = null;
      this.refresh();
    });
    this.bindDrag($("shBindPreview"));
    // 0.19: 紙への収め方(最初の画面と詳細設定の2か所。同じ値にそろえる)
    for (const id of ["shBindFit", "shBindFitAdv"]) {
      $(id).addEventListener("change", () => {
        this.fit = ["fit", "fill", "actual"].includes($(id).value) ? $(id).value : "fit";
        $("shBindFit").value = $("shBindFitAdv").value = this.fit;
        this.saveSettings?.({ bindFit: this.fit });
        this.refresh();
      });
    }
    // 0.19: 紙の形で見る
    $("shBindSheetOpen").addEventListener("click", () => {
      this.sheetView.open = !this.sheetView.open;
      this.refresh();
      if (this.sheetView.open) { $("shBindSheetView").scrollIntoView({ block: "nearest" }); }
    });
    $("shBindSheetClose").addEventListener("click", () => {
      this.sheetView.open = false;
      this.refresh();
    });
    $("shBindSheetPrev").addEventListener("click", () => { this.sheetView.index--; this.renderSheetView(); });
    $("shBindSheetNext").addEventListener("click", () => { this.sheetView.index++; this.renderSheetView(); });
    for (const r of document.querySelectorAll('input[name="shBindSheetSide"]')) {
      r.addEventListener("change", () => { this.sheetView.side = r.value; this.renderSheetView(); });
    }
    $("shBindPreview").addEventListener("click", e => {
      const el = e.target.closest?.(".sh-bind-page[data-seq]");
      if (el && !el.classList.contains("sh-blank")) {
        this.showSheetOf(Number(el.dataset.seq) + 1);
      }
    });

    $("shBindClose").addEventListener("click", () => this.close());
    $("shBindCancel").addEventListener("click", () => this.close());
    $("shBindRun").addEventListener("click", () => this.run("save"));
    $("shBindPrint").addEventListener("click", () => this.run("print"));
    $("shBindTest").addEventListener("click", () => this.run("print", { test: true }));
    $("shBindNormal").addEventListener("click", () => { this.close(); this.onNormalOutput?.(); });
    this.saveAskResolve = null;
    $("shBindSaveAskOk").addEventListener("click", () => {
      const r = this.saveAskResolve;
      this.hideSaveAsk();
      r?.(true);
    });
    $("shBindSaveAskNo").addEventListener("click", () => {
      const r = this.saveAskResolve;
      this.hideSaveAsk();
      r?.(false);
    });
    // 0.18: 手で裏返すときの裏面の印刷
    $("shBindBackPrint").addEventListener("click", async () => {
      const bytes = this.pendingBack;
      this.hideBackStep();
      if (!bytes) { return; }
      try {
        await this.printBytes(bytes);
        $("shBindProgress").textContent = t("bookbindin_068");
      } catch (e) {
        this.toast.show(t("bookbindin_075", e.message || e), { kind: "error", duration: 10000 });
      }
    });
    $("shBindBackCancel").addEventListener("click", () => this.hideBackStep());
    $("shBindResultClose").addEventListener("click", () => this.close());
    $("shBindOpenRoles").addEventListener("click", () => {
      this.close();
      this.onOpenRoles();
    });
    this.dialog.addEventListener("cancel", e => {
      if (this.busy) {
        e.preventDefault();
      }
    });
    this.dialog.addEventListener("close", () => { if (!this.dialog.open) { this.cleanup(); } });
    this.app.eventBus.on("documentinit", () => {
      this.generation++;
      this.plan = null;
      this.busy = false;
      const resolve = this.saveAskResolve;
      this.hideSaveAsk(); resolve?.(false);
      this.hideBackStep();
      if (this.dialog.open) { this.dialog.close(); }
    });
  }

  /** 「印刷互換性重視」のときの画像化の指定({dpi, tone})。通常のときと、面付けしないときは null */
  rasterizeChoice() {
    if (!$("shBindImpose").checked || $("shBindQuality").value !== "print") {
      return null;
    }
    let dpi = $("shBindDpi").value === "custom" ? Number($("shBindDpiCustom").value) : Number($("shBindDpi").value);
    if (!Number.isFinite(dpi)) {
      dpi = 300;
    }
    const tone = ["none", "standard", "strong"].includes($("shBindTone").value) ? $("shBindTone").value : "standard";
    return { dpi: Math.min(1200, Math.max(50, Math.round(dpi))), tone };
  }

  /** 分冊(何枚ずつ折るか)。0 は分けない */
  signatureSheets() {
    const n = Math.round(Number($("shBindSignature").value));
    return Number.isFinite(n) ? Math.min(50, Math.max(0, n)) : 0;
  }

  /** 折り目側の余白(mm) */
  gutterMm() {
    const n = Number($("shBindGutter").value);
    return Number.isFinite(n) ? Math.min(30, Math.max(0, Math.round(n))) : 0;
  }

  /** 手で裏返して印刷する(表面と裏面を別の PDF にする) */
  manualDuplex() {
    return $("shBindImpose").checked && this.radio("shBindPrinter") === "manual";
  }

  get isOpen() {
    return this.dialog.open;
  }

  close() {
    if (!this.busy && this.dialog.open) {
      this.dialog.close();
    }
  }

  cleanup() {
    this.observer?.disconnect();
    this.hideBackStep();
  }

  /** ダイアログを開く(設定の初期値から始める) */
  async open() {
    if (!this.getSettings().bindingEnabled) {
      this.toast.show(t("bookbindin_001")); return;
    }
    if (this.dialog.open) { return; }
    const generation = ++this.generation;
    this.plan = null;
    const app = this.app;
    if (!app.pdfDocument) {
      this.toast.show(t("bookbindin_002"));
      return;
    }
    const s = this.getSettings();
    const doc = app.pdfDocument;
    if (this.sizesDoc !== doc) {
      this.sizes = null;
      this.thumbCache.clear();
      this.bigCache.clear();
      this.sizesDoc = doc;
    }
    // ---- 初期値 ----
    $("shBindImpose").checked = s.bindImpose;
    this.setRadio("shBindDirection", this.getDirection() || s.bindingDirection);
    $("shBindPaper").value = s.bindPaper;
    this.setRadio("shBindPrinter", s.bindManualDuplex ? "manual" : "auto");
    this.setRadio("shBindDuplex", s.bindDuplex);
    this.setRadio("shBindSizeRef", s.bindSizeRef);
    this.setRadio("shBindObiOutput", s.bindObiOutput);
    $("shBindReverseBacks").checked = !!s.bindReverseBacks;
    $("shBindSignature").value = String(s.bindSignatureSheets || 0);
    $("shBindFoldMarks").checked = !!s.bindFoldMarks;
    $("shBindGutter").value = String(s.bindGutterMm || 0);
    this.fit = ["fit", "fill", "actual"].includes(s.bindFit) ? s.bindFit : "fit";
    $("shBindFit").value = $("shBindFitAdv").value = this.fit;
    this.sheetView = { open: false, index: 0, side: "front" };
    this.buildRoleGrid();
    this.buildUses(roleUseFromSettings(s));
    this.roleItemsEditor.reload();
    $("shBindShowSheets").checked = s.bindPreviewSheets;
    $("shBindQuality").value = s.bindPrintQuality || "normal";
    if (["150", "300", "600"].includes(String(s.bindRasterDpi))) {
      $("shBindDpi").value = String(s.bindRasterDpi);
      $("shBindDpiCustom").hidden = true;
    } else {
      $("shBindDpi").value = "custom";
      $("shBindDpiCustom").hidden = false;
      $("shBindDpiCustom").value = String(s.bindRasterDpi || 300);
    }
    $("shBindTone").value = ["none", "standard", "strong"].includes(s.bindRasterTone) ? s.bindRasterTone : "standard";
    $("shBindBase").value = this.docSource.baseName();
    $("shBindSuffix").value = s.bindNameSuffix;
    $("shBindObiSuffix").value = s.bindObiSuffix;
    $("shBindDetails").open = false;
    $("shBindResult").hidden = true;
    $("shBindMain").hidden = false;
    this.setButtonsDisabled(true);
    $("shBindCancel").disabled = false;
    $("shBindProgress").textContent = "";
    $("shBindPreview").textContent = "";
    $("shBindCoverPick").hidden = true;
    this.hideBackStep();
    this.coverChoice = null;
    this.backChoice = null;
    this.blankAfter = null;
    this.extraBlanks = 0;
    this.dialog.showModal();
    $("shBindSummary").textContent = t("bookbindin_003");
    for (const sel of document.querySelectorAll(".sh-bind-roles select")) {
      sel.textContent = "";
      sel.disabled = true;
    }
    const rolesReady = this.roles.whenLoaded().catch(() => {});
    if (!this.sizes) {
      const sizes = await pageDisplaySizes(doc, Array.from({ length: viewPageCount(doc) }, (_, i) => i));
      if (doc !== app.pdfDocument || this.generation !== generation || !this.dialog.open) { return; }
      this.sizes = sizes;
    }
    await rolesReady;
    if (doc !== app.pdfDocument || this.generation !== generation || !this.dialog.open) { return; }
    this.fillCandidates();
    this.refresh();
    $("shBindPrint").focus();
  }

  setButtonsDisabled(disabled) {
    for (const id of ["shBindRun", "shBindPrint", "shBindTest", "shBindNormal", "shBindCancel"]) {
      $(id).disabled = disabled;
    }
  }

  setRadio(name, value) {
    for (const r of document.querySelectorAll(`input[name="${name}"]`)) {
      r.checked = r.value === value;
    }
  }

  radio(name) {
    return document.querySelector(`input[name="${name}"]:checked`)?.value;
  }

  /** 付属の役割のページの使い道(画面で選んだもの) */
  currentRoleUse() {
    const use = roleUseFromSettings(this.getSettings());
    for (const role of ACCESSORY_ROLES) {
      const select = $(useId(role));
      if (select?.value) {
        use[role] = select.value;
      }
    }
    return use;
  }

  /** 詳細設定の「カバー・表紙・帯などのページ」の欄を、項目の設定に合わせて作る */
  buildRoleGrid() {
    const grid = $("shBindRoleGrid");
    grid.textContent = "";
    const present = new Set(this.app.pdfDocument ? [...this.roles.viewMap().values()] : []);
    for (const role of ROLES) {
      if (!role.visible && !present.has(role.id)) {
        continue;
      }
      if (role.multi && role.id !== "cover" && role.id !== "back") {
        const ids = multiIds(role.id);
        const label = document.createElement("label");
        label.htmlFor = ids.add;
        label.id = ids.label;
        label.textContent = role.label;
        const mark = document.createElement("span");
        mark.className = "sh-bind-multi-mark";
        mark.textContent = t("bookbindin_004");
        label.append(mark);
        const box = document.createElement("div");
        box.id = ids.box;
        box.className = "sh-multi";
        box.setAttribute("role", "group");
        box.setAttribute("aria-labelledby", ids.label);
        box.dataset.role = role.id;
        const items = document.createElement("span");
        items.id = ids.items;
        items.className = "sh-multi-items";
        const add = document.createElement("select");
        add.id = ids.add;
        add.className = "sh-select sh-multi-add";
        add.dataset.role = role.id;
        add.setAttribute("aria-label", t("bookbindin_005", role.label));
        add.addEventListener("change", () => {
          const value = add.value;
          add.value = "";
          if (value !== "") {
            this.addMulti(role.id, Number(value));
          }
        });
        box.append(items, add);
        grid.append(label, box);
      } else {
        const id = singleId(role.id);
        const label = document.createElement("label");
        label.htmlFor = id;
        label.textContent = role.label;
        const select = document.createElement("select");
        select.id = id;
        select.className = "sh-select";
        select.dataset.role = role.id;
        if (role.id === "cover" || role.id === "back") {
          select.addEventListener("change", () => this.onCoverBackChange(role.id));
        } else {
          select.addEventListener("change", () => this.onObiChange(role.id, select.value));
        }
        grid.append(label, select);
      }
    }
  }

  /** 付属の役割の使い道の欄を作る(追加した項目の分も) */
  buildUses(initial) {
    const box = $("shBindUses");
    const keep = {};
    for (const select of box.querySelectorAll("select[data-role]")) {
      keep[select.dataset.role] = select.value;
    }
    box.textContent = "";
    const title = document.createElement("span");
    title.className = "sh-bind-uses-title";
    title.textContent = t("bookbindin_006");
    box.append(title);
    for (const role of ACCESSORY_ROLES) {
      const label = document.createElement("label");
      label.dataset.role = role;
      label.append(`${ROLE_LABEL[role] || role} `);
      const select = document.createElement("select");
      select.id = useId(role);
      select.className = "sh-select sh-select-small";
      select.dataset.role = role;
      for (const use of ROLE_USES) {
        const opt = document.createElement("option");
        opt.value = use;
        opt.textContent = ROLE_USE_LABEL[use];
        select.append(opt);
      }
      select.value = (initial ? initial[role] : keep[role]) || keep[role] || "obi";
      select.addEventListener("change", () => {
        this.fillCandidates();
        this.refresh();
      });
      label.append(select);
      box.append(label);
    }
  }

  /** 項目の設定(詳細設定)が変わったとき: 欄を作り直す */
  onRoleItemsChanged() {
    if (!this.dialog.open) {
      return;
    }
    this.buildRoleGrid();
    this.buildUses(null);
    this.roleItemsEditor.reload();
    if (this.sizes) {
      this.fillCandidates();
      this.refresh();
    }
  }

  /** 詳細設定の、カバー・表紙・帯などのページを選ぶ欄を作る */
  fillCandidates() {
    const n = this.sizes ? this.sizes.length : viewPageCount(this.app.pdfDocument);
    const view = this.roles.viewMap();
    const use = this.currentRoleUse();
    const plan = this.planWith({ coverIndex: this.coverChoice, backIndex: this.backChoice });
    const pageOption = (i, suffix = "") => {
      const opt = document.createElement("option");
      opt.value = String(i);
      const role = view.get(i);
      opt.textContent = t("bookbindin_007", i + 1, role ? `(${ROLE_LABEL[role]})` : "", suffix);
      return opt;
    };
    const fillCoverBack = (select, target, choice, resolved) => {
      select.textContent = "";
      const auto = document.createElement("option");
      auto.value = "";
      const candidates = [...view.entries()].filter(([, role]) => useOfRole(role, use) === target).length;
      auto.textContent =
        resolved === null || resolved === undefined
          ? t("bookbindin_008")
          : candidates
            ? t("bookbindin_009", resolved + 1)
            : t("bookbindin_010", resolved + 1, target === "cover" ? t("bookbindin_108") : t("bookbindin_109"));
      select.append(auto);
      for (let i = 0; i < n; i++) {
        select.append(pageOption(i));
      }
      select.value = choice === null || choice === undefined ? "" : String(choice);
      select.disabled = n === 0;
    };
    if ($("shBindCover")) {
      fillCoverBack($("shBindCover"), "cover", this.coverChoice, plan.cover);
    }
    if ($("shBindBack")) {
      fillCoverBack($("shBindBack"), "back", this.backChoice, plan.back);
    }
    for (const select of $("shBindRoleGrid").querySelectorAll("select.sh-select:not(.sh-multi-add)")) {
      const role = select.dataset.role;
      if (role === "cover" || role === "back") {
        continue;
      }
      select.textContent = "";
      const none = document.createElement("option");
      none.value = "";
      none.textContent = t("cmRoleNone");
      select.append(none);
      const pages = [...view.entries()].filter(([, r]) => r === role).map(([i]) => i).sort((a, b) => a - b);
      if (pages.length > 1) {
        const multi = document.createElement("option");
        multi.value = "multi";
        multi.textContent = t("bookbindin_011", pages.map(i => i + 1).join("、"), pages.length);
        select.append(multi);
      }
      for (let i = 0; i < n; i++) {
        select.append(pageOption(i));
      }
      select.value = pages.length > 1 ? "multi" : pages.length === 1 ? String(pages[0]) : "";
      select.disabled = n === 0;
    }
    for (const box of $("shBindRoleGrid").querySelectorAll(".sh-multi[data-role]")) {
      this.fillMulti(box.dataset.role, n, view, pageOption);
    }
  }

  /** 複数のページを選べる欄を作る */
  fillMulti(role, n, view, pageOption) {
    const ids = multiIds(role);
    const label = ROLE_LABEL[role];
    const pages = [...view.entries()].filter(([, r]) => r === role).map(([i]) => i).sort((a, b) => a - b);
    const items = $(ids.items);
    items.textContent = "";
    if (!pages.length) {
      const none = document.createElement("span");
      none.className = "sh-multi-none";
      none.textContent = t("cmRoleNone");
      items.append(none);
    }
    for (const i of pages) {
      const chip = document.createElement("span");
      chip.className = "sh-multi-item";
      chip.dataset.pageIndex = String(i);
      const text = document.createElement("span");
      text.textContent = t("cePageN", i + 1);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "sh-multi-del";
      del.textContent = "×";
      del.title = t("bookbindin_012", i + 1, label);
      del.setAttribute("aria-label", del.title);
      del.addEventListener("click", () => this.removeMulti(role, i));
      chip.append(text, del);
      items.append(chip);
    }
    const add = $(ids.add);
    add.textContent = "";
    const head = document.createElement("option");
    head.value = "";
    head.textContent = pages.length ? t("bookbindin_013") : t("bookbindin_014");
    add.append(head);
    for (let i = 0; i < n; i++) {
      if (!pages.includes(i)) {
        add.append(pageOption(i));
      }
    }
    add.value = "";
    add.disabled = n === 0;
  }

  addMulti(role, pageIndex) {
    const n = pageIndex + 1;
    if (this.coverChoice === pageIndex) {
      this.coverChoice = null;
    }
    if (this.backChoice === pageIndex) {
      this.backChoice = null;
    }
    this.roles.setMany([{ pages: [n], role }]).then(() => {
      this.toast.show(t("bookbindin_015", n, ROLE_LABEL[role]), { duration: 2500 });
    });
  }

  removeMulti(role, pageIndex) {
    const n = pageIndex + 1;
    this.roles.setMany([{ pages: [n], role: null }]).then(() => {
      this.toast.show(t("bookbindin_016", n, ROLE_LABEL[role]), { duration: 2500 });
    });
  }

  /** 詳細設定のカバーの表紙・裏表紙の欄を変えたとき: 選んだページが候補でなければ、そのページにその役割を付ける */
  onCoverBackChange(target) {
    const value = $(singleId(target)).value;
    const choice = value === "" ? null : Number(value);
    if (target === "cover") {
      this.coverChoice = choice;
    } else {
      this.backChoice = choice;
    }
    if (choice !== null) {
      const role = this.roles.viewMap().get(choice) || null;
      if (useOfRole(role, this.currentRoleUse()) !== target) {
        this.roles.set([choice + 1], target);
        return;
      }
    }
    this.fillCandidates();
    this.refresh();
  }

  /** 表紙・裏表紙・折り返し・しおりの欄を変えたとき: その役割のページを選んだページだけにする */
  onObiChange(role, value) {
    if (value === "multi") {
      return;
    }
    const current = this.roles.pages(role);
    const changes = [];
    const remove = current.filter(n => String(n - 1) !== value);
    if (remove.length) {
      changes.push({ pages: remove, role: null });
    }
    if (value !== "") {
      const n = Number(value) + 1;
      if (!current.includes(n)) {
        changes.push({ pages: [n], role });
        if (this.coverChoice === n - 1) {
          this.coverChoice = null;
        }
        if (this.backChoice === n - 1) {
          this.backChoice = null;
        }
      }
    }
    if (changes.length) {
      this.roles.setMany(changes).then(() => {
        const label = ROLE_LABEL[role];
        this.toast.show(value === "" ? t("bookbindin_017", label) : t("bookbindin_015", Number(value) + 1, label), { duration: 2500 });
      });
    }
  }

  /** 入力から計画を立てる(ページ番号は表示上の番号。削除したページは含めない) */
  currentPlan() {
    return this.planWith({ coverIndex: this.coverChoice, backIndex: this.backChoice, withBlank: true });
  }

  planWith({ coverIndex = null, backIndex = null, withBlank = false }) {
    const base = {
      numPages: this.sizes ? this.sizes.length : viewPageCount(this.app.pdfDocument),
      roles: this.roles.viewMap(),
      coverIndex,
      backIndex,
      roleUse: this.currentRoleUse(),
    };
    if (!withBlank) {
      return planBook(base);
    }
    const mode = this.getSettings().bindBlankPosition === "afterCover" ? "afterCover" : "beforeBack";
    const blank = { mode, extra: this.extraBlanks };
    if (this.blankAfter) {
      // 本に入らなくなったページの後ろの白紙は、既定の位置に戻す(何も言わない)
      const probe = planBook({ ...base, blank });
      if (!probe.error) {
        const inBook = new Set(probe.sequence.filter(x => x.kind === "page").map(x => x.pageIndex + 1));
        blank.mode = "custom";
        blank.after = this.blankAfter.filter(p => p === 0 || inBook.has(p)).slice(0, probe.blanks);
      }
    }
    return planBook({ ...base, blank });
  }

  fileNames() {
    const base = sanitizeFileName($("shBindBase").value || this.docSource.baseName());
    const suffix = sanitizeFileName($("shBindSuffix").value, t("settings_001")).replace(/^_?/, "_");
    const obiSuffix = sanitizeFileName($("shBindObiSuffix").value, t("settings_002")).replace(/^_?/, "_");
    return {
      book: `${base}${suffix}.pdf`,
      imposed: t("bookbindin_019", base, suffix),
      front: t("bind2_file_front", base, suffix),
      back: t("bind2_file_back", base, suffix),
      test: t("bind2_file_test", base, suffix),
      obi: `${base}${obiSuffix}.pdf`,
    };
  }

  /** 表示を最新にする */
  refresh() {
    if (!this.sizes || !this.dialog.open) {
      return;
    }
    const plan = this.currentPlan();
    this.plan = plan;
    const impose = $("shBindImpose").checked;
    const manual = this.manualDuplex();
    const pageItems = plan.sequence.filter(s => s.kind === "page");
    const sizeRef = this.radio("shBindSizeRef") || "mode";
    this.fillSizeRefPages();
    const refPage = Number($("shBindSizeRefPage").value);
    const ref = referenceSize(
      pageItems.map(s => this.sizes[s.pageIndex]),
      sizeRef,
      sizeRef === "page" && this.sizes[refPage] ? this.sizes[refPage] : null
    );
    this.ref = ref;
    const paper = resolvePaper($("shBindPaper").value, ref);
    this.paper = paper;
    const autoPaper = resolvePaper("auto", ref);
    $("shBindPaper").querySelector('option[value="auto"]').textContent = t("bind2_paper_auto", paperLabel(autoPaper.id));
    const paperName = paperLabel(paper.id) || paper.label;

    // ---- 詳細設定: 大きさ ----
    const scaleNote = $("shBindScaleNote");
    scaleNote.hidden = true;
    if (impose) {
      $("shBindPaperSize").textContent = `${paper.label}(${sizeLabelMm(paper)})`;
      $("shBindFinSize").textContent = sizeLabelMm(finishedSize(paper));
      if (Math.abs(paper.scale - 1) > 0.03) {
        scaleNote.hidden = false;
        scaleNote.textContent = t("bookbindin_021", sizeLabelMm(ref), Math.round(paper.scale * 100));
      }
    } else {
      $("shBindPaperSize").textContent = t("bookbindin_023");
      $("shBindFinSize").textContent = t("bookbindin_024", sizeLabelMm(ref));
    }
    $("shBindSrcSize").textContent = ref.mixed ? t("bookbindin_026", sizeLabelMm(ref)) : sizeLabelMm(ref);
    $("shBindSizeRefHelp").textContent = ref.mixed ? t("bind2_size_mixed", ref.kinds) : "";

    // ---- 行の出し入れ ----
    $("shBindPaper").disabled = !impose;
    $("shBindPrinterRow").hidden = !impose;
    $("shBindDuplexRow").hidden = !impose;
    $("shBindReverseRow").hidden = !manual;
    $("shBindSigRow").hidden = !impose;
    $("shBindFinishRow").hidden = !impose;
    $("shBindTest").hidden = !impose;
    const printOption = $("shBindQuality").querySelector('option[value="print"]');
    if (printOption) {
      printOption.disabled = !impose;
    }
    if (!impose && $("shBindQuality").value === "print") {
      $("shBindQuality").value = "normal";
    }
    $("shBindDpiRow").hidden = !impose || $("shBindQuality").value !== "print";
    const presentObiRoles = ACCESSORY_ROLES.filter(r => this.roles.pages(r).length);
    $("shBindUses").hidden = !presentObiRoles.length;
    for (const label of document.querySelectorAll(".sh-bind-uses label[data-role]")) {
      label.hidden = !presentObiRoles.includes(label.dataset.role);
    }
    this.updateAutoLabels(plan);

    // ---- 概要 ----
    if (plan.error) {
      $("shBindSummary").textContent = plan.error;
      $("shBindWarnings").hidden = true;
      this.setButtonsDisabled(true);
      $("shBindCancel").disabled = false;
      return;
    }
    const sigSheets = this.signatureSheets();
    const obiOutput = this.radio("shBindObiOutput") || "separate";
    let summary = impose
      ? t("bind2_sum_imposed", plan.N, plan.blanks, paperName, plan.N / 4)
      : t("bind2_sum_book", plan.N, plan.blanks);
    if (impose && sigSheets > 0 && signatureCount(plan.N, sigSheets) > 1) {
      summary += t("bind2_sum_sig", signatureCount(plan.N, sigSheets));
    }
    if (impose && manual) {
      summary += t("bind2_sum_manual");
    }
    if (plan.obi.length && obiOutput !== "none") {
      summary += obiOutput === "append" ? t("bind2_sum_obi_append", plan.obi.length) : t("bind2_sum_obi", plan.obi.length);
    }
    if (plan.omitted.length) {
      summary += t("bookbindin_038", plan.omitted.map(i => `${i + 1}`).join("、"));
    }
    $("shBindSummary").textContent = summary;

    // ---- 注意 ----
    const warnings = [...plan.warnings];
    if (ref.mixed) {
      warnings.push(t("bind2_warn_mixed", ref.kinds));
    }
    if (impose && Math.abs(paper.scale - 1) > 0.03) {
      warnings.push(t("bookbindin_041", Math.round(paper.scale * 100), paper.label));
    }
    const rasterEst = this.rasterizeChoice();
    if (impose && rasterEst) {
      const est = estimateRasterizedBytes(plan.N, paper, rasterEst.dpi);
      if (est > RASTER_SAFE_BYTES) {
        const size = est > 2 * RASTER_SAFE_BYTES ? t("bookbindin_042") : t("bookbindin_043", (est / 1024 ** 3).toFixed(1));
        const lighter = rasterEst.dpi > 150 ? t("bookbindin_044", (estimateRasterizedBytes(plan.N, paper, 150) / 1024 ** 3).toFixed(1)) : t("bookbindin_045");
        warnings.push(t("bookbindin_046", size, plan.N / 4, rasterEst.dpi, lighter));
      }
    }
    $("shBindWarnings").hidden = !warnings.length;
    $("shBindWarnings").textContent = warnings.join("\n");

    // ---- 0.19: 紙への収め方(余白ができるとき・はみ出すときだけ、最初の画面に出す) ----
    const cellW = paper.width / 2 - (this.gutterMm() * 72) / 25.4;
    const margin = fitMarginMm(ref.width, ref.height, cellW, paper.height);
    const clipped = this.fit !== "fit" && placeInCell(ref.width, ref.height, cellW, paper.height, this.fit).clip;
    const notes = [];
    if (this.fit === "fit" && margin.top >= 3) {
      notes.push(t("bind2_fit_note_tb", margin.top));
    }
    if (this.fit === "fit" && margin.side >= 3) {
      notes.push(t("bind2_fit_note_lr", margin.side));
    }
    if (clipped) {
      notes.push(t("bind2_fit_note_clip"));
    }
    $("shBindFitRow").hidden = !impose || (!notes.length && this.fit === "fit");
    $("shBindFitNote").textContent = notes.join(" ");

    // ---- 保存するファイル ----
    const names = this.fileNames();
    $("shBindNameBook").textContent = impose ? (manual ? `${names.front}、${names.back}` : names.imposed) : names.book;
    $("shBindNameObi").textContent = plan.obi.length && obiOutput === "separate" ? names.obi : t("bookbindin_051", names.obi);
    const files = impose ? (manual ? [names.front, names.back] : [names.imposed]) : [names.book];
    if (plan.obi.length && (obiOutput === "separate" || (manual && obiOutput === "append"))) {
      files.push(names.obi);
    }
    $("shBindFiles").textContent = t("bookbindin_052", files.join("、"));
    $("shBindPrintTargetRow").hidden = !(plan.obi.length && obiOutput === "separate");
    if ($("shBindPrintTargetRow").hidden) {
      $("shBindPrintTarget").value = "body";
    }
    this.setButtonsDisabled(this.busy);

    // ---- 白紙の道具 ----
    $("shBindBlankRemove").hidden = this.extraBlanks < 4;
    $("shBindBlankReset").hidden = !this.blankAfter;
    $("shBindDragHelp").hidden = !plan.blanks;

    // サムネイルの見張りは作り直す前にやめる(表紙の選択とプレビューの両方で使う)
    this.observer?.disconnect();
    this.renderCoverPick(plan);
    this.renderPreview(plan);
    const showSheets = impose && $("shBindShowSheets").checked;
    $("shBindSheetsWrap").hidden = !showSheets;
    if (showSheets) {
      this.renderSheets(plan, this.radio("shBindDuplex") || "short");
    }
    $("shBindSheetOpen").hidden = !impose;
    $("shBindSheetOpen").setAttribute("aria-expanded", String(impose && this.sheetView.open));
    $("shBindSheetView").hidden = !(impose && this.sheetView.open);
    if (impose && this.sheetView.open) {
      this.renderSheetView();
    }
  }

  /** 0.19: 本の position ページ目(1始まり)が載る紙の面を、紙の形で見せる */
  showSheetOf(position) {
    if (!this.plan || !$("shBindImpose").checked) {
      return;
    }
    const sheets = imposition(this.plan.N, this.radio("shBindDirection") || "ltr", { signatureSheets: this.signatureSheets() });
    const index = sheets.findIndex(sh => sh.front.includes(position) || sh.back.includes(position));
    if (index < 0) {
      return;
    }
    this.sheetView = { open: true, index, side: sheets[index].front.includes(position) ? "front" : "back" };
    this.refresh();
    $("shBindSheetView").scrollIntoView({ block: "nearest" });
  }

  /**
   * 0.19: 印刷する紙1面を、出力と同じ置き方(収め方・折り目側の余白・裏面の回転)で描く。
   * 紙のふち・折り目・切れる部分が分かるようにする。
   */
  renderSheetView() {
    const plan = this.plan;
    if (!plan || plan.error || !this.paper) {
      return;
    }
    const direction = this.radio("shBindDirection") || "ltr";
    const duplex = this.radio("shBindDuplex") || "short";
    const sheets = imposition(plan.N, direction, { signatureSheets: this.signatureSheets() });
    const view = this.sheetView;
    view.index = Math.max(0, Math.min(sheets.length - 1, view.index));
    this.setRadio("shBindSheetSide", view.side);
    $("shBindSheetPrev").disabled = view.index === 0;
    $("shBindSheetNext").disabled = view.index >= sheets.length - 1;
    const sheet = sheets[view.index];
    const sides = sheetSides(sheet, duplex);
    const back = view.side === "back";
    $("shBindSheetTitle").textContent = t("bind2_sheet_title", view.index + 1, sheets.length, back ? t("bookbindin_060") : t("bookbindin_059"));
    const W = this.paper.width;
    const H = this.paper.height;
    const gutter = (this.gutterMm() * 72) / 25.4;
    const stage = $("shBindSheetStage");
    stage.textContent = "";
    const paperEl = document.createElement("div");
    paperEl.className = "sh-bind2-paper";
    paperEl.style.aspectRatio = `${W} / ${H}`;
    const pct = (v, total) => `${(v / total) * 100}%`;
    const pair = back ? sides.back : sides.front;
    const rotate = back ? sides.backRotate : 0;
    const halfW = W / 2;
    const cellW = halfW - gutter;
    pair.forEach((pos, cellIndex) => {
      const cellX = cellIndex * halfW + (cellIndex === 0 ? 0 : gutter);
      const cell = document.createElement("div");
      cell.className = "sh-bind2-cell";
      Object.assign(cell.style, { left: pct(cellX, W), width: pct(cellW, W), top: "0", height: "100%" });
      const item = plan.sequence[pos - 1];
      if (item?.kind === "page") {
        const size = this.sizes[item.pageIndex];
        const place = placeInCell(size.width, size.height, cellW, H, this.fit);
        const img = document.createElement("div");
        img.className = "sh-bind2-cellpage";
        Object.assign(img.style, {
          left: pct(place.x, cellW),
          bottom: pct(place.y, H),
          width: pct(size.width * place.s, cellW),
          height: pct(size.height * place.s, H),
        });
        if (rotate) {
          img.style.transform = "rotate(180deg)";
        }
        this.bigThumbnail(item.pageIndex).then(url => { img.style.backgroundImage = `url(${url})`; }).catch(() => {});
        const label = document.createElement("span");
        label.className = "sh-bind2-celllabel";
        label.textContent = item.part === "cover" ? t("bind2_part_cover") : item.part === "back" ? t("bind2_part_back") : String(item.pageIndex + 1);
        cell.append(img, label);
      } else {
        const label = document.createElement("span");
        label.className = "sh-bind2-cellblank";
        label.textContent = t("bookbindin_054");
        cell.append(label);
      }
      paperEl.append(cell);
    });
    const fold = document.createElement("div");
    fold.className = "sh-bind2-fold";
    paperEl.append(fold);
    stage.append(paperEl);
    const notes = [t("bind2_sheet_note", this.paper.label)];
    if (rotate) {
      notes.push(t("bind2_sheet_note_rot"));
    }
    $("shBindSheetNote").textContent = notes.join(" ");
  }

  /** 紙の形で見るときの大きめの画像 */
  async bigThumbnail(pageIndex) {
    if (!this.bigCache.has(pageIndex)) {
      this.bigCache.set(pageIndex, this.renderPage(pageIndex, BIG_W).catch(e => {
        this.bigCache.delete(pageIndex);
        throw e;
      }));
    }
    return this.bigCache.get(pageIndex);
  }

  /** 大きさの基準の「ページ指定」の欄 */
  fillSizeRefPages() {
    const select = $("shBindSizeRefPage");
    const n = this.sizes.length;
    if (select.options.length !== n) {
      const keep = select.value;
      select.textContent = "";
      for (let i = 0; i < n; i++) {
        const o = document.createElement("option");
        o.value = String(i);
        o.textContent = t("bookbindin_053", i + 1, sizeLabelMm(this.sizes[i]));
        select.append(o);
      }
      select.value = keep && Number(keep) < n ? keep : "0";
    }
  }

  updateAutoLabels(plan) {
    for (const [id, resolved, choice] of [
      ["shBindCover", plan.cover, this.coverChoice],
      ["shBindBack", plan.back, this.backChoice],
    ]) {
      const auto = $(id)?.querySelector('option[value=""]');
      if (auto && choice === null && resolved !== null && resolved !== undefined && !auto.textContent.includes(t("cePageN", resolved + 1))) {
        auto.textContent = t("bookbindin_009", resolved + 1);
      }
    }
  }

  /**
   * 0.18: 表紙・裏表紙の候補が2つ以上あるとき(カラーのカバーとモノクロの表紙など)、サムネイルで選ぶ。
   * 選ばなかったページは印刷しない(役割は変えない)。
   */
  renderCoverPick(plan) {
    const box = $("shBindCoverPick");
    box.textContent = "";
    const view = this.roles.viewMap();
    const use = this.currentRoleUse();
    const groups = [];
    for (const [target, alt, title] of [
      ["cover", "obiFront", t("bind2_pick_cover")],
      ["back", "obiBack", t("bind2_pick_back")],
    ]) {
      const list = [...view.entries()]
        .filter(([, r]) => useOfRole(r, use) === target || r === alt)
        .map(([i]) => i)
        .sort((a, b) => a - b);
      const current = plan[target];
      if (current !== null && current !== undefined && !list.includes(current)) {
        list.unshift(current);
      }
      if (list.length >= 2) {
        groups.push({ target, title, list, current });
      }
    }
    box.hidden = !groups.length;
    for (const g of groups) {
      const group = document.createElement("div");
      group.className = "sh-bind2-pick";
      group.setAttribute("role", "group");
      const head = document.createElement("span");
      head.className = "sh-bind2-qlabel";
      head.textContent = g.title;
      head.id = `shBindPick-${g.target}`;
      group.setAttribute("aria-labelledby", head.id);
      const row = document.createElement("div");
      row.className = "sh-bind2-pick-row";
      for (const i of g.list) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sh-bind2-pick-btn";
        btn.setAttribute("aria-pressed", String(i === g.current));
        const thumb = document.createElement("span");
        thumb.className = "sh-bind-thumb";
        const size = this.sizes[i];
        thumb.style.aspectRatio = `${size.width} / ${size.height}`;
        this.fillThumb(thumb, i);
        const cap = document.createElement("span");
        const role = view.get(i);
        cap.textContent = role ? `${i + 1}・${ROLE_LABEL[role] || role}` : String(i + 1);
        btn.append(thumb, cap);
        btn.addEventListener("click", () => {
          if (g.target === "cover") {
            this.coverChoice = i;
          } else {
            this.backChoice = i;
          }
          this.fillCandidates();
          this.refresh();
        });
        row.append(btn);
      }
      group.append(head, row);
      box.append(group);
    }
    if (groups.length) {
      const note = document.createElement("p");
      note.className = "sh-bind-help";
      note.textContent = t("bind2_pick_note");
      box.append(note);
    }
  }

  /** サムネイルを入れる(まだなら、見えたときに作る) */
  fillThumb(thumb, pageIndex) {
    const cached = this.thumbCache.get(pageIndex);
    if (cached) {
      thumb.style.backgroundImage = `url(${cached})`;
      return;
    }
    thumb.dataset.pageIndex = String(pageIndex);
    if (!this.observer) {
      this.observer = new IntersectionObserver(entries => this.onThumbVisible(entries), { rootMargin: "200px" });
    }
    this.observer.observe(thumb);
  }

  /**
   * 0.18: できあがりを見開きで見せる(1ページ目は片側だけ、続きは2ページずつ、最後も片側だけ)。
   * 白紙はドラッグ(またはキーボードの左右の矢印)で動かせる。
   */
  renderPreview(plan) {
    const box = $("shBindPreview");
    box.textContent = "";
    const rtl = (this.radio("shBindDirection") || "ltr") === "rtl";
    box.classList.toggle("sh-rtl", rtl);
    const seq = plan.sequence;
    const spreads = [[0]];
    for (let i = 1; i < seq.length; i += 2) {
      spreads.push(i + 1 < seq.length ? [i, i + 1] : [i]);
    }
    const cell = i => {
      const item = seq[i];
      const el = document.createElement("div");
      el.className = `sh-bind-page${item.kind === "blank" ? " sh-blank" : ""}${item.part === "cover" || item.part === "back" ? " sh-cover" : ""}`;
      el.dataset.seq = String(i);
      const thumb = document.createElement("div");
      thumb.className = "sh-bind-thumb";
      const label = document.createElement("div");
      label.className = "sh-bind-label";
      if (item.kind === "page") {
        const size = this.sizes[item.pageIndex];
        thumb.style.aspectRatio = `${size.width} / ${size.height}`;
        this.fillThumb(thumb, item.pageIndex);
        const part = item.part === "cover" ? t("bind2_part_cover") : item.part === "back" ? t("bind2_part_back") : "";
        label.textContent = part ? `${part} ${item.pageIndex + 1}` : String(item.pageIndex + 1);
        el.title = t("bind2_page_title", i + 1, item.pageIndex + 1);
      } else {
        thumb.style.aspectRatio = `${this.ref.width} / ${this.ref.height}`;
        thumb.textContent = t("bookbindin_054");
        label.textContent = "⠿";
        el.draggable = true;
        el.tabIndex = 0;
        el.setAttribute("role", "button");
        el.setAttribute("aria-label", t("bind2_blank_aria", i + 1));
        el.title = t("bind2_blank_title");
      }
      el.append(thumb, label);
      return el;
    };
    const empty = () => {
      const el = document.createElement("div");
      el.className = "sh-bind-page sh-bind2-empty";
      return el;
    };
    spreads.forEach((pair, k) => {
      const spread = document.createElement("div");
      spread.className = "sh-bind2-spread";
      // 左へめくる本: 1ページ目は右側、見開きは [偶数, 奇数] 。右へめくる本は左右が逆
      let cells;
      if (pair.length === 2) {
        cells = rtl ? [cell(pair[1]), cell(pair[0])] : [cell(pair[0]), cell(pair[1])];
      } else if (k === 0) {
        cells = rtl ? [cell(pair[0]), empty()] : [empty(), cell(pair[0])];
      } else {
        cells = rtl ? [empty(), cell(pair[0])] : [cell(pair[0]), empty()];
      }
      spread.append(...cells);
      box.append(spread);
    });
  }

  /** プレビューの白紙のドラッグ・キーボード操作 */
  bindDrag(box) {
    const clear = () => {
      for (const el of box.querySelectorAll(".sh-drop-left, .sh-drop-right, .sh-dragging")) {
        el.classList.remove("sh-drop-left", "sh-drop-right", "sh-dragging");
      }
    };
    const rtl = () => box.classList.contains("sh-rtl");
    box.addEventListener("dragstart", e => {
      const el = e.target.closest?.(".sh-bind-page.sh-blank[data-seq]");
      if (!el || this.busy) {
        e.preventDefault();
        return;
      }
      this.dragFrom = Number(el.dataset.seq);
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "blank");
      el.classList.add("sh-dragging");
    });
    const target = e => {
      const el = e.target.closest?.(".sh-bind-page[data-seq]");
      if (!el) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      const left = e.clientX < rect.left + rect.width / 2;
      // 読む順で前に入れるか: 左へめくる本は左半分、右へめくる本は右半分
      return { el, seq: Number(el.dataset.seq), left, before: rtl() ? !left : left };
    };
    box.addEventListener("dragover", e => {
      if (this.dragFrom === null) {
        return;
      }
      const tg = target(e);
      if (!tg) {
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      for (const el of box.querySelectorAll(".sh-drop-left, .sh-drop-right")) {
        el.classList.remove("sh-drop-left", "sh-drop-right");
      }
      tg.el.classList.add(tg.left ? "sh-drop-left" : "sh-drop-right");
    });
    box.addEventListener("drop", e => {
      if (this.dragFrom === null) {
        return;
      }
      e.preventDefault();
      const tg = target(e);
      const from = this.dragFrom;
      this.dragFrom = null;
      clear();
      if (tg) {
        this.moveBlank(from, tg.seq, tg.before);
      }
    });
    box.addEventListener("dragend", () => {
      this.dragFrom = null;
      clear();
    });
    box.addEventListener("keydown", e => {
      const el = e.target.closest?.(".sh-bind-page.sh-blank[data-seq]");
      if (!el || (e.key !== "ArrowLeft" && e.key !== "ArrowRight") || this.busy) {
        return;
      }
      e.preventDefault();
      const from = Number(el.dataset.seq);
      const forward = (e.key === "ArrowRight") !== rtl();
      const to = from + (forward ? 1 : -1);
      if (to < 0 || to >= this.plan.sequence.length) {
        return;
      }
      this.moveBlank(from, to, !forward);
      box.querySelector(`.sh-bind-page[data-seq="${to}"]`)?.focus();
    });
  }

  /** 白紙(並びの from 番目)を、並びの target 番目の前(before)または後ろへ動かす */
  moveBlank(from, target, before) {
    if (!this.plan || from === target || this.plan.sequence[from]?.kind !== "blank") {
      return;
    }
    const seq = this.plan.sequence.slice();
    const [item] = seq.splice(from, 1);
    const at = target > from ? target - 1 : target;
    seq.splice(before ? at : at + 1, 0, item);
    this.blankAfter = blankPositions(seq);
    this.refresh();
  }

  async onThumbVisible(entries) {
    for (const entry of entries) {
      if (!entry.isIntersecting) {
        continue;
      }
      this.observer.unobserve(entry.target);
      const i = Number(entry.target.dataset.pageIndex);
      try {
        const url = await this.thumbnail(i);
        entry.target.style.backgroundImage = `url(${url})`;
      } catch {}
    }
  }

  async thumbnail(pageIndex) {
    if (this.thumbCache.has(pageIndex)) {
      return this.thumbCache.get(pageIndex);
    }
    const url = await this.renderPage(pageIndex, THUMB_W);
    this.thumbCache.set(pageIndex, url);
    return url;
  }

  /** ページを幅 width(CSS px)の画像にする */
  async renderPage(pageIndex, width) {
    const page = await this.app.pdfDocument.getPage(pageIndex + 1);
    const base = page.getViewport({ scale: 1 });
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const viewport = page.getViewport({ scale: (width * ratio) / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport, background: "#ffffff" }).promise;
    const url = canvas.toDataURL("image/jpeg", 0.85);
    canvas.width = canvas.height = 0;
    return url;
  }

  /** 紙ごとの表・裏の配置(詳細設定) */
  renderSheets(plan, duplex = "short") {
    const box = $("shBindSheets");
    box.textContent = "";
    const direction = this.radio("shBindDirection") || "ltr";
    const sig = this.signatureSheets();
    const multiSig = sig > 0 && signatureCount(plan.N, sig) > 1;
    for (const sheet of imposition(plan.N, direction, { signatureSheets: sig })) {
      const sides = sheetSides(sheet, duplex);
      const row = document.createElement("div");
      row.className = "sh-bind-sheet";
      const title = document.createElement("span");
      title.className = "sh-bind-sheet-no";
      title.textContent = multiSig ? t("bind2_sheet_sig", sheet.signature, sheet.sheetInSignature) : t("bookbindin_058", sheet.sheet);
      row.append(title);
      for (const [side, pair, rotate] of [
        [t("bookbindin_059"), sides.front, 0],
        [t("bookbindin_060"), sides.back, sides.backRotate],
      ]) {
        const s = document.createElement("span");
        s.className = "sh-bind-side";
        const label = document.createElement("span");
        label.className = "sh-bind-side-label";
        label.textContent = rotate ? t("bookbindin_061", side) : side;
        const pages = document.createElement("span");
        pages.className = "sh-bind-pair";
        for (const pos of pair) {
          const item = plan.sequence[pos - 1];
          const p = document.createElement("span");
          p.className = `sh-bind-mini${item.kind === "blank" ? " sh-blank" : ""}`;
          p.textContent = item.kind === "blank" ? t("bookbindin_054") : String(item.pageIndex + 1);
          p.title = t("bookbindin_057", pos);
          pages.append(p);
        }
        s.append(label, pages);
        row.append(s);
      }
      box.append(row);
    }
  }

  /** 保存の直前にクリックを待つ(保存先を選ぶ画面は、押した直後しか出せないため) */
  askSaveConfirm(fileName = "") {
    $("shBindSaveAskText").textContent = t("bookbindin_062", fileName ? `(${fileName})` : "");
    $("shBindSaveAsk").hidden = false;
    $("shBindSaveAskOk").focus();
    return new Promise(resolve => {
      this.saveAskResolve = resolve;
    });
  }

  hideSaveAsk() {
    $("shBindSaveAsk").hidden = true;
    this.saveAskResolve = null;
  }

  hideBackStep() {
    $("shBindBackStep").hidden = true;
    this.pendingBack = null;
  }

  /**
   * 出力。
   * @param {"save"|"print"} action
   * @param {{test?:boolean}} [opts] test: 1枚目の表と裏だけを印刷する
   */
  async run(action = "save", { test = false } = {}) {
    if (this.busy || !this.plan || this.plan.error || !this.getSettings().bindingEnabled) {
      return;
    }
    const app = this.app;
    const doc = app.pdfDocument;
    if (!this.dialog.open || this.sizesDoc !== doc) { return; }
    const generation = this.generation;
    const current = () => this.generation === generation && app.pdfDocument === doc && this.dialog.open;
    const plan = this.plan;
    if (action === "print" && this.docSource.passwordDocs.has(doc) && (doc.annotationStorage?.size || 0) > 0) {
      this.toast.show(t("bookbindin_063"), { kind: "error", duration: 12000 });
      return;
    }
    const impose = $("shBindImpose").checked;
    const manual = this.manualDuplex();
    const duplex = this.radio("shBindDuplex") || "short";
    const obiOutput = this.radio("shBindObiOutput") || "separate";
    const direction = this.radio("shBindDirection") || "ltr";
    const names = this.fileNames();
    if (test) {
      names.imposed = names.test;
    }
    const rasterize = this.rasterizeChoice();
    const signatureSheets = this.signatureSheets();
    this.hideBackStep();
    this.busy = true;
    this.setButtonsDisabled(true);
    const progress = msg => { if (current()) { $("shBindProgress").textContent = msg; } };
    const toSource = i => sourceIndex(doc, i + 1);
    const sourcePlan = {
      ...plan,
      sequence: plan.sequence.map(item => (item.kind === "page" ? { ...item, pageIndex: toSource(item.pageIndex) } : item)),
      obi: plan.obi.map(toSource),
    };
    try {
      const files = await buildBookbindingFiles({
        doc,
        plan: sourcePlan,
        refSize: this.ref,
        impose,
        direction,
        paper: this.paper,
        duplex,
        obiOutput,
        fileNames: names,
        progress,
        rasterize,
        includeEdits: !this.docSource.passwordDocs.has(doc),
        signatureSheets,
        manualDuplex: manual,
        reverseBacks: manual && $("shBindReverseBacks").checked,
        foldMarks: impose && $("shBindFoldMarks").checked,
        gutterMm: impose ? this.gutterMm() : 0,
        fit: this.fit,
        onlyFirstSheet: test,
      });
      if (!current() || !this.getSettings().bindingEnabled) { return; }
      if (action === "print") {
        const accessory = !test && $("shBindPrintTarget").value === "accessory";
        if (!accessory && manual) {
          const front = files.find(f => f.kind === "imposed-front");
          const back = files.find(f => f.kind === "imposed-back");
          if (!front || !back) { throw new Error(t("bookbindin_065")); }
          progress(t("bookbindin_067"));
          await this.printBytes(front.bytes);
          if (!current()) { return; }
          progress("");
          this.pendingBack = back.bytes;
          $("shBindBackStep").hidden = false;
          $("shBindBackPrint").focus();
          return;
        }
        const file = files.find(f => (accessory ? f.kind === "obi" : f.kind !== "obi"));
        if (!file) { throw new Error(accessory ? t("bookbindin_064") : t("bookbindin_065")); }
        if (file.bytes.length > RASTER_SAFE_BYTES) { throw new Error(t("bookbindin_066")); }
        progress(t("bookbindin_067"));
        await this.printBytes(file.bytes);
        if (!current()) { return; }
        progress(test ? t("bind2_test_done") : t("bookbindin_068"));
        return;
      }
      const tooBig = files.filter(f => f.bytes.length > RASTER_SAFE_BYTES);
      if (tooBig.length) {
        progress("");
        const over = tooBig.map(f => t("bookbindin_069", f.fileName, (f.bytes.length / 1024 ** 3).toFixed(1))).join(t("bookbindin_070"));
        this.toast.show(t("bookbindin_071", over), { kind: "error", duration: 12000 });
        return;
      }
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        const ok = await this.askSaveConfirm(files[0]?.fileName);
        if (!current()) { return; }
        if (!ok) {
          progress("");
          this.toast.show(t("bookbindin_072"));
          return;
        }
      }
      if (!current() || !this.getSettings().bindingEnabled) { return; }
      progress(t("bookbindin_073"));
      const res = await saveFiles(files.map(f => ({ blob: new Blob([f.bytes], { type: "application/pdf" }), fileName: f.fileName })));
      if (!current()) { return; }
      if (!res.ok) {
        progress("");
        if (res.canceled) {
          this.toast.show(res.saved.length ? t("bookbindin_074") : t("bookbindin_072"));
          return;
        }
        throw new Error(res.error || t("options_310"));
      }
      const saved = files.map((f, i) => ({ ...f, fileName: res.saved[i]?.fileName || f.fileName, id: res.saved[i]?.id }));
      this.showResult(saved, { impose, manual, duplex, plan, rasterize, obiOutput, signatureSheets });
    } catch (e) {
      if (!current()) { return; }
      console.error(e);
      progress("");
      this.toast.show(t("bookbindin_075", e.message || e), { kind: "error", duration: 10000 });
    } finally {
      if (this.generation === generation) {
        this.busy = false;
        this.setButtonsDisabled(false);
        $("shBindTest").hidden = !$("shBindImpose").checked;
      }
    }
  }

  /** 作成済み PDF を、通常の印刷と同じ Chrome の経路へ渡す */
  printBytes(bytes) { return printWithChrome(bytes); }

  showResult(saved, { impose, manual, duplex, plan, rasterize, obiOutput, signatureSheets }) {
    $("shBindMain").hidden = true;
    $("shBindResult").hidden = false;
    const list = $("shBindResultFiles");
    list.textContent = "";
    for (const f of saved) {
      const li = document.createElement("li");
      const what =
        f.kind === "imposed"
          ? t("bookbindin_076", this.paper.label, plan.N / 4, plan.N / 2)
          : f.kind === "imposed-front"
            ? t("bind2_res_front", this.paper.label, plan.N / 4)
            : f.kind === "imposed-back"
              ? t("bind2_res_back", this.paper.label, plan.N / 4)
              : f.kind === "book"
                ? t("bookbindin_077", plan.N, plan.blanks)
                : t("bookbindin_078", f.pages);
      li.textContent = `${f.fileName} — ${what}`;
      if (f.id !== undefined) {
        const open = document.createElement("button");
        open.type = "button";
        open.className = "sh-btn sh-btn-small sh-btn-text";
        open.textContent = t("main_018");
        open.addEventListener("click", () => chrome.downloads.show(f.id));
        li.append(" ", open);
      }
      list.append(li);
    }
    const guide = $("shBindGuide");
    guide.textContent = "";
    const add = (text, cls) => {
      const p = document.createElement("li");
      p.textContent = text;
      if (cls) {
        p.className = cls;
      }
      guide.append(p);
    };
    const sigs = signatureSheets > 0 ? signatureCount(plan.N, signatureSheets) : 1;
    if (impose) {
      $("shBindGuideTitle").textContent = t("bookbindin_079");
      if (manual) {
        add(t("bind2_g_front", this.paper.label));
        add(t("bind2_g_flip"));
        add(t("bind2_g_back"));
      } else {
        add(t("bind2_g_print", this.paper.label, duplex === "long" ? t("bookbindin_111") : t("bookbindin_112")));
      }
      add(sigs > 1 ? t("bind2_g_fold_sig", signatureSheets, sigs) : t("bind2_g_fold"));
      add(t("bind2_g_test"), "sh-note");
    } else {
      $("shBindGuideTitle").textContent = t("bookbindin_086");
      add(t("bookbindin_087"));
      add(t("bookbindin_088", plan.N));
    }
    if (obiOutput === "append" && plan.obi.length && !manual) {
      add(t("bookbindin_089", plan.obi.length), "sh-note");
      if (impose) {
        add(t("bookbindin_090"), "sh-note");
      }
    }
    if (rasterize) {
      add(t("bookbindin_091", impose ? t("bookbindin_113") : t("pageedit_011"), rasterize.dpi), "sh-note");
    }
    $("shBindResultClose").focus();
  }
}
