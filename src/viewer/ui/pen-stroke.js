/**
 * 0.19.1: ページをまたいで描けるペン。
 *
 * PDF.js のペン(インクの注釈エディタ)は、描き始めたページの中でしか線を受け取らないため、
 * 見開き・製本表示で隣のページへ線を伸ばせない。そこで、ペンの入力はこのファイルで受け取り、
 * 画面の上に仮の線を描いておき、描き終えたら線をページごとに切り分けて、
 * ページごとに PDF.js のインクの注釈として作る(保存・消しゴム・移動・元に戻すは PDF.js のまま使える)。
 * 1本の線がいくつのページにまたがっても、「元に戻す」1回でまとめて消える。
 */

const INK = 15;
const CSS_UNITS = 96 / 72;

/** 線分 p→q のうち、長方形 r の中にある部分(Liang–Barsky)。無ければ null */
function clipSegment(p, q, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const checks = [
    [-dx, p[0] - r.left],
    [dx, r.right - p[0]],
    [-dy, p[1] - r.top],
    [dy, r.bottom - p[1]],
  ];
  for (const [pp, qq] of checks) {
    if (pp === 0) {
      if (qq < 0) {
        return null;
      }
      continue;
    }
    const t = qq / pp;
    if (pp < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [
    [p[0] + t0 * dx, p[1] + t0 * dy],
    [p[0] + t1 * dx, p[1] + t1 * dy],
  ];
}

/**
 * 画面上の点の列を、ページごとの線(折れ線の集まり)に分ける。
 * @param {Array<[number,number]>} points 画面上の点(clientX, clientY)
 * @param {Array<{index:number, rect:DOMRect}>} pages
 * @returns {Map<number, Array<Array<[number,number]>>>} ページの番号(0始まり) → 折れ線の一覧
 */
export function splitByPage(points, pages) {
  const out = new Map();
  const last = new Map();
  const pairs = points.length === 1 ? [[points[0], points[0]]] : points.slice(1).map((q, i) => [points[i], q]);
  for (const [p, q] of pairs) {
    for (const { index, rect } of pages) {
      const part = clipSegment(p, q, rect);
      if (!part) {
        continue;
      }
      const [a, b] = part;
      const lines = out.get(index) || [];
      out.set(index, lines);
      const prev = last.get(index);
      let line = lines.at(-1);
      if (!line || !prev || Math.hypot(prev[0] - a[0], prev[1] - a[1]) > 0.5) {
        line = [a];
        lines.push(line);
      }
      line.push(b);
      last.set(index, b);
    }
  }
  return out;
}

const hexToRgb = hex => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export class PenStroke {
  /**
   * @param {object} o
   * @param {object} o.app PDFViewerApplication
   * @param {HTMLElement} o.container ページを並べている要素(#viewerContainer)
   * @param {() => object|null} o.getUiManager
   * @param {() => boolean} o.isActive ペンを持っているか
   * @param {() => {color:string, size:number}} o.getStyle
   */
  constructor(o) {
    Object.assign(this, o);
    this.stroke = null;
    this.container.addEventListener("pointerdown", e => this.onDown(e), true);
  }

  /** 描ける場所か(既にある注釈の上は、PDF.js の選択・移動に任せる) */
  canStart(e) {
    if (!this.isActive() || e.button !== 0 || !this.getUiManager()) {
      return false;
    }
    const target = e.target;
    if (!target?.closest?.(".page[data-page-number]")) {
      return false;
    }
    return !target.closest(".annotationEditorLayer > div[id], .editToolbar, .sh-popup");
  }

  onDown(e) {
    if (this.stroke || !this.canStart(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    // PDF.js の、選んでいる注釈を外す(続けて描いた線が選んだ注釈に入らないように)
    try {
      this.getUiManager()?.unselectAll();
    } catch {}
    const { color, size } = this.getStyle();
    const scale = this.app.pdfViewer.currentScale || 1;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("sh-pen-overlay");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", color);
    path.setAttribute("stroke-width", String(Math.max(1, size * scale * CSS_UNITS)));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    document.body.append(svg);
    const ac = new AbortController();
    this.stroke = { id: e.pointerId, points: [[e.clientX, e.clientY]], svg, path, ac, color, size };
    try {
      this.container.setPointerCapture(e.pointerId);
    } catch {}
    const signal = ac.signal;
    window.addEventListener("pointermove", ev => this.onMove(ev), { signal, capture: true });
    window.addEventListener("pointerup", ev => this.onUp(ev, false), { signal, capture: true });
    window.addEventListener("pointercancel", ev => this.onUp(ev, true), { signal, capture: true });
    this.draw();
  }

  onMove(e) {
    const s = this.stroke;
    if (!s || e.pointerId !== s.id) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const samples = e.getCoalescedEvents?.() || [];
    for (const ev of samples.length ? samples : [e]) {
      const last = s.points.at(-1);
      if (Math.hypot(ev.clientX - last[0], ev.clientY - last[1]) >= 0.75) {
        s.points.push([ev.clientX, ev.clientY]);
      }
    }
    this.draw();
  }

  draw() {
    const s = this.stroke;
    const [first, ...rest] = s.points;
    s.path.setAttribute("d", `M${first[0]} ${first[1]}${rest.length ? rest.map(p => `L${p[0]} ${p[1]}`).join("") : `L${first[0] + 0.01} ${first[1]}`}`);
  }

  async onUp(e, canceled) {
    const s = this.stroke;
    if (!s || e.pointerId !== s.id) {
      return;
    }
    e.stopPropagation();
    this.stroke = null;
    s.ac.abort();
    try {
      this.container.releasePointerCapture(s.id);
    } catch {}
    if (!canceled) {
      s.points.push([e.clientX, e.clientY]);
      try {
        await this.commit(s);
      } catch (err) {
        console.warn("[製本ビューア] ペンの線を作れませんでした", err);
      }
    }
    s.svg.remove();
  }

  /** 線をページごとのインクの注釈にする(1本の線 = 元に戻す1回) */
  async commit(s) {
    const ui = this.getUiManager();
    const viewer = this.app.pdfViewer;
    if (!ui || !viewer?._pages) {
      return;
    }
    const pages = [];
    viewer._pages.forEach((view, index) => {
      if (view?.div?.isConnected) {
        const rect = view.div.getBoundingClientRect();
        if (rect.width && rect.height) {
          pages.push({ index, rect, view });
        }
      }
    });
    const parts = splitByPage(s.points, pages);
    const editors = [];
    const rgb = hexToRgb(s.color);
    for (const [index, lines] of parts) {
      const layer = ui.getLayer(index);
      const page = pages.find(p => p.index === index);
      if (!layer || !page) {
        continue;
      }
      const viewport = page.view.viewport;
      // PDF.js は点の列を Float32Array で受け取る
      const pdfLines = lines.map(line => Float32Array.from(line.flatMap(([x, y]) => viewport.convertToPdfPoint(x - page.rect.left, y - page.rect.top))));
      const xs = pdfLines.flatMap(l => [...l].filter((_, i) => i % 2 === 0));
      const ys = pdfLines.flatMap(l => [...l].filter((_, i) => i % 2 === 1));
      const pad = s.size;
      const data = {
        annotationType: INK,
        color: rgb,
        thickness: s.size,
        opacity: 1,
        paths: { points: pdfLines },
        pageIndex: index,
        rect: [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad],
        rotation: viewport.rotation,
      };
      const editor = await layer.deserialize(data);
      if (editor) {
        editors.push(editor);
      }
    }
    if (!editors.length) {
      return;
    }
    // 同じ1本の線の仲間(消しゴムでまとめて消すため。annotate.js の removeEditor)
    for (const editor of editors) {
      editor.seihonStroke = editors;
    }
    const add = () => {
      for (const editor of editors) {
        const layer = ui.getLayer(editor.pageIndex);
        if (layer) {
          layer.addOrRebuild(editor);
        } else {
          ui.addEditor(editor);
          ui.addToAnnotationStorage(editor);
        }
      }
    };
    const remove = () => {
      for (const editor of editors) {
        editor.remove();
      }
    };
    ui.addCommands({ cmd: add, undo: remove, mustExec: true });
  }
}
