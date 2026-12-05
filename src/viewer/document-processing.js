import { loadPdfFromBytes } from "./page-export.js";
import { clampScale } from "./image-export.js";
import { t } from "../common/i18n.js";
import { salvagePdf } from "./pdf-salvage.js";

/**
 * qpdf で作り直す(パスワードの設定・解除・修復)。
 * 0.22.2: 同梱の qpdf(WASM 版)は壊れた参照表を読み直せないので、修復と保護で失敗したときは、
 * 読み直せる PDF.js で作り直してから続ける(B24)。作り直したときは rebuilt: true を返す。
 */
export async function rewritePdf(id, bytes, password, signal, options = {}) {
  // qpdf の Worker にデータを移すと元の入れ物は空になるので、作り直しに使う写しを先に取る
  const spare = id === "repair" || id === "protect" ? bytes.slice() : null;
  try {
    return await runQpdf(id, bytes, password, signal, options);
  } catch (error) {
    if (!spare || error.code !== "failed") { throw error; }
    signal.throwIfAborted();
    let rebuilt;
    try {
      rebuilt = await rebuildWithPdfJs(spare);
    } catch (e) {
      // 0.22.3: PDF.js でも読めない(参照表も末尾の情報も無い・本の表紙の情報が無いなど)ときは、
      // 中の部品を探して参照表と末尾の情報を付け直してから、もう一度 PDF.js で作り直す(3段目)
      const salvaged = salvagePdf(spare);
      if (!salvaged) { console.warn(e); throw error; }
      signal.throwIfAborted();
      try { rebuilt = await rebuildWithPdfJs(salvaged.bytes); } catch (e2) { console.warn(e, e2); throw error; }
      rebuilt.salvaged = true;
    }
    signal.throwIfAborted();
    const result = id === "repair"
      ? { blob: new Blob([rebuilt.bytes], { type: "application/pdf" }) }
      : await runQpdf(id, rebuilt.bytes, password, signal, options);
    return { ...result, rebuilt: true, pages: rebuilt.pages };
  }
}

async function rebuildWithPdfJs(bytes) {
  const doc = await loadPdfFromBytes(bytes);
  try {
    const out = await doc.extractPages([{ document: null }]);
    if (!out?.length) { throw new Error("empty"); }
    return { bytes: out, pages: doc.numPages };
  } finally { await doc.loadingTask.destroy(); }
}

function runQpdf(id, bytes, password, signal, { owner = "", restrict = null } = {}) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./qpdf-worker.js", import.meta.url));
    const stop = () => { worker.terminate(); signal.removeEventListener("abort", abort); };
    const abort = () => { stop(); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = e => { stop(); reject(new Error(e.message)); };
    worker.onmessage = ({ data }) => {
      stop();
      if (data.error) { reject(Object.assign(new Error(data.error === "password" ? t("doc_wrong_password") : t("kit_err_qpdf")), { code: data.error })); }
      else { resolve({ blob: new Blob([data.bytes], { type: "application/pdf" }), warning: data.warning }); }
    };
    worker.postMessage({ id, bytes, password, owner, restrict }, [bytes.buffer]);
  });
}

let ocrRuntime;
function loadOcr() {
  ocrRuntime ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("vendor/ocr/tesseract.min.js");
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => { ocrRuntime = null; script.remove(); reject(new Error(t("documentpr_001"))); };
    document.head.append(script);
  });
  return ocrRuntime;
}

export async function recognizePdf(bytes, { language, textOnly, signal, progress }) {
  const doc = await loadPdfFromBytes(bytes);
  let worker, pageNumber = 1;
  // terminateだけでは実行中のrecognizeが決着しないため、中止を明示的に伝える。
  let cancel;
  const canceled = new Promise((_, reject) => { cancel = reject; });
  canceled.catch(() => {});
  const onAbort = () => cancel(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    signal.throwIfAborted();
    const runtime = await loadOcr();
    const base = chrome.runtime.getURL("vendor/ocr/");
    const created = runtime.createWorker(language, 1, {
      workerPath: base + "worker.min.js", corePath: base + "tesseract-core-lstm.wasm.js",
      langPath: base, workerBlobURL: false, cacheMethod: "none",
      errorHandler: e => cancel(new Error(String(e))),
      logger: m => {
        if (m.status === "recognizing text") { progress(pageNumber + " / " + doc.numPages + t("documentpr_002") + Math.round(m.progress * 100) + "%）"); }
      },
    });
    created.then(w => { if (signal.aborted) { w.terminate(); } }, () => {});
    worker = await Promise.race([created, canceled]);
    const { PDFDocument } = await import("../lib/pdf-lib.esm.min.js");
    const out = textOnly ? null : await PDFDocument.create();
    const text = [];
    for (; pageNumber <= doc.numPages; pageNumber++) {
      signal.throwIfAborted();
      progress(pageNumber + " / " + doc.numPages + t("documentpr_003"));
      const page = await doc.getPage(pageNumber);
      const basePage = page.getViewport({ scale: 1 });
      const scale = Math.min(clampScale(basePage, 300 / 72), Math.sqrt(12e6 / (basePage.width * basePage.height)));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      try {
        await page.render({ canvas, viewport, background: "#ffffff" }).promise;
        signal.throwIfAborted();
        const { data } = await Promise.race([
          worker.recognize(canvas, { pdfTitle: "OCR" }, { text: textOnly, pdf: !textOnly }), canceled,
        ]);
        if (textOnly) {
          text.push(data.text.trimEnd());
        } else {
          const [sheet] = await out.embedPdf(data.pdf, [0]);
          out.addPage([basePage.width, basePage.height]).drawPage(sheet, { width: basePage.width, height: basePage.height });
        }
      } finally { canvas.width = canvas.height = 0; page.cleanup(); }
    }
    signal.throwIfAborted();
    return { blob: textOnly ? new Blob([text.join("\n\n")], { type: "text/plain;charset=utf-8" }) : new Blob([await out.save()], { type: "application/pdf" }) };
  } finally {
    signal.removeEventListener("abort", onAbort);
    try { await worker?.terminate(); } finally { await doc.loadingTask.destroy(); }
  }
}
