import { addCollectedClip } from "../../common/db.js";
import { sanitizeFileName, saveBlobAs } from "../../common/files.js";
import { renderSpreadPng } from "../spread-image.js";
import { renderPagePng } from "../image-export.js";
import { loadPdfFromBytes } from "../page-export.js";
import { t } from "../../common/i18n.js";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// All edits use page-relative coordinates, including after scrolling or zooming.
function adjustRegion(box, edge, dx, dy, minWidth, minHeight) {
  if (edge === "move") {
    return { ...box, x: clamp(box.x + dx, 0, 1 - box.w), y: clamp(box.y + dy, 0, 1 - box.h) };
  }
  let left = box.x, top = box.y, right = left + box.w, bottom = top + box.h;
  if (edge.includes("w")) left = clamp(left + dx, 0, right - minWidth);
  if (edge.includes("e")) right = clamp(right + dx, left + minWidth, 1);
  if (edge.includes("n")) top = clamp(top + dy, 0, bottom - minHeight);
  if (edge.includes("s")) bottom = clamp(bottom + dy, top + minHeight, 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// Use displayed page rectangles so right-bound spreads and different page sizes
// share the same geometry for pointer selection and export.
function measurePages(elements) {
  const pages = elements.map(el => {
    const rect = el.getBoundingClientRect();
    return { number: Number(el.dataset.pageNumber), x: rect.left + el.clientLeft,
      y: rect.top + el.clientTop, w: el.clientWidth, h: el.clientHeight };
  });
  const left = Math.min(...pages.map(p => p.x)), top = Math.min(...pages.map(p => p.y));
  const width = Math.max(...pages.map(p => p.x + p.w)) - left;
  const height = Math.max(...pages.map(p => p.y + p.h)) - top;
  return { left, top, width, height, pages };
}

/**
 * 範囲 [0, length] のうち、どのページにも重ならない帯(ページの間の隙間など)を返す。
 * ranges はページの占める範囲(範囲の始まりからの距離)。
 */
function uncovered(length, ranges) {
  const sorted = ranges.map(([a, b]) => [Math.max(0, a), Math.min(length, b)]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  const gaps = [];
  let at = 0;
  for (const [a, b] of sorted) {
    if (a > at) gaps.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < length) gaps.push([at, length]);
  return gaps;
}

/** 位置 c から、それより手前にある隙間の分を引く */
function squeeze(c, gaps) {
  let out = c;
  for (const [a, b] of gaps) out -= Math.max(0, Math.min(c, b) - a);
  return out;
}

/**
 * 選んだ範囲に入るページの部分。0.19.1: ページの間の隙間(画面の背景)は画像に入れず、ページどうしを詰めて並べる。
 * 縮小表示では画面上の数 px の隙間が、画像では大きな余白になってしまうため。
 */
function selectedParts(layout, region) {
  const x = layout.left + region.x * layout.width, y = layout.top + region.y * layout.height;
  const w = region.w * layout.width, h = region.h * layout.height;
  const raw = [];
  for (const page of layout.pages) {
    const left = Math.max(x, page.x), top = Math.max(y, page.y);
    const width = Math.min(x + w, page.x + page.w) - left;
    const height = Math.min(y + h, page.y + page.h) - top;
    if (width <= 0 || height <= 0) continue;
    raw.push({ number: page.number, sx: left - x, sy: top - y, sw: width, sh: height,
      region: { x: (left-page.x)/page.w, y: (top-page.y)/page.h, w: width/page.w, h: height/page.h } });
  }
  const gx = uncovered(w, raw.map(p => [p.sx, p.sx + p.sw]));
  const gy = uncovered(h, raw.map(p => [p.sy, p.sy + p.sh]));
  const W = Math.max(1e-6, squeeze(w, gx)), H = Math.max(1e-6, squeeze(h, gy));
  return raw.map(p => ({ number: p.number, x: squeeze(p.sx, gx) / W, y: squeeze(p.sy, gy) / H, w: p.sw / W, h: p.sh / H, region: p.region }));
}
export class RegionCapture {
  constructor({ app, collection, docSource, pageCopy, getSettings }) {
    Object.assign(this, { app, collection, docSource, pageCopy, getSettings });
    for (const event of ["pagesdestroy", "pagesedited", "rotationchanging", "spreadmodechanged", "scrollmodechanged"]) {
      app.eventBus.on(event, () => this.close());
    }
  }

  close() {
    this.observer?.disconnect();
    this.abort?.abort();
    this.layer?.remove();
    this.bar?.remove();
    this.layer = null;
  }

  async start(number = this.app.page) {
    this.close();
    const doc = this.app.pdfDocument;
    const view = this.app.pdfViewer.getPageView(number - 1);
    if (!doc || !view) { return; }
    const viewer = this.app.pdfViewer;
    if (!viewer._getVisiblePages().ids.has(number)) {
      this.app.page = number;
    }
    const rotation = viewer.pagesRotation;
    const baseName = sanitizeFileName(this.docSource.baseName());
    const pageElements = new Set([view.div]);
    let first = number, last = number;
    const includePages = () => {
      const visible = viewer._getVisiblePages().ids;
      if (!visible.size) return;
      first = Math.min(first, Math.max(1, Math.min(...visible) - 1));
      last = Math.max(last, Math.min(viewer.pagesCount, Math.max(...visible) + 1));
      for (let pageNumber = first; pageNumber <= last; pageNumber++) {
        const page = viewer.getPageView(pageNumber - 1)?.div;
        if (!page?.isConnected || pageElements.has(page)) continue;
        pageElements.add(page);
      }
    };
    includePages();
    const group = view.div.parentElement;
    if (viewer.spreadMode && group?.classList.contains("spread")) {
      for (const page of group.querySelectorAll(":scope > .page[data-page-number]")) pageElements.add(page);
    }
    const elements = [...pageElements];
    const layer = document.createElement("div");
    this.layer = layer;
    layer.className = "sh-region-layer";
    const rect = document.createElement("div");
    rect.className = "sh-region-rect";
    rect.hidden = true;
    rect.tabIndex = 0;
    rect.setAttribute("role", "group");
    rect.setAttribute("aria-label", t("regioncapt_001"));
    const handles = { n:t("regioncapt_002"), s:t("regioncapt_003"), e:t("regioncapt_004"), w:t("regioncapt_005"), nw:t("regioncapt_006"), ne:t("regioncapt_007"), sw:t("regioncapt_008"), se:t("regioncapt_009") };
    for (const [edge, label] of Object.entries(handles)) {
      const handle = document.createElement("span");
      handle.className = "sh-region-handle";
      handle.dataset.edge = edge;
      handle.tabIndex = 0;
      handle.setAttribute("role", "group");
      handle.setAttribute("aria-label", label + t("regioncapt_010"));
      handle.title = label + t("regioncapt_011");
      rect.append(handle);
    }
    layer.append(rect);
    // PDF.js は拡大・初回描画の際にページ要素の子を再作成する。
    // 選択面はスクロールする親に置き、そのページの内側へ追従させる。
    const container = this.app.pdfViewer.container;
    container.append(layer);
    const align = () => {
      const { left, top, width, height } = measurePages(elements);
      const c = container.getBoundingClientRect();
      Object.assign(layer.style, {
        position: "fixed", inset: "auto", left: left + "px", top: top + "px", width: width + "px", height: height + "px",
        clipPath: "inset(" + [Math.max(0, c.top - top), Math.max(0, left + width - c.right),
          Math.max(0, top + height - c.bottom), Math.max(0, c.left - left)].map(n => n + "px").join(" ") + ")",
      });
    };
    this.observer = new ResizeObserver(align);
    for (const el of elements) this.observer.observe(el);
    this.observer.observe(container);
    align();
    const bar = document.createElement("div");
    this.bar = bar;
    bar.className = "sh-region-bar";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", t("regioncapt_012"));
    bar.innerHTML = t("regioncapt_013");
    const status = bar.querySelector("[role=status]");
    const drawHint = elements.length > 1
      ? t("regioncapt_014")
      : status.textContent;
    status.textContent = drawHint;
    document.body.append(bar);
    const actions = [...bar.querySelectorAll("button[disabled]")];
    const enable = value => { for (const button of actions) { button.disabled = !value; } };
    const controller = this.abort = new AbortController();
    this.app.eventBus.on("updateviewarea", align, { signal: controller.signal });
    const live = () => this.layer === layer && this.app.pdfDocument === doc && layer.isConnected;
    let drag, region, prepared, preparedLayout, running = false;
    const hint = t("regioncapt_015");
    const point = e => {
      const r = layer.getBoundingClientRect();
      return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
    };
    const paint = next => {
      region = next;
      prepared = null;
      rect.hidden = !region;
      if (!region) return;
      Object.assign(rect.style, { left: region.x * 100 + "%", top: region.y * 100 + "%", width: region.w * 100 + "%", height: region.h * 100 + "%" });
    };
    const adjust = (box, edge, dx, dy) => adjustRegion(box, edge, dx, dy,
      Math.min(box.w, 3 / layer.clientWidth), Math.min(box.h, 3 / layer.clientHeight));
    const update = e => {
      drag.position = { clientX: e.clientX, clientY: e.clientY };
      const p = point(e), a = drag.anchor;
      if (drag.mode === "draw") {
        paint({ x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(a.x - p.x), h: Math.abs(a.y - p.y) });
      } else {
        paint(adjust(drag.before, drag.mode, p.x - a.x, p.y - a.y));
      }
    };
    layer.addEventListener("wheel", e => {
      if (e.ctrlKey || e.metaKey || e.defaultPrevented) return;
      // The fixed selection surface does not inherit the viewer's scroll behavior.
      e.preventDefault();
      const xUnit = e.deltaMode === 2 ? container.clientWidth : e.deltaMode === 1 ? 16 : 1;
      const yUnit = e.deltaMode === 2 ? container.clientHeight : e.deltaMode === 1 ? 16 : 1;
      container.scrollBy({ left: e.deltaX * xUnit, top: e.deltaY * yUnit, behavior: "instant" });
    }, { passive: false, signal: controller.signal });
    container.addEventListener("scroll", () => {
      if (!running) {
        const before = measurePages(elements);
        includePages();
        if (pageElements.size !== elements.length) {
          for (const page of pageElements) {
            if (elements.includes(page)) continue;
            elements.push(page);
            this.observer.observe(page);
          }
          const after = measurePages(elements);
          const rebase = box => box && {
            x: (before.left - after.left + box.x * before.width) / after.width,
            y: (before.top - after.top + box.y * before.height) / after.height,
            w: box.w * before.width / after.width,
            h: box.h * before.height / after.height,
          };
          if (drag) {
            drag.anchor = rebase(drag.anchor);
            drag.before = rebase(drag.before);
          } else if (region) {
            paint(rebase(region));
          }
        }
      }
      align();
      if (drag?.position) update(drag.position);
    }, { passive: true, signal: controller.signal });
    layer.onpointerdown = e => {
      if (running || drag || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const mode = e.target.dataset.edge || (rect.contains(e.target) ? "move" : "draw");
      drag = { id: e.pointerId, mode, anchor: point(e), before: region };
      layer.setPointerCapture(e.pointerId);
      layer.style.cursor = getComputedStyle(e.target).cursor;
      enable(false);
      update(e);
    };
    layer.onpointermove = e => { if (e.pointerId === drag?.id) update(e); };
    const finish = (e, cancel) => {
      if (e.pointerId !== drag?.id) return;
      if (!cancel) update(e);
      if (cancel || (drag.mode === "draw" && (region.w * layer.clientWidth < 3 || region.h * layer.clientHeight < 3))) paint(drag.before);
      drag = null;
      layer.style.cursor = "";
      enable(!!region);
      status.textContent = region ? hint : drawHint;
      if (region) bar.querySelector("[data-op=copy]").focus({ preventScroll: true });
    };
    layer.onpointerup = e => finish(e, false);
    layer.onpointercancel = layer.onlostpointercapture = e => finish(e, true);
    layer.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); };
    const makeImage = async parts => {
      if (!parts.length) throw new Error(t("regioncapt_016"));
      const numbers = parts.map(p => p.number);
      const name = baseName + "_p" + numbers.join("-") + t("regioncapt_017");
      const options = { settings: this.getSettings(), rotation };
      let source = doc, snapshot;
      try {
        if (doc.annotationStorage?.size) {
          const bytes = await this.pageCopy.buildPdf(this.pageCopy.currentPages(numbers));
          snapshot = source = await loadPdfFromBytes(bytes);
          parts.forEach((p, i) => { p.number = i + 1; });
        }
        const first = parts[0];
        if (parts.length === 1 && first.w > .999999 && first.h > .999999) {
          return { ...await renderPagePng(source, first.number, { ...options, region: first.region }), name };
        }
        const page = await source.getPage(first.number);
        const viewport = page.getViewport({ scale: 1, rotation: (page.rotate + rotation + 360) % 360 });
        const width = viewport.width * first.region.w / first.w;
        const height = viewport.height * first.region.h / first.h;
        return { ...await renderSpreadPng(source, parts, options, width, height), name };
      } finally {
        if (snapshot) await snapshot.loadingTask.destroy();
      }
    };
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); this.close(); }
      const arrows = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] };
      if (region && !drag && !running && arrows[e.key] && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const [x, y] = arrows[e.key], step = e.shiftKey ? 10 : 1;
        const edge = rect.contains(e.target) && e.target.dataset.edge;
        paint(adjust(region, edge || "move", x * step / layer.clientWidth, y * step / layer.clientHeight));
        status.textContent = edge ? e.target.title : hint;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c" && region && !drag) {
        e.preventDefault(); e.stopImmediatePropagation(); bar.querySelector("[data-op=copy]").click();
      }
    }, { capture: true, signal: controller.signal });
    bar.onclick = async e => {
      const op = e.target.closest("button")?.dataset.op;
      if (op === "close") { this.close(); return; }
      if (!op || running || !region || !live()) { return; }
      enable(false);
      running = true;
      status.textContent = t("regioncapt_018");
      try {
        const parts = selectedParts(measurePages(elements), region);
        // Changing the binding direction can swap pages without changing the selection.
        const layoutKey = JSON.stringify(parts);
        if (!prepared || preparedLayout !== layoutKey) {
          preparedLayout = layoutKey;
          prepared = makeImage(parts);
        }
        const getImage = async () => {
          const result = await prepared;
          if (!live()) { throw new Error(t("regioncapt_019")); }
          return result;
        };
        if (op === "copy") {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": getImage().then(result => result.blob) })]);
        }
        const result = await getImage();
        if (op === "save") {
          const saved = await saveBlobAs(result.blob, result.name + ".png");
          if (!saved.ok && !saved.canceled) { throw new Error(saved.error || t("options_310")); }
          if (saved.canceled) { status.textContent = t("regioncapt_020"); return; }
        }
        if (op === "collect") {
          const { PDFDocument } = await import("../../lib/pdf-lib.esm.min.js");
          const out = await PDFDocument.create();
          const image = await out.embedPng(await result.blob.arrayBuffer());
          const w = result.pointWidth, h = result.pointHeight;
          out.addPage([w, h]).drawImage(image, { x: 0, y: 0, width: w, height: h });
          const bytes = await out.save();
          if (!live()) { return; }
          await addCollectedClip(result.name, bytes, this.getSettings().collectLimitMB * 1024 * 1024);
          await this.collection.refresh();
        }
        const label = { collect: t("regioncapt_021"), save: t("options_278"), copy: t("regioncapt_022") }[op];
        status.textContent = result.width + " × " + result.height + t("regioncapt_023") + label;
      } catch (err) {
        prepared = null;
        if (live()) { status.textContent = t("regioncapt_024") + (err.message || err) + "）"; }
      } finally {
        running = false; if (live()) { enable(true); }
      }
    };
  }
}
