import { createIcon } from "../icons.js";
import { t } from "../../common/i18n.js";

const icons = {
  convert: "file-pdf", organize: "list-alt", merge: "layers", split: "scan-split", crop: "present",
  resize: "present", nup: "view-spread", overlay: "layers", compress: "speed", watermark: "text-fields",
  stamp: "list-alt", metadata: "info", bookmarks: "list-alt", grayscale: "image", "remove-blank": "delete",
  flatten: "layers", "remove-annots": "delete", sanitize: "info", protect: "info", unlock: "info", repair: "speed",
  region: "present", collection: "collect", ocr: "text-cursor", compare: "view-spread",
  redact: "ink-highlighter", sign: "gesture", annotate: "text-fields", forms: "text-fields", "form-designer": "text-fields",
};

// 統合したツールを、以前の個別ツールの名前や形式名でも探せるようにする。
const keywords = {
  convert: "word docx excel xlsx powerpoint pptx jpg jpeg png image txt text markdown md epub cbz html pdf/a pdfa camera " + t("kit_kw_convert"),
  organize: t("kit_kw_organize"),
  stamp: "bates " + t("kit_kw_stamp"),
};

/**
 * 0.20: やりたいことで分けた分類。モジュール側の category は使わず、ここで id から決める
 * (分類を1か所で見渡せるように)。ここに無いツールは「その他」に入る。
 */
const GROUPS = [
  { id: "pages", tools: ["organize", "merge", "split", "crop", "resize", "nup", "remove-blank"] },
  { id: "convert", tools: ["convert", "ocr"] },
  { id: "add", tools: ["annotate", "forms", "form-designer", "sign", "stamp", "watermark", "overlay", "bookmarks"] },
  { id: "fix", tools: ["compress", "grayscale", "flatten", "remove-annots", "repair"] },
  { id: "protect", tools: ["protect", "unlock", "redact", "sanitize", "metadata"] },
  { id: "read", tools: ["compare", "summarize", "translate-ja", "translate-en"] },
  { id: "collect", tools: ["region", "collection"] },
];
/** よく使うもの(一覧のいちばん上に、短い名前で並べる) */
const FAVORITES = ["convert", "organize", "merge", "split", "compress", "ocr"];
const groupOf = id => GROUPS.find(g => g.tools.includes(id))?.id || "other";
const groupName = id => t(`cat2_${id}`);
/** 一覧に出す短い説明(無ければツールの説明のまま) */
const shortDescription = tool => {
  const key = `cat2_d_${tool.id.replace(/-/g, "_")}`;
  const text = t(key);
  return text && text !== key ? text : tool.description;
};

export class ToolHome {
  constructor({ onError, openCollection, openViewerTool }) {
    this.onError = onError;
    this.tools = [
      { id: "region", title: t("regioncapt_012"), description: t("toolhome_001"), category: t("kitcat_collect"), run: () => openViewerTool("region") },
      { id: "collection", title: t("ceTitle"), description: t("toolhome_003"), category: t("kitcat_collect"), run: openCollection },
      { id: "annotate", title: t("toolhome_004"), description: t("toolhome_005"), category: t("kitcat_edit"), run: () => openViewerTool("annotate") },
      { id: "forms", title: t("toolhome_006"), description: t("toolhome_007"), category: t("kitcat_edit"), run: () => openViewerTool("forms") },
    ];
  }

  initialize() {
    this.ready ||= this.load().then(() => this.catalog(document.getElementById("shHomeCatalog")));
    return this.ready;
  }

  async load() {
    const groups = await Promise.allSettled([
      import("./convert-hub.js").then(m => [m.CONVERT_TOOLS, m.runConvertTool]),
      import("./page-organizer.js").then(m => [m.ORGANIZE_TOOLS, m.runOrganizeTool]),
      import("./pdf-tools-layout.js").then(m => [m.LAYOUT_TOOLS, m.runLayoutTool]),
      import("./pdf-tools-content.js").then(m => [m.CONTENT_TOOLS, m.runContentTool]),
      import("./review-tools.js").then(m => [m.REVIEW_TOOLS, m.runReviewTool]),
      import("./form-designer.js").then(m => [m.FORM_TOOLS, m.runFormTool]),
      import("./document-tools.js").then(m => [m.DOCUMENT_TOOLS, m.runDocumentTool]),
      // 端末内 AI の確認は環境によって返事が来ないことがあるため、待つのは 3 秒まで(一覧全体を止めない)
      import("./local-language.js").then(async m => [await Promise.race([
        m.availableLanguageTools(), new Promise(resolve => setTimeout(() => resolve([]), 3000)),
      ]), m.runLanguageTool]),
    ]);
    for (const group of groups) {
      if (group.status === "rejected") { this.onError(t("toolhome_008") + group.reason.message + "）"); continue; }
      const [items, run] = group.value;
      this.tools.push(...items.map(item => ({ ...item, run: () => run(item.id) })));
    }
    // 0.20: 分類の順、分類の中は GROUPS に書いた順に並べる
    const position = id => {
      const g = GROUPS.findIndex(group => group.tools.includes(id));
      return g < 0 ? 1e6 : g * 100 + GROUPS[g].tools.indexOf(id);
    };
    this.tools.sort((a, b) => position(a.id) - position(b.id));
  }

  /**
   * 0.20: ツールの一覧。いちばん上に「よく使う」、その下に分類ごとの見出しとカードを並べる。
   * 検索・分類の絞り込みでは、合うカードと、合うカードがある分類だけを出す。
   */
  catalog(host, dialog = null) {
    const opener = dialog ? null : host.parentElement?.querySelector(".sh-home-open");
    host.textContent = "";
    if (opener) {
      host.append(opener);
    }
    const el = (tag, attrs = {}, ...children) => {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "text") node.textContent = v; else node.setAttribute(k, v);
      }
      node.append(...children);
      return node;
    };
    const input = el("input", { type: "search", "aria-label": t("cat2_search"), placeholder: t("cat2_search") });
    const head = el("div", { class: "sh-tools-head" }, el("h2", { text: t("cat2_title") }), input);
    const intro = el("p", { class: "sh-tools-intro", text: t("cat2_intro", String(this.tools.length)) });
    const run = async tool => {
      dialog?.close();
      try { await tool.run(); } catch (e) { this.onError(e.message || String(e)); }
    };
    // よく使う
    const favs = el("div", { class: "sh-tools-favs", role: "group", "aria-label": t("cat2_fav") }, el("span", { class: "sh-tools-favs-label", text: t("cat2_fav") }));
    for (const id of FAVORITES) {
      const tool = this.tools.find(x => x.id === id);
      if (!tool) continue;
      const b = el("button", { type: "button", class: "sh-tools-fav" }, createIcon(icons[tool.id] || "file-pdf"), el("span", { text: tool.title }));
      b.onclick = () => run(tool);
      favs.append(b);
    }
    // 分類の絞り込み
    const present = [...new Set(this.tools.map(tool => groupOf(tool.id)))];
    const order = [...GROUPS.map(g => g.id), "other"].filter(id => present.includes(id));
    const filters = el("div", { class: "sh-tools-filters", role: "group", "aria-label": t("cat2_filter") });
    let selected = "all";
    // 分類ごとの見出しとカード
    const body = el("div", { class: "sh-tools-sections" });
    const sections = new Map();
    order.forEach((gid, gi) => {
      const grid = el("div", { class: "sh-tools-grid" });
      const section = el("section", { class: "sh-tools-sec", "data-group": gid },
        el("h3", {}, el("span", { text: groupName(gid) }), el("small", { text: t(`cat2_${gid}_d`) })), grid);
      section.style.setProperty("--tool-hue", String([164, 218, 32, 275, 347, 196, 140, 0][gi % 8]));
      sections.set(gid, { section, grid });
      body.append(section);
    });
    const normalize = text => text.normalize("NFKC").toLowerCase();
    for (const tool of this.tools) {
      const gid = groupOf(tool.id);
      const card = el("button", { type: "button", "data-tool": tool.id });
      card.dataset.search = normalize([tool.title, tool.title.replace(/→/g, " "), tool.description, shortDescription(tool), groupName(gid), tool.id, tool.keywords || "", keywords[tool.id] || ""].join(" "));
      const icon = el("span", { class: "sh-tool-icon" }, createIcon(icons[tool.id] || "file-pdf"));
      card.append(icon, el("span", {}, el("strong", { text: tool.title }), el("small", { text: shortDescription(tool) })));
      card.onclick = () => run(tool);
      sections.get(gid).grid.append(card);
    }
    const none = el("p", { class: "sh-tools-none", role: "status", text: t("cat2_none") });
    const draw = () => {
      const words = normalize(input.value.trim()).split(/\s+/).filter(Boolean);
      let matches = 0;
      for (const [gid, { section, grid }] of sections) {
        let shown = 0;
        for (const card of grid.children) {
          card.hidden = !(selected === "all" || selected === gid) || !words.every(w => card.dataset.search.includes(w));
          if (!card.hidden) shown++;
        }
        section.hidden = !shown;
        matches += shown;
      }
      for (const b of filters.children) b.setAttribute("aria-pressed", String(b.dataset.group === selected));
      favs.hidden = selected !== "all" || words.length > 0;
      none.hidden = matches > 0;
    };
    for (const gid of ["all", ...order]) {
      const b = el("button", { type: "button", "data-group": gid, text: gid === "all" ? t("cat2_all") : groupName(gid) });
      b.onclick = () => { selected = gid; draw(); };
      filters.append(b);
    }
    host.append(head, intro, favs, filters, body, none);
    input.oninput = draw;
    draw();
  }

  async open() {
    await this.initialize();
    if (document.getElementById("shToolCatalogDialog")) { return; }
    const d = document.createElement("dialog");
    d.id = "shToolCatalogDialog";
    d.className = "sh-tools-dialog";
    d.setAttribute("aria-label", t("toolhome_011"));
    const close = document.createElement("button");
    close.type = "button"; close.className = "sh-btn"; close.textContent = t("ceClose"); close.onclick = () => d.close();
    const host = document.createElement("section");
    this.catalog(host, d);
    host.querySelector(".sh-tools-head").append(close);
    d.append(host);
    d.addEventListener("close", () => d.remove(), { once: true });
    document.body.append(d);
    d.showModal();
  }
}
