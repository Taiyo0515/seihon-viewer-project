/**
 * 製本ビューア: ビューア画面の組み立て(PDF.js の初期化後に実行)。
 *
 * PDF.js 公式ビューア(PDFViewerApplication)はそのまま動かし、
 * ツールバー・メニュー・製本表示などの独自部分をここで結び付ける。
 */

import { sanitizeFileName, saveBlobAs, setSaveGestureAsker } from "../common/files.js";
import { onSettingsChanged, saveSettings } from "../common/settings.js";
import { matchesShortcut } from "../common/shortcut.js";
import { viewerUrlFor } from "../common/viewer-url.js";
import { BookLayout, VIEW_MODES } from "./book-layout.js";
import { Collection } from "./collection.js";
import { DocSource, decryptedCopy } from "./doc-source.js";
import { PageCopy } from "./page-copy.js";
import { PageEditor } from "./page-edit.js";
import { removePrintFrame } from "./print-native.js";
import { isRearranged, viewPageCount } from "./page-map.js";
import { PageRoles, applyRoleItems } from "./roles.js";
import { hydrateIcons, setIcon } from "./icons.js";
import { PerfLog } from "./perf.js";
import { RenderBudget } from "./render-budget.js";
import { applyThemePreference } from "./theme.js";
import { AnnotationTools } from "./ui/annotate.js";
import { OutputDialog } from "./ui/output-dialog.js";
import { BookbindingDialog } from "./ui/bookbinding-dialog.js";
import { CollectPanel } from "./ui/collect-panel.js";
import { ViewerContextMenu } from "./ui/context-menu.js";
import { EmptyState, ErrorPanel, Toast, setupDropZone } from "./ui/panels.js";
import { PopupMenu } from "./ui/popup.js";
import { RolesPanel } from "./ui/roles-panel.js";
import { RotateButton } from "./ui/rotate-menu.js";
import { ScanArranger } from "./scan/scan-arranger.js";
import { EbookRouter } from "./ebook/ebook-router.js";
import { ScanLogView } from "./scan/scan-log-view.js";
// 0.22.0: 変換は ui/convert-hub.js に1つにまとめた(0.22.1 で使わなくなった ui/convert-dialog.js を削除)
import { OPEN_ACCEPT, documentFormat } from "../common/ebook-formats.js";
import { getHandoff, putHandoff } from "../common/handoff.js";
import { ScanChip, ScanDialog } from "./ui/scan-ui.js";
import { SidebarTabs } from "./ui/sidebar.js";
import { SourceMenu } from "./ui/source-menu.js";
import { ThumbSelection } from "./ui/thumb-select.js";
import { Toolbar } from "./ui/toolbar.js";
import { ToolHome } from "./ui/tool-home.js";
import { RegionCapture } from "./ui/region-capture.js";

import { t } from "../common/i18n.js";
const boot = window.__seihon;
const app = window.PDFViewerApplication;

hydrateIcons(document);

await app.initializedPromise;
boot.marks.push(["PDF.js 初期化完了", performance.now()]);

let settings = await boot.settingsPromise;
// 0.5: ページ役割の項目(詳細設定で追加・削除・非表示にしたもの)を、役割を読み込む前に反映する
applyRoleItems(settings.bindRoleItems);
applyThemePreference(settings.theme);

// 0.20.2: PDF.js は描画が30秒止まると、使っていない資源を片付ける。そのとき製本ビューア側(収集のサムネイル・コピーなど)が
// 同じ PDF のページを描いていると「Page N is currently rendering」のエラーになる(片付けが途中で止まるだけで害は無い)。
// エラーは出さずに、次に止まったときにまた片付ける
app.pdfRenderingQueue.onIdle = () => {
  const doc = app.pdfDocument;
  if (!doc) {
    return;
  }
  app.pdfViewer.cleanup();
  app.pdfThumbnailViewer?.cleanup();
  doc.cleanup(window.PDFViewerApplicationOptions?.get("fontExtraProperties")).catch(e => {
    if (!/currently rendering/.test(e?.message || "")) {
      console.warn("[製本ビューア] PDF.js の片付けに失敗しました", e);
    }
  });
};

// ページを削除した後も「最後のページ」(End キーなど)が正しく動くよう、
// ページ数は表示しているページの数にする(PDF.js の初期の定義は元の PDF のページ数)
Object.defineProperty(app, "pagesCount", {
  configurable: true,
  get() {
    return viewPageCount(this.pdfDocument);
  },
});

// ---------------------------------------------------------------------------
// 部品の用意
// ---------------------------------------------------------------------------
const toast = new Toast();
// 0.4.2: 保存する内容を作るのに時間がかかり、保存先を選ぶ画面をすぐに出せないときは、ボタンを押してもらう
setSaveGestureAsker(
  fileName =>
    new Promise(resolve => {
      let settled = false;
      const done = v => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      toast.show(t("main_001", fileName), {
        duration: 0,
        actions: [
          { label: t("main_002"), onClick: () => done(true) },
          { label: t("cpCancel"), onClick: () => done(false) },
        ],
      });
    })
);
const toolbar = new Toolbar(app);
const sidebarTabs = new SidebarTabs(app);
const annotations = new AnnotationTools(app, toast);
const book = new BookLayout(app);
const rotateButton = new RotateButton({ app, getSettings: () => settings, saveSettings, toast });
const perf = new PerfLog(app, boot);
const budget = new RenderBudget(app);
const errorPanel = new ErrorPanel();
const emptyState = new EmptyState({ onOpenFile: () => openFilePicker() });
perf.setEnabled(settings.perfLog);
book.setDirection(settings.bindingDirection, { silent: true });

/** いま表示している文書の出どころ */
let current = { kind: null, url: null, name: null };

// ---- フェーズ2: コピー(0.1 までの「AI用コピー」)・ページ収集 ----
const getSettings = () => settings;
const docSource = new DocSource(app, { getCurrent: () => current, getSettings });
const pageCopy = new PageCopy({ app, toast, docSource, getSettings });
let collectPanel = null;
const collection = new Collection({
  app,
  docSource,
  pageCopy,
  toast,
  getSettings,
  onShowPanel: () => collectPanel?.open(),
});
// ---- フェーズ3: ページ役割・製本用PDF出力 ----
const pageRoles = new PageRoles({ app, docSource, toast });
// ---- 0.1: ページの削除と保存 ----
const pageEditor = new PageEditor({ app, toast, docSource, roles: pageRoles });
// 0.19.4: ツールバーの「元に戻す」・Ctrl+Z でページの削除も戻せるようにする
annotations.pageEditor = pageEditor;
pageEditor.onChange(() => annotations.updateUndoButton());
// ---- 0.3: スキャンの整え(見開きの分割・余白の除去・冊子の並べ替え) ----
const scanArranger = new ScanArranger({
  app,
  toast,
  docSource,
  pageEditor,
  getSettings,
  getCurrent: () => current,
  getDirection: () => book.direction,
  openDocument: args => app.open(args),
  book,
});
const scanDialog = new ScanDialog({ arranger: scanArranger });
scanArranger.openDialog = () => scanDialog.open();
// 0.8.2: スキャンの整えの処理の様子(開発者向け。詳細設定の「スキャンの処理の表示」で出す)
const scanLogView = new ScanLogView({ arranger: scanArranger, getSettings });
const scanChip = new ScanChip({ arranger: scanArranger, dialog: scanDialog, toolbar });
// ---- 0.4: 電子書籍・コミック(EPUB・MOBI・AZW・AZW3・CBZ・CBR)と、PDF からの変換 ----
const ebookRouter = new EbookRouter({
  app,
  toast,
  errorPanel,
  toolbar,
  book,
  emptyState,
  getSettings,
  getCurrent: () => current,
  openDocument: args => app.open(args),
  openFilePicker: () => openFilePicker(),
});
// 0.22.0: 「ほかの形式で保存…」は、PDF ツールの「変換」と同じ画面を開く(開いている PDF を入れ、綴じ方向・表示の回転を引き継ぐ)
const convertDialog = {
  open: () =>
    import("./ui/convert-hub.js").then(m =>
      m.openConvert({ useCurrent: true, direction: book.direction, rotation: app.pdfViewer?.pagesRotation || 0 })
    ),
};
let rolesPanel = null;
let bindDialog = null;

/**
 * 0.19: 作った PDF(収集・PDFツールの結果)を、ビューアで開く。
 * 0.19.2: いま開いている PDF はそのまま残したいので、新しいタブで開く(電子書籍の画面と同じ受け渡しの仕組み)。
 */
const openPdfInViewer = async (bytes, fileName) => {
  const id = await putHandoff(new Blob([bytes], { type: "application/pdf" }), { name: fileName });
  const url = `${chrome.runtime.getURL("viewer/viewer.html")}?h=${id}`;
  try {
    await chrome.tabs.create({ url, active: true });
  } catch {
    window.open(url, "_blank");
  }
  return true;
};
collection.openPdf = openPdfInViewer;
// 右側のパネル(注釈・収集・ページ役割)は1つずつ開く
collectPanel = new CollectPanel({
  app,
  collection,
  docSource,
  toast,
  getSettings,
  onToggle: open => {
    if (open) {
      annotations.setTool(null);
      rolesPanel?.close();
    }
  },
});
rolesPanel = new RolesPanel({
  app,
  roles: pageRoles,
  onToggle: open => {
    if (open) {
      annotations.setTool(null);
      collectPanel.close();
    }
  },
  getSettings,
  onOpenBookbinding: () => bindDialog.open(),
});
{
  const setTool = annotations.setTool.bind(annotations);
  annotations.setTool = tool => {
    if (tool) {
      collectPanel.close();
      rolesPanel.close();
    }
    return setTool(tool);
  };
}
bindDialog = new BookbindingDialog({
  app,
  roles: pageRoles,
  docSource,
  toast,
  getSettings,
  saveSettings,
  getDirection: () => book.direction,
  onOpenRoles: () => rolesPanel.open(),
});
document.getElementById("shBindOutput").addEventListener("click", () => bindDialog.open());
// ---------------------------------------------------------------------------
// 0.12: 印刷ボタンの表示と、製本機能の有効・無効を別々に扱う。
// 通常の印刷は、ボタンを隠してもCtrl+Pとその他の操作から使える。
// ---------------------------------------------------------------------------
function applyFeatureButtons() {
  const show = !!settings.bindingEnabled;
  document.getElementById("shPrint").hidden = !settings.printButtonVisible;
  document.getElementById("shBindOutput").hidden = !show;
  document.getElementById("shRolesOutput")?.toggleAttribute("hidden", !show);
  if (!show) { rolesPanel.close(); }
}
applyFeatureButtons();
let contextMenu = null;
const thumbSelection = new ThumbSelection(app, {
  onCopy: pages => pageCopy.copyPages(pages),
  onCollect: pages => collection.addCurrentPages(pages),
  onDelete: pages => pageEditor.deletePages(pages),
  editor: pageEditor,
});
const regionCapture = new RegionCapture({ app, collection, docSource, pageCopy, getSettings });
// 0.22.2: 範囲の選択と書き込みの道具は、同時に出さない(後から始めた方を残す。B26)
{
  const start = regionCapture.start.bind(regionCapture);
  regionCapture.start = (...args) => {
    annotations.setTool(null);
    return start(...args);
  };
  const setTool = annotations.setTool;
  annotations.setTool = tool => {
    if (tool) { regionCapture.close(); }
    return setTool(tool);
  };
}
document.getElementById("shCollectRegion").addEventListener("click", () => {
  collectPanel.close();
  regionCapture.start();
});
const toolHome = new ToolHome({
  onError: message => toast.show(message, { kind: "error" }),
  openCollection: () => collectPanel.editor.run(() => collectPanel.editor.open()),
  openViewerTool: async tool => {
    if (!app.pdfDocument) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".pdf,application/pdf";
      const file = await new Promise(resolve => {
        input.oncancel = () => resolve(null);
        input.onchange = () => resolve(input.files[0]);
        input.click();
      });
      if (!file) { return; }
      if (!await app.open({ data: new Uint8Array(await file.arrayBuffer()), filename: file.name })) { return; }
      const opened = app.pdfDocument;
      await app.pdfViewer.onePageRendered;
      if (app.pdfDocument !== opened) { return; }
    }
    if (tool === "region") { await regionCapture.start(); }
    if (tool === "annotate") { annotations.setTool("text"); }
    if (tool === "forms") {
      const doc = app.pdfDocument;
      const fields = await doc.getFieldObjects();
      if (app.pdfDocument !== doc) { return; }
      if (!fields?.size) { toast.show(t("main_003")); annotations.setTool("text"); }
      else { toast.show(t("main_004")); }
    }
  },
});
// ---------------------------------------------------------------------------
// 0.22.0: 最近開いたファイル(空の画面に出す)。Web 上・パソコン内の PDF のように、もう一度開ける場所が
// 分かるものだけを、このパソコンの中に覚える(ドロップしたファイルなどは覚えない)。「履歴を消す」で消せる
// ---------------------------------------------------------------------------
const RECENT_KEY = "recentFiles";
const RECENT_MAX = 12;

async function rememberRecent() {
  const doc = app.pdfDocument;
  if (!doc || current.arranged || current.converted || current.kind !== "url" || !current.url) {
    return;
  }
  const url = String(current.url);
  if (!/^(https?|file):/i.test(url)) {
    return;
  }
  try {
    const list = ((await chrome.storage.local.get(RECENT_KEY))[RECENT_KEY] || []).filter(e => e && e.url !== url);
    list.unshift({ url, name: docSource.displayName() || url, t: Date.now() });
    await chrome.storage.local.set({ [RECENT_KEY]: list.slice(0, RECENT_MAX) });
  } catch (e) {
    console.warn("[製本ビューア] 最近開いたファイルを覚えられませんでした", e);
  }
}
app.eventBus.on("documentloaded", () => {
  rememberRecent();
});

async function renderRecent() {
  const box = document.getElementById("shHomeRecent");
  const ol = document.getElementById("shHomeRecentList");
  const list = ((await chrome.storage.local.get(RECENT_KEY))[RECENT_KEY] || []).filter(e => e?.url);
  ol.replaceChildren();
  for (const entry of list) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = viewerUrlFor(entry.url);
    a.className = "sh-home-recent-item";
    const name = document.createElement("span");
    name.className = "sh-home-recent-name";
    name.textContent = entry.name;
    const where = document.createElement("small");
    let host = t("home_recentLocal");
    try {
      const u = new URL(entry.url);
      if (u.protocol !== "file:") {
        host = u.host;
      }
    } catch {
      // 場所が読めないときは「このパソコン」のまま
    }
    where.textContent = `${host} · ${new Date(entry.t).toLocaleDateString()}`;
    a.title = entry.url;
    a.append(name, where);
    li.append(a);
    ol.append(li);
  }
  box.hidden = !list.length;
}
document.getElementById("shHomeRecentClear").addEventListener("click", async () => {
  await chrome.storage.local.remove(RECENT_KEY);
  renderRecent();
});

emptyState.onShow = () => {
  toolHome.initialize();
  renderRecent().catch(() => {});
};
contextMenu = new ViewerContextMenu({
  regionCapture,
  app,
  pageCopy,
  collection,
  collectPanel,
  thumbSelection,
  docSource,
  pageEditor,
  getSettings,
});

// 元のリンク・ファイルの場所のコピー(タイトルの右のボタン)
const sourceButton = document.getElementById("shSource");
const sourceMenu = new SourceMenu({
  app,
  button: sourceButton,
  getCurrent: () => current,
  getDownloadId: () => boot.downloadId,
  toast,
});

// 「ページに合わせる」は、いちばん大きく見えているページを真ん中にして合わせる
toolbar.onFitPage = () => book.fitPageCentered();

/**
 * PDF.js は文書ごとに前回の表示状態(ページ・倍率・回転など)を localStorage に記録し、
 * 次に開いたとき復元する。製本ビューアでは「前回見ていたページ」だけを復元し、
 * 回転は復元しない(開いたら回っていた、という戸惑いを避ける)。
 */
function sanitizeViewHistory() {
  try {
    const raw = localStorage.getItem("pdfjs.history");
    if (!raw) {
      return;
    }
    const data = JSON.parse(raw);
    let changed = false;
    for (const file of data?.files || []) {
      if (file.rotation) {
        file.rotation = 0;
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem("pdfjs.history", JSON.stringify(data));
    }
  } catch {
    // 記録が壊れていても表示には影響しない
  }
}

// タイトル表示を PDF.js のタイトル更新に合わせる
// タブの名前の先頭の「* 」は、保存していない変更があるしるし(PDF.js は書き込みのときだけ付けるので、ここで決める)
{
  const originalSetTitle = app.setTitle.bind(app);
  app.setTitle = (...args) => {
    originalSetTitle(...args);
    // 0.4.2: 名前を付け直していれば、タブの名前もそれにする
    const title = pageEditor.title ?? document.title.replace(/^\* /, "");
    document.title = pageEditor.dirty ? `* ${title}` : title;
    toolbar.updateTitle();
  };
}

// ---------------------------------------------------------------------------
// 文書を開く(PDF.js の open をくるんで、画面の状態を管理する)
// ---------------------------------------------------------------------------
{
  const originalOpen = app.open.bind(app);
  // ---- 読み込み中の状況表示(0.6.6: 出所・進捗・速度) ----------------
  // file:// は Chrome が総サイズを教えないので、こちらで先に読んで PDF.js に渡す。
  // インターネットの文書は PDF.js の進捗(%)を借りて見せる。
  let netAllowed = false;
  let netToken = 0;
  let localBlobUrl = null;
  const shLoadRoot = document.getElementById("shLoadStatus");
  const shLoadBar = shLoadRoot?.querySelector("#shLoadBar");
  const shLoadFill = shLoadBar?.firstElementChild;
  const shLoadText = shLoadRoot?.querySelector("#shLoadText");
  let shLoadToken = 0;
  let shLoadXhr = null;
  /** この時間より長くかかりそうな読みだけ、状況を見せる(すぐ終わる読みで何度も出てうるさくしないため)(0.6.6) */
  const SH_LOAD_REVEAL_MS = 900;
  let shLoadRevealed = false;
  let shLoadShowTimer = null;
  const shFmtMB = bytes => `${(bytes / 1048576).toFixed(1)}MB`;

  function shLoadBegin(kind) {
    if (!shLoadRoot) {
      return 0;
    }
    const token = ++shLoadToken;
    shLoadXhr?.abort?.();
    shLoadXhr = null;
    shLoadRevealed = false;
    clearTimeout(shLoadShowTimer);
    shLoadRoot.hidden = true;
    shLoadRoot.classList.remove("sh-nobar");
    shLoadBar?.classList.remove("sh-indeterminate", "sh-stall");
    if (shLoadFill) {
      shLoadFill.style.width = "0";
    }
    // しばらくかかるようなら、ここで初めて出す
    shLoadShowTimer = setTimeout(() => {
      if (token !== shLoadToken) {
        return;
      }
      shLoadRevealed = true;
      shLoadRoot.hidden = false;
      if (shLoadText) {
        shLoadText.textContent = kind === "net" ? t("main_005") : t("main_006");
      }
    }, SH_LOAD_REVEAL_MS);
    return token;
  }

  function shLoadUpdate(token, { percent = null, indeterminate = false, stall = false, text = null }) {
    if (!shLoadRoot || token !== shLoadToken || !shLoadRevealed) {
      return;
    }
    const hasPercent = percent !== null && !indeterminate;
    shLoadRoot.classList.toggle("sh-nobar", hasPercent);
    shLoadBar?.classList.toggle("sh-indeterminate", indeterminate);
    shLoadBar?.classList.toggle("sh-stall", stall);
    if (shLoadFill) {
      if (hasPercent) {
        shLoadFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
      } else if (indeterminate) {
        // 流れる帯の幅はスタイルシートの側で決める。インラインの幅が残っていると 0 幅のまま動かない(0.6.8 で修正)
        shLoadFill.style.width = "";
      }
    }
    if (text !== null && shLoadText) {
      shLoadText.textContent = text;
    }
  }

  function shLoadEnd() {
    shLoadToken++;
    shLoadRevealed = false;
    clearTimeout(shLoadShowTimer);
    if (shLoadRoot) {
      shLoadRoot.hidden = true;
      shLoadRoot.classList.remove("sh-nobar");
      shLoadBar?.classList.remove("sh-indeterminate", "sh-stall");
    }
  }

  /**
   * file:// をこちらで読む(0.6.6)。CSV のプレースホルダのように取り込みが遅い箱でも、
   * 読めたバイト数と速度を出し続ける。読めたら配列バッファで返す
   */
  function shReadFileUrl(url, token) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url);
      xhr.responseType = "arraybuffer";
      shLoadXhr = xhr;
      const started = performance.now();
      let paintedAt = 0;
      let stallShown = false;
      let lastLoaded = 0;
      let lastProgressAt = started;
      const paint = () => {
        if (token !== shLoadToken) {
          return;
        }
        const now = performance.now();
        const seconds = (now - started) / 1000;
        const speed =
          seconds > 0.5 && lastLoaded > 524288 ? ` ≈${(lastLoaded / seconds / 1048576).toFixed(1)}MB/s` : "";
        const stall = now - lastProgressAt > 2500;
        let text = t("main_007", shFmtMB(lastLoaded), speed);
        if (stall) {
          text += t("main_008");
        }
        if (stall !== stallShown || now - paintedAt > 180) {
          stallShown = stall;
          paintedAt = now;
          shLoadUpdate(token, { indeterminate: true, stall, text });
        }
      };
      paint();
      const timer = setInterval(() => {
        if (token !== shLoadToken) {
          clearInterval(timer);
          return;
        }
        paint();
      }, 300);
      xhr.onprogress = evt => {
        lastLoaded = evt.loaded || 0;
        lastProgressAt = performance.now();
      };
      const finish = () => {
        clearInterval(timer);
        if (shLoadXhr === xhr) {
          shLoadXhr = null;
        }
      };
      xhr.onload = () => {
        finish();
        if (token !== shLoadToken) {
          reject(new Error(t("main_009")));
          return;
        }
        resolve(xhr.response);
      };
      xhr.onerror = () => {
        finish();
        reject(new Error(t("main_010")));
      };
      xhr.onabort = () => {
        finish();
        reject(new Error(t("main_011")));
      };
      xhr.send();
    });
  }

  // PDF.js が出す進捗(総サイズが分かる文書)を借りて、インターネットの文書の % を見せる
  if (typeof app.progress === "function") {
    const originalProgress = app.progress.bind(app);
    app.progress = percent => {
      originalProgress(percent);
      if (netAllowed && shLoadRoot) {
        if (!netToken) {
          netToken = shLoadBegin("net");
        }
        if (Number.isFinite(percent)) {
          shLoadUpdate(netToken, { percent, text: t("main_012", Math.round(percent)) });
        } else {
          shLoadUpdate(netToken, { indeterminate: true, text: t("main_005") });
        }
      }
    };
  }
  // 開き終わったら状況表示は消す(「完了」は出さない)
  app.eventBus.on("documentloaded", () => {
    netAllowed = false;
    netToken = 0;
    shLoadEnd();
  });

  app.open = async args => {
    // 製本ビューアが自分で開く文書(0.3: 整えたスキャンの PDF・元のスキャンに戻すとき)。出どころは元の文書のものを引き継ぐ
    const special = args?.seihon || null;
    if (special) {
      delete args.seihon;
    }
    netAllowed = false;
    netToken = 0;
    localBlobUrl = null;    // 編集して保存していない PDF を閉じる前に確かめる(自分で開くときは、呼ぶ側で確かめている)
    if (app.pdfDocument && !special && !(await pageEditor.guard(t("main_013")))) {
      return false;
    }
    if (!special) {
      let fileName = args.filename || args.originalUrl || args.url || "";
      try {
        if (/^(https?|file):/i.test(fileName)) fileName = new URL(fileName).pathname;
        fileName = decodeURIComponent(fileName);
      } catch {}
      fileName = fileName.split(/[\\/]/).pop();
      if (documentFormat(fileName)) {
        try {
          let blob;
          if (args.data) blob = new Blob([args.data]);
          else {
            const response = await fetch(args.url);
            if (!response.ok) throw new Error(t("main_014"));
            blob = await response.blob();
          }
          const id = await putHandoff(blob, { name: fileName });
          location.assign(chrome.runtime.getURL("reader/document.html?h=" + id));
          return true;
        } catch (error) {
          showLoadError(error);
          return false;
        }
      }
      scanArranger.beforeUserOpen();
      // 0.4: 電子書籍・コミックなら、それに合った方法で開く(PDF なら null が返り、このまま PDF.js で開く)
      const handled = await ebookRouter.intercept(args);
      if (handled !== null) {
        return handled;
      }
      const openUrl = typeof args?.url === "string" ? args.url : "";
      if (openUrl.startsWith("file:")) {
        // 0.6.6: file:// は Chrome が総サイズを教えないので、いったんこちらで読んで進捗(MB・速度)を
        // 見せてから、blob に替えて PDF.js に渡す(ファイルの読みは1回)
        const token = shLoadBegin("local");
        let proceed = true;
        try {
          const bytes = await shReadFileUrl(openUrl, token);
          const blob = new Blob([bytes], { type: "application/pdf" });
          localBlobUrl = URL.createObjectURL(blob);
          let path = openUrl.startsWith("file:///") ? openUrl.slice("file:///".length) : openUrl;
          try {
            path = decodeURIComponent(path.split(/[?#]/, 1)[0]);
          } catch {}
          args = { ...args, url: localBlobUrl, originalUrl: encodeURIComponent(path), __seihonLocal: openUrl };
        } catch {
          if (token !== shLoadToken) {
            // 読み込んでいる間に別の文書が開かれた。この読みは捨てる
            proceed = false;
          }
          // それ以外の失敗(アクセス許可が無い等)は、替えずにこれまでどおり PDF.js に開かせる
        } finally {
          shLoadEnd();
        }
        if (!proceed) {
          return false;
        }
      } else if (/^https?:/i.test(openUrl)) {
        netAllowed = true;
        netToken = 0;
      }
    }
    // いまの文書は閉じるので、編集の状態(「保存」ボタンなど)も消す
    pageEditor.resetFor(null);
    errorPanel.hide();
    emptyState.hide();
    toolbar.setLoading(true);
    docSource.resetForOpen();
    if (special?.key) {
      docSource.presetNextKey(special.key);
    }
    thumbSelection.clear();
    annotations.reset();
    sidebarTabs.reset();
    budget.reset();
    if (special) {
      current = { ...special.current };
      delete current.arranged;
      if (special.arranged) {
        current.arranged = special.arranged;
      }
    } else if (args.__seihonLocal) {
      // 0.6.6: こちらで先に読んだローカルの PDF。出どころは file:// のままにして、
      // これまでどおりの表示・メニュー(Chrome標準で開く、file:// のリンクをコピー など)にする
      const localUrl = String(args.__seihonLocal);
      let localName = "";
      try {
        localName = decodeURIComponent(args.originalUrl || "");
      } catch {
        localName = String(args.originalUrl || "");
      }
      delete args.__seihonLocal;
      current = { kind: "url", url: localUrl, name: localName };
    } else if (args.url && String(args.url).startsWith("blob:")) {
      let name = args.originalUrl || "";
      try {
        name = decodeURIComponent(name);
      } catch {}
      current = { kind: "file", url: args.url, name };
    } else if (args.url) {
      current = { kind: "url", url: String(args.url), name: null };
    } else {
      current = { kind: "data", url: null, name: args.filename || null };
    }
    perf.startDocument(current.name || current.url || "");
    sourceMenu.update();
    sanitizeViewHistory();
    // 0.22.0: 別の PDF を開いたら、設定の綴じ方向・表示モードで始める(PDF ごとに覚えた向きは、読み込んだあとで当てる)。
    // スキャンを整えた表示・元に戻した表示(special)は、今の向きのまま
    book.applyInitialOptions(special ? book.mode || settings.initialView : settings.initialView, special ? book.direction : settings.bindingDirection);
    try {
      await originalOpen(args);
      if (localBlobUrl) {
        // こちらで読んだローカルの PDF の仮の URL は、PDF.js に渡ったらもう要らない
        const oldBlobUrl = localBlobUrl;
        localBlobUrl = null;
        setTimeout(() => URL.revokeObjectURL(oldBlobUrl), 600);
      }
      return true;
    } catch (reason) {
      shLoadEnd();
      netAllowed = false;
      if (localBlobUrl) {
        const oldBlobUrl = localBlobUrl;
        localBlobUrl = null;
        setTimeout(() => URL.revokeObjectURL(oldBlobUrl), 600);
      }
      // 0.4: PDF ではなかったとき、中身が電子書籍・コミックならそちらで開く(拡張子の無いダウンロードの URL など)
      if (!special && reason?.name === "InvalidPDFException" && typeof args.url === "string") {
        const handled = await ebookRouter.retryAsEbook(args.url, args.originalUrl).catch(() => null);
        if (handled !== null) {
          return handled;
        }
      }
      showLoadError(reason);
      return false;
    }
  };
}

function openFilePicker() {
  app.eventBus.dispatch("openfile", { source: window });
}

// 0.4: ファイルを選ぶ画面で、PDF と電子書籍・コミックを選べるようにする
if (app._openFileInput) {
  app._openFileInput.accept = OPEN_ACCEPT;
}

/** コミックなどから作った PDF を保存する */
async function saveConvertedPdf() {
  const data = await app.pdfDocument.getData();
  const res = await saveBlobAs(new Blob([data], { type: "application/pdf" }), current.converted.fileName);
  if (res.ok) {
    toast.show(t("main_015"));
  } else if (!res.canceled) {
    toast.show(t("files_003", res.error || t("options_351")), { kind: "error" });
  }
}

/** 起動時に開く文書 */
async function openInitial() {
  const src = boot.src;
  // 前回の表示位置から開くか(PDF.js の「viewOnLoad」: 0=前回の位置 / 1=最初のページ)
  window.PDFViewerApplicationOptions.set("viewOnLoad", settings.restorePosition ? 0 : 1);
  book.applyInitialOptions(settings.initialView, settings.bindingDirection);
  if (!src && boot.handoff) {
    // 0.4: 電子書籍リーダーの画面から渡された PDF・コミック
    const item = await getHandoff(boot.handoff).catch(() => null);
    if (item?.blob) {
      await app.open({ url: URL.createObjectURL(item.blob), originalUrl: encodeURIComponent(item.name || "document.pdf") });
      return;
    }
  }
  if (!src) {
    toolbar.reset();
    toolbar.setLoading(false);
    emptyState.show(boot.wantsFilePicker ? t("main_016") : "");
    if (boot.wantsFilePicker) {
      document.getElementById("shEmptyOpen").focus();
    }
    return;
  }
  if (/^file:/i.test(src)) {
    const allowed = await (boot.fileAccessPromise || chrome.extension.isAllowedFileSchemeAccess());
    if (!allowed) {
      current = { kind: "url", url: src, name: null };
      sourceMenu.update();
      showFileAccessHelp(src);
      return;
    }
  }
  if (/^https?:/i.test(src)) {
    // リファラの引き継ぎ(Service Worker 側の準備を待つ。boot.js で先に依頼済み)
    const prepared = await boot.preparePromise;
    if (prepared?.referer) {
      try {
        sessionStorage.setItem(`seihon.referer:${src}`, prepared.referer);
      } catch {}
    }
  }
  await app.open({
    url: src,
    originalUrl: src,
    withCredentials: /^https?:/i.test(src),
    docBaseUrl: src.split("#", 1)[0],
  });
  if (boot.downloadId !== null && app.pdfDocument) {
    afterDownloadedFileOpened(boot.downloadId);
  }
}

/**
 * 強制ダウンロード対策(第3層)で、保存されたファイルを開いたあとの処理。
 * 設定が「削除」なら、PDF をすべて読み込んでから元のファイルを削除する。
 */
async function afterDownloadedFileOpened(downloadId) {
  const doc = app.pdfDocument;
  if (settings.guardOriginalFile !== "delete") {
    toast.show(t("main_017"), {
      duration: 6000,
      action: { label: t("main_018"), onClick: () => chrome.downloads.show(downloadId) },
    });
    return;
  }
  try {
    await doc.getData(); // 全部読み込まれるまで待つ
    if (doc !== app.pdfDocument) {
      return;
    }
    await chrome.downloads.removeFile(downloadId);
    await chrome.downloads.erase({ id: downloadId });
    toast.show(
      t("main_019"),
      { duration: 8000 }
    );
  } catch (e) {
    console.warn("[製本ビューア] 元のファイルを削除できませんでした", e);
  }
}

// ---------------------------------------------------------------------------
// エラー表示
// ---------------------------------------------------------------------------
function nativeButton(label = t("hOpenNative")) {
  return { label, primary: true, onClick: () => openNative() };
}

function showLoadError(reason) {
  toolbar.setLoading(false);
  const status = reason?.status;
  const name = reason?.name || "";
  const isUrl = current.kind === "url" && /^(https?|file):/i.test(current.url || "");
  const buttons = [];
  if (isUrl) {
    buttons.push(nativeButton());
  }
  buttons.push({ label: t("main_020"), onClick: () => location.reload() });
  buttons.push({ label: t("main_021"), onClick: () => openFilePicker() });

  let message = t("main_022");
  if (name === "ResponseException" || status) {
    if (isUrl && /^https?:/i.test(current.url) && (status === 404 || status === 410 || status === 403)) {
      // 使い捨て URL の可能性: そのサイトを自動切り替えの対象外にすれば、次からは Chrome が直接受け取る
      // (ダウンロードされた場合は第3層が製本ビューアで開く)
      buttons.splice(1, 0, { label: t("main_023"), onClick: () => excludeSiteAndGoBack(current.url) });
    }
    if (status === 401 || status === 403) {
      message = t("main_024", status);
    } else if (status === 404 || status === 410) {
      message = t("main_025", status);
    } else if (status) {
      message = t("main_026", status);
    } else {
      message = t("main_027");
    }
  } else if (name === "InvalidPDFException") {
    message = t("main_028");
  } else if (name === "PasswordException") {
    message = t("main_029");
  } else if (/Failed to fetch|NetworkError|network/i.test(reason?.message || "")) {
    message = t("main_030");
  }
  errorPanel.show({
    message,
    buttons,
    details: [
      current.url ? `URL: ${current.url}` : current.name ? t("main_031", current.name) : "",
      reason?.name ? t("main_032", reason.name) : "",
      reason?.message ? t("main_033", reason.message) : "",
    ]
      .filter(Boolean)
      .join("\n"),
  });
}

async function excludeSiteAndGoBack(url) {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {}
  if (!host) {
    return;
  }
  const res = await chrome.runtime.sendMessage({ type: "auto-exclude-site", host }).catch(() => null);
  if (!res?.ok) {
    toast.show(t("main_034"), { kind: "error" });
    return;
  }
  toast.show(t("main_035", host), { duration: 8000 });
  setTimeout(() => {
    if (history.length > 1) {
      history.back();
    }
  }, 1500);
}

function showFileAccessHelp(fileUrl) {
  toolbar.setLoading(false);
  const fromDownload = boot.downloadId !== null;
  errorPanel.show({
    title: fromDownload ? t("main_036") : t("main_037"),
    message: fromDownload
      ? t("main_038")
      : t("main_039"),
    steps: [
      t("wStep1"),
      t("wStep2"),
      t("main_040"),
    ],
    buttons: [
      {
        label: t("wOpenExtSettings"),
        primary: true,
        onClick: () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }),
      },
      { label: t("main_041"), onClick: () => openFilePicker() },
      fromDownload
        ? { label: t("main_042"), onClick: () => chrome.downloads.show(boot.downloadId) }
        : { label: t("main_043"), onClick: () => openNative() },
    ],
    details: t("main_031", decodeURI(fileUrl)),
  });
}

// ---------------------------------------------------------------------------
// Chrome 標準ビューアで開く
// ---------------------------------------------------------------------------
async function openNative() {
  if ((current.arranged || current.converted) && app.pdfDocument) {
    // 整えたスキャンの PDF・コミックから作った PDF: 同じ内容を新しいタブの Chrome 標準ビューアで開く(このタブはそのまま)
    if (pageEditor.dirty || hasEdits()) {
      await openEditedInNative();
      return;
    }
    const data = await app.pdfDocument.getData();
    const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
    window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    toast.show(current.converted ? t("main_044") : t("main_045"), { duration: 5000 });
    return;
  }
  if (current.kind === "url" && /^(https?|file):/i.test(current.url || "")) {
    // このタブを Chrome 標準ビューアに切り替える(編集した内容は持っていけない)
    if (!(await pageEditor.guard(t("main_046")))) {
      return;
    }
    const page = app.pdfDocument ? app.pdfViewer.currentPageNumber : 1;
    const base = current.url.split("#", 1)[0];
    const target = page > 1 ? `${base}#page=${page}` : current.url;
    try {
      const res = await chrome.runtime.sendMessage({ type: "open-native", url: target });
      if (!res?.ok) {
        throw new Error(res?.error || "unknown");
      }
    } catch (e) {
      toast.show(t("main_047"), { kind: "error" });
      console.error(e);
    }
    return;
  }
  // ファイルを選んで開いた場合: 同じ内容を新しいタブの Chrome 標準ビューアで開く
  let blobUrl = current.kind === "file" ? current.url : null;
  if (!blobUrl && app.pdfDocument) {
    const data = await app.pdfDocument.getData();
    blobUrl = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
  }
  if (blobUrl) {
    window.open(blobUrl, "_blank");
    toast.show(
      pageEditor.dirty
        ? t("main_048")
        : t("main_049"),
      { duration: pageEditor.dirty ? 7000 : 4000 }
    );
  }
}

document.getElementById("shOpenNative").addEventListener("click", () => openNative());
// 0.22.0: 補助プログラムがあるかを一度確かめておく(右クリックのコピーの名前を「コピー」「保存」から選ぶため)
import("./file-clipboard.js").then(m => m.helperStatus()).catch(() => {});
// 0.22.0: 検索のボタン(Ctrl+F を知らなくても検索できるように)
document.getElementById("shFindBtn").addEventListener("click", () => {
  if (app.pdfDocument) {
    app.findBar?.toggle();
  }
});

// ---------------------------------------------------------------------------
// ダウンロード・印刷
// ---------------------------------------------------------------------------
const downloadButton = document.getElementById("shDownload");
const downloadMenu = new PopupMenu({
  anchor: downloadButton,
  items: () => {
    const items = [];
    if (hasEdits()) {
      items.push({ label: t("main_050"), hint: t("main_051"), onSelect: () => pageEditor.save() });
    }
    if (current.arranged) {
      // 0.3: 整えたスキャンの PDF を表示しているとき
      items.push({
        label: hasEdits() ? t("main_052") : t("main_053"),
        hint: t("main_054"),
        onSelect: () => scanArranger.saveArranged(),
      });
      items.push({ label: t("main_055"), onSelect: () => scanArranger.saveOriginal() });
    } else if (current.converted) {
      // 0.4: コミック・画像の EPUB を PDF にしたもの
      items.push({
        label: hasEdits() ? t("main_056") : t("main_057"),
        hint: t("main_058"),
        onSelect: () => saveConvertedPdf(),
      });
      items.push({ label: t("main_059", current.converted.sourceName), onSelect: () => ebookRouter.saveSource() });
    } else {
      items.push({ label: hasEdits() ? t("main_060") : t("save_plain"), onSelect: () => app.download() });
    }
    if (app.pdfDocument) {
      // 0.22.0: ページ・画質を選んで PDF に保存する(これまでは「印刷・PDF保存」の画面にあった)
      items.push({ label: t("save_pages"), hint: t("save_pages_hint"), onSelect: () => outputDialog.open({ mode: "save" }) });
      items.push({ label: t("main_061"), hint: t("main_062"), onSelect: () => convertDialog.open() });
    }
    return items;
  },
});
/** 元の PDF から変えたところがある(ページの削除・書き込み・フォームの入力。保存したかどうかは問わない) */
function hasEdits() {
  const doc = app.pdfDocument;
  return !!doc && (pageEditor.dirty || pageEditor.title !== null || isRearranged(doc) || (doc.annotationStorage?.size || 0) > 0);
}

// 0.4.2: 左上の名前をクリックして、文書の名前(PDF の題名)を付け直す。保存するときに PDF に書き込む
toolbar.getTitleOverride = () => pageEditor.title;
toolbar.onRename = title => {
  const before = pageEditor.title;
  pageEditor.setTitle(title);
  if (pageEditor.title === before) {
    return;
  }
  app.setTitle();
  toast.show(
    pageEditor.title === null ? t("main_063") : t("main_064", pageEditor.title),
    { duration: 5000, action: { label: t("hUndo"), onClick: () => toolbar.onRename(before) } }
  );
};
downloadButton.addEventListener("click", () => {
  if (!app.pdfDocument) {
    return;
  }
  // 0.22.0: 保存のしかた(そのまま・ページを選んで・ほかの形式で)は、いつもこのメニューから選ぶ
  // (Ctrl+S は、これまでどおり、編集していなければ元の PDF をそのまま保存する)
  downloadMenu.toggle();
});

// 「保存」ボタン: 保存していない変更があるときだけ出す
const saveButton = document.getElementById("shSaveEdits");
saveButton.addEventListener("click", () => pageEditor.save());
pageEditor.onChange(() => {
  const wasHidden = saveButton.hidden;
  saveButton.hidden = !pageEditor.dirty;
  saveButton.disabled = pageEditor.saving;
  if (wasHidden !== saveButton.hidden) {
    toolbar.fitToWidth();
  }
  app.setTitle();
});

// Ctrl+S: 編集していれば保存先を選んで保存、していなければ元の PDF を保存(PDF.js の保存の代わり)
window.addEventListener(
  "keydown",
  e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.key !== "s" && e.key !== "S") || !app.pdfDocument) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (pageEditor.dirty) {
      pageEditor.save();
    } else if (hasEdits() || current.arranged || current.converted) {
      downloadMenu.open();
    } else {
      app.download();
    }
  },
  true
);

document.getElementById("shPrint").addEventListener("click", () => app.triggerPrinting());

// 通常の印刷とPDF保存は同じ設定画面を使い、製本はそこから追加できる。
const pdfjsPrint = app.triggerPrinting.bind(app);
const outputDialog = new OutputDialog({
  app, pageEditor, docSource, toast, getSettings, hasEdits, saveSettings,
  onBookbinding: () => bindDialog.open(),
  onFallback: quality => {
    window.PDFViewerApplicationOptions.set("printResolution", quality === "standard" ? 150 : 300);
    pdfjsPrint();
  },
});
bindDialog.onNormalOutput = () => outputDialog.open();
app.triggerPrinting = () => outputDialog.open();
boot.printHandler = () => {
  if (!app.pdfDocument) { return false; }
  outputDialog.open();
  return true;
};
app.eventBus.on("documentinit", () => removePrintFrame());

/**
 * ページを画像にして印刷するときの解像度。PDF.js は印刷を始めるときにこの値を読む
 * (元の PDF で印刷 以外の印刷ボタン・Ctrl+P と、ブラウザのメニューからの印刷)。
 * 元の PDF で印刷 の設定でブラウザのメニューから印刷したときは、高画質(300dpi)にする。
 */
function updatePrintResolution() {
  const count = viewPageCount(app.pdfDocument);
  const q = settings.printQuality;
  const dpi = q === "high" || q === "max" || (q === "auto" && count > 0 && count <= 50) ? 300 : 150;
  window.PDFViewerApplicationOptions.set("printResolution", dpi);
  return dpi;
}
app.eventBus.on("documentloaded", () => updatePrintResolution());
app.eventBus.on("pagesedited", () => updatePrintResolution());

// 印刷の準備中ダイアログに「Chrome標準ビューアで印刷」を追加(巨大なPDFで遅い・崩れるとき用)
{
  const dialog = document.getElementById("printServiceDialog");
  const row = dialog.querySelector(".buttonRow");
  const note = document.createElement("p");
  note.className = "sh-print-note";
  note.textContent = t("main_065");
  const b = document.createElement("button");
  b.type = "button";
  b.className = "secondaryButton";
  b.textContent = t("main_066");
  b.addEventListener("click", () => {
    document.getElementById("printCancel").click();
    openNativeForPrint();
  });
  row.prepend(b);
  dialog.insertBefore(note, row);
}

async function openNativeForPrint() {
  // ページを削除したり書き込んだりしていれば、その内容を反映した PDF を新しいタブの Chrome 標準ビューアで開く
  // (元の PDF に切り替えると、削除したページも印刷され、書き込みは印刷されないため)
  if (app.pdfDocument && (hasEdits() || current.arranged || current.converted)) {
    if (hasEdits()) {
      await openEditedInNative();
    } else {
      await openNative();
      toast.show(t("main_067"), { duration: 6000 });
    }
    return;
  }
  if (current.kind === "url") {
    toast.show(t("main_068"), { duration: 2500 });
    setTimeout(() => openNative(), 900);
  } else {
    openNative();
    toast.show(t("main_067"), { duration: 6000 });
  }
}

/** 編集した内容を反映した PDF を、新しいタブの Chrome 標準ビューアで開く(このタブの編集はそのまま) */
async function openEditedInNative() {
  const busy = toast.show(t("main_069"), { duration: 0 });
  try {
    pageEditor.sweepDeletedEditors();
    const bytes = await pageEditor.buildEditedBytes(app.pdfDocument);
    busy();
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    toast.show(
      t("vwPrintOpenedNative"),
      { duration: 9000 }
    );
  } catch (e) {
    busy();
    console.error(e);
    toast.show(t("vwPdfFailed", e.message || e), { kind: "error", duration: 8000 });
  }
}

// ---------------------------------------------------------------------------
// 表示モード(製本表示・見開き・単ページ)と綴じ方向
// ---------------------------------------------------------------------------
// 表示モードは一覧から直接選ぶ。狭い画面では同じ項目をその他の操作にも出す。
const viewModeButton = document.getElementById("shViewMode");
const bindDirButton = document.getElementById("shBindDir");
const viewModeItems = () => ["single", "book", "spread"].map(mode => ({
  label: VIEW_MODES[mode].label,
  icon: VIEW_MODES[mode].icon,
  hint: VIEW_MODES[mode].detail,
  checked: book.mode === mode,
  radio: true,
  disabled: !app.pdfDocument,
  onSelect: () => {
    book.setMode(mode);
    rememberDocView({ mode });
  },
}));
const viewModeMenu = new PopupMenu({ anchor: viewModeButton, align: "center", items: viewModeItems });
viewModeButton.addEventListener("click", () => viewModeMenu.toggle());
bindDirButton.addEventListener("click", () => {
  const next = book.direction === "rtl" ? "ltr" : "rtl";
  changeDirection(next);
  toast.show(next === "rtl" ? t("vwSetRtl") : t("vwSetLtr"), { duration: 2500 });
});

// ---------------------------------------------------------------------------
// 0.22.0: 綴じ方向と表示モードを PDF ごとに覚える(ツールバーで変えても、ほかの PDF の既定は変えない。
// 漫画を右綴じにしたあとに開いた横書きの資料まで右綴じになっていた)。はじめて開く PDF は設定の値で開く
// ---------------------------------------------------------------------------
const DOC_VIEW_KEY = "docViewPrefs";
const DOC_VIEW_MAX = 500;
let docViewKey = null;

async function rememberDocView(patch) {
  const doc = app.pdfDocument;
  if (!doc || current.arranged || current.converted) {
    return;
  }
  const key = docViewKey || (await docSource.key(doc).catch(() => null));
  if (!key || app.pdfDocument !== doc) {
    return;
  }
  try {
    const all = (await chrome.storage.local.get(DOC_VIEW_KEY))[DOC_VIEW_KEY] || {};
    all[key] = { ...(all[key] || {}), ...patch, t: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > DOC_VIEW_MAX) {
      keys.sort((a, b) => (all[a].t || 0) - (all[b].t || 0));
      for (const k of keys.slice(0, keys.length - DOC_VIEW_MAX)) {
        delete all[k];
      }
    }
    await chrome.storage.local.set({ [DOC_VIEW_KEY]: all });
  } catch (e) {
    console.warn("[製本ビューア] 表示の向きを覚えられませんでした", e);
  }
}

app.eventBus.on("documentloaded", async () => {
  docViewKey = null;
  const doc = app.pdfDocument;
  if (!doc || current.arranged || current.converted) {
    return;
  }
  const key = await docSource.key(doc).catch(() => null);
  if (!key || app.pdfDocument !== doc) {
    return;
  }
  docViewKey = key;
  const pref = ((await chrome.storage.local.get(DOC_VIEW_KEY))[DOC_VIEW_KEY] || {})[key];
  if (!pref || app.pdfDocument !== doc) {
    return;
  }
  if ((pref.direction === "ltr" || pref.direction === "rtl") && pref.direction !== book.direction) {
    book.setDirection(pref.direction);
  }
  if (["single", "book", "spread"].includes(pref.mode) && pref.mode !== book.mode) {
    book.setMode(pref.mode);
  }
});

function changeDirection(direction) {
  book.setDirection(direction);
  rememberDocView({ direction });
  // 0.3: スキャンを整えて表示していれば、新しい綴じ方向で並べ直す
  scanArranger.onDirectionChanged(direction);
  // 0.4: コミックの見開きの画像を分けていれば、新しい綴じ方向で作り直す
  ebookRouter.onDirectionChanged(direction).catch(e => console.error(e));
}

function updateViewButtons() {
  const m = VIEW_MODES[book.mode] || VIEW_MODES.book;
  setIcon(viewModeButton, m.icon);
  viewModeButton.title = t("tbViewModeTitle", m.label, m.detail);
  viewModeButton.setAttribute("aria-label", t("tbViewModeAria", m.label));
  viewModeButton.dataset.mode = book.mode;
  const rtl = book.direction === "rtl";
  setIcon(bindDirButton, rtl ? "bind-rtl" : "bind-ltr");
  bindDirButton.title = rtl
    ? t("tbBindRtlTitle")
    : t("tbBindLtrTitle");
  bindDirButton.setAttribute("aria-label", rtl ? t("tbBindRtlAria") : t("tbBindLtrAria"));
  bindDirButton.dataset.direction = book.direction;
}
book.onChange(() => updateViewButtons());
updateViewButtons();

// ---------------------------------------------------------------------------
// ⋮ メニュー
// 0.5: 「ファイルを開く」「PDFを閉じる」「回転」「表示中のページをコピー」「元のリンク・ファイルの場所をコピー」「ページを選ぶ」は
// メニューから外した(Ctrl+O・Ctrl+[・Ctrl+]・コピーのショートカット・ツールバーのボタンは残す)
// ---------------------------------------------------------------------------
const moreButton = document.getElementById("shMore");
const compactScanMenu = new PopupMenu({ anchor: moreButton, items: () => scanChip.items() });
const moreMenu = new PopupMenu({
  anchor: moreButton,
  /**
   * 0.20: 「その他の操作」。ツールバーに出ているボタンと同じものは出さない(画面が狭くてツールバーから
   * はみ出したときだけ、ここに出す)。種類ごとに見出しを付け、空の見出しは出さない。
   */
  items: () => {
    const hasDoc = !!app.pdfDocument;
    const handOn = app.pdfCursorTools?.activeTool === 1;
    const compact = id => {
      const el = document.getElementById(id);
      return !!el && !el.hidden && !el.getClientRects().length;
    };
    const scanInMenu = compact("shScan");
    const sections = [
      [t("mm2_sec_tools"), [
        // 0.22.0: ファイルを開く(Ctrl+O)を、メニューからも使えるようにする
        { label: t("mm2_open"), icon: "folder-open", shortcut: "Ctrl+O", onSelect: () => openFilePicker() },
        compact("shFindBtn") && { label: t("mm2_find"), icon: "search", shortcut: "Ctrl+F", disabled: !hasDoc, onSelect: () => app.findBar?.open() },
        { label: t("mm2_tools"), icon: "layers", hint: t("mm2_tools_hint"), onSelect: () => toolHome.open() },
        hasDoc && { label: t("mm2_region"), icon: "present", onSelect: () => regionCapture.start() },
        {
          label: scanInMenu ? t("mmScanActions") : t("mmScanCleanup"),
          icon: "scan-split",
          disabled: !hasDoc || !scanArranger.base || scanArranger.state === "busy",
          hint: t("mm2_scan_hint"),
          onSelect: () => (scanInMenu ? compactScanMenu.open() : scanDialog.open()),
        },
        { label: t("mm2_convert"), icon: "file-zip", disabled: !hasDoc, hint: t("mm2_convert_hint"), onSelect: () => convertDialog.open() },
      ]],
      [t("mm2_sec_view"), [
        ...(compact("shViewMode") ? viewModeItems() : []),
        compact("shBindDir") && { label: book.direction === "rtl" ? t("mmSwitchLtr") : t("mmSwitchRtl"), icon: "bind-ltr", disabled: !hasDoc, onSelect: () => changeDirection(book.direction === "rtl" ? "ltr" : "rtl") },
        ...(compact("shFit") ? [{ label: t("tbFitPage"), icon: "fit-page-height", disabled: !hasDoc, onSelect: () => book.fitPageCentered() }, { label: t("tbFitWidth"), icon: "fit-page-width", disabled: !hasDoc, onSelect: () => (app.pdfViewer.currentScaleValue = "page-width") }] : []),
        ...(compact("shZoomIn") ? [{ label: t("mmZoomIn"), icon: "add", disabled: !hasDoc, onSelect: () => app.zoomIn() }, { label: t("mmZoomOut"), icon: "remove", disabled: !hasDoc, onSelect: () => app.zoomOut() }] : []),
        compact("shRotate") && { label: t("mmRotate"), icon: "rotate-ccw", disabled: !hasDoc, onSelect: () => rotateButton.open(moreButton) },
        { label: t("mmFirstPage"), icon: "first-page", shortcut: "Home", disabled: !hasDoc, onSelect: () => (app.page = 1) },
        { label: t("mmLastPage"), icon: "last-page", shortcut: "End", disabled: !hasDoc, onSelect: () => (app.page = app.pagesCount) },
        {
          label: handOn ? t("mm2_text_tool") : t("mm2_hand_tool"),
          icon: handOn ? "text-cursor" : "hand",
          disabled: !hasDoc,
          onSelect: () => app.eventBus.dispatch("switchcursortool", { source: window, tool: handOn ? 0 : 1 }),
        },
        { label: t("mm2_present"), icon: "present", shortcut: "Ctrl+Alt+P", disabled: !hasDoc || !app.supportsFullscreen, onSelect: () => app.requestPresentationMode() },
      ]],
      // 0.22.0: 画面が狭くてツールバーから消えた書き込みのボタン(テキスト・描画・元に戻す・やり直す)も、ここから使えるようにする
      [t("mm2_sec_annot"), [
        ...(compact("shTextAnnot") || compact("shUndo")
          ? [
              ["shTextAnnot", "hAddText", "text-fields"],
              ["shDrawAnnot", "hDraw", "gesture"],
              ["shUndo", "hUndo", "undo"],
              ["shRedo", "hRedo", "redo"],
            ].map(([id, key, icon]) => {
              const el = document.getElementById(id);
              return { label: t(key), icon, disabled: !el || el.disabled, onSelect: () => el.click() };
            })
          : []),
      ]],
      [t("mm2_sec_pages"), [
        { label: t("mm2_add_visible"), icon: "collect", disabled: !hasDoc, onSelect: () => collection.addCurrentPages([app.page]) },
        compact("shCollect") && { label: t("mm2_collection", collection.count), icon: "collect", onSelect: () => collectPanel.open() },
        settings.bindingEnabled && { label: t("mm2_roles"), icon: "label", disabled: !hasDoc, onSelect: () => rolesPanel.open() },
      ]],
      [t("mm2_sec_output"), [
        // 0.22.0: 詳細設定で印刷ボタンを隠したときも、ここから印刷できる(説明の文のとおり)
        (compact("shPrint") || document.getElementById("shPrint").hidden) && { label: t("mmPrint"), icon: "print", disabled: !hasDoc, onSelect: () => app.triggerPrinting() },
        settings.bindingEnabled && compact("shBindOutput") && { label: t("mmBookletExport"), icon: "bind-output", disabled: !hasDoc, onSelect: () => bindDialog.open() },
        compact("shOpenNative") && { label: t("hOpenNative"), icon: "open-native", disabled: !hasDoc && current.kind !== "url", onSelect: () => openNative() },
        compact("shOpenNative") && { label: t("mmPrintNative"), icon: "print", disabled: !hasDoc && current.kind !== "url", hint: t("mmPrintNativeHint"), onSelect: () => openNativeForPrint() },
      ]],
      [t("mm2_sec_info"), [
        compact("shSource") && !document.getElementById("shSource").disabled && { label: t("mmCopySource"), icon: "link", onSelect: () => sourceMenu.open(moreButton) },
        { label: t("mm2_docprops"), icon: "info", disabled: !hasDoc, onSelect: () => app.pdfDocumentProperties?.open() },
        settings.perfLog && { label: t("mmSpeedLog"), icon: "speed", disabled: !perf.done, onSelect: () => perf.render() },
        // 0.22.0: 使い方(初回案内の画面)に、ビューアの中から戻れるようにする
        { label: t("mm2_help"), icon: "help", onSelect: () => window.open(chrome.runtime.getURL("welcome/welcome.html"), "_blank") },
        { label: t("mm2_options"), icon: "settings", onSelect: () => chrome.runtime.openOptionsPage() },
      ]],
    ];
    const items = [];
    for (const [header, list] of sections) {
      const shown = list.filter(Boolean);
      if (!shown.length) {
        continue;
      }
      if (items.length) {
        items.push({ separator: true });
      }
      items.push({ header }, ...shown);
    }
    return items;
  },
});
moreButton.addEventListener("click", () => moreMenu.toggle());

// ---------------------------------------------------------------------------
// 検索バー
// ---------------------------------------------------------------------------
{
  document.getElementById("shFindClose").addEventListener("click", () => app.findBar?.close());
  const toggle = document.getElementById("shFindOptionsToggle");
  const options = document.getElementById("shFindOptions");
  toggle.addEventListener("click", () => {
    options.hidden = !options.hidden;
    toggle.setAttribute("aria-expanded", options.hidden ? "false" : "true");
    toggle.classList.toggle("sh-pressed", !options.hidden);
  });
}

// ---------------------------------------------------------------------------
// 0.19.3: 製本ビューアのダイアログ(ページ収集の編集画面・製本・PDFツールなど)の中のキー操作とホイールは、
// 後ろのビューアに届けない。PDF.js はキー操作・ホイールを window で受け取るため、ダイアログの中で
// 拡大縮小・スクロールすると、後ろの PDF まで拡大縮小・スクロールしてしまっていた。
// (ダイアログ自身の処理は、この手前の要素で済んでいる)
// ---------------------------------------------------------------------------
const insideDialog = e => !!e.target?.closest?.("dialog[open]");
document.addEventListener("keydown", e => {
  if (!insideDialog(e)) {
    return;
  }
  e.stopPropagation();
  // PDF.js がふだん止めている Chrome 自体の拡大縮小・保存・開くも止める(コピー・貼り付けなどはそのまま)
  if ((e.ctrlKey || e.metaKey) && !e.altKey && ["+", "=", "-", "_", "0", ";", "s", "S", "o", "O"].includes(e.key)) {
    e.preventDefault();
  }
});
document.addEventListener(
  "wheel",
  e => {
    if (!insideDialog(e)) {
      return;
    }
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault(); // Chrome 自体の拡大縮小をしない(拡大できる所は、その場所が自分で処理する)
    }
  },
  { passive: false }
);

// ---------------------------------------------------------------------------
// キーボードショートカット(Chrome 標準ビューアに合わせて追加するもの)
//   Ctrl+[ 反時計回り / Ctrl+] 時計回り / Ctrl+\ 幅・ページに合わせるの切り替え
// ---------------------------------------------------------------------------
window.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !app.pdfDocument) {
    return;
  }
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) {
    return;
  }
  if (e.key === "[") {
    app.rotatePages(-90);
  } else if (e.key === "]") {
    app.rotatePages(90);
  } else if (e.key === "\\" || e.code === "Backslash" || e.code === "IntlYen" || e.code === "IntlRo") {
    toolbar.toggleFit();
  } else {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
});

// ---------------------------------------------------------------------------
// 右綴じのときは、← で次のページ、→ で前のページ(右綴じの本は左へめくって読み進めるため)
// 拡大して横にスクロールできるときは、PDF.js と同じく矢印キーで横にスクロールする
// ---------------------------------------------------------------------------
window.addEventListener(
  "keydown",
  e => {
    if (book.direction !== "rtl" || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !app.pdfDocument || e.defaultPrevented) {
      return;
    }
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) {
      return;
    }
    // サイドバー・検索バー・メニュー・パネル・書き込みの上では、それぞれの矢印キーの動きのままにする
    if (t?.closest?.("#viewsManager, #findbar, .sh-popup, dialog, #shAnnotPanel, #shCollectPanel, #shRolesPanel, .annotationEditorLayer")) {
      return;
    }
    if (document.querySelector("#shPopupLayer > .sh-popup:not([hidden])")) {
      return;
    }
    const viewer = app.pdfViewer;
    // 書き込みの道具を使っているとき(選んだ書き込みを矢印キーで動かす)は入れ替えない
    if ((viewer.annotationEditorMode ?? 0) > 0) {
      return;
    }
    if (viewer.isHorizontalScrollbarEnabled && viewer.currentScaleValue !== "page-fit" && !viewer.isInPresentationMode) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "ArrowLeft") {
      viewer.nextPage();
    } else {
      viewer.previousPage();
    }
  },
  true
);

// ---------------------------------------------------------------------------
// コピーのショートカット(既定 Ctrl+Shift+C。詳細設定で変更可)
//   サムネイルを複数選んでいれば選んだページ、そうでなければマウスの下のページ(無ければ表示中のページ)
// ---------------------------------------------------------------------------
{
  let pointer = null;
  document.addEventListener(
    "pointermove",
    e => {
      pointer = { x: e.clientX, y: e.clientY };
    },
    { passive: true }
  );
  window.addEventListener(
    "keydown",
    e => {
      if (!app.pdfDocument || !matchesShortcut(e, settings.aiCopyShortcut)) {
        return;
      }
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (thumbSelection.size) {
        pageCopy.copyPages(thumbSelection.pages());
        return;
      }
      let pageNumber = app.page;
      if (pointer) {
        const el = document.elementFromPoint(pointer.x, pointer.y)?.closest?.(".page[data-page-number]");
        if (el) {
          pageNumber = Number(el.dataset.pageNumber);
        }
      }
      pageCopy.copySinglePage(pageNumber);
    },
    true
  );
}

// 最初のページを表示し終えて手が空いたら、文書の指紋を計算しておく(収集済みかどうかの表示に使う)
app.eventBus.on("documentloaded", () => {
  collectPanel.update();
  const doc = app.pdfDocument;
  const run = () => {
    if (doc === app.pdfDocument) {
      docSource.key(doc).catch(() => {});
    }
  };
  if ("requestIdleCallback" in window) {
    requestIdleCallback(run, { timeout: 4000 });
  } else {
    setTimeout(run, 1500);
  }
});

// ---------------------------------------------------------------------------
// ドラッグ&ドロップ
// ---------------------------------------------------------------------------
setupDropZone({
  onFile: file => {
    if (!file) {
      toast.show(t("main_070"), { kind: "error" });
      return;
    }
    app.open({ url: URL.createObjectURL(file), originalUrl: encodeURIComponent(file.name) });
  },
  onUrl: async url => {
    if (/^(https?|file):/i.test(url)) {
      if (!(await pageEditor.guard(t("main_013")))) {
        return;
      }
      location.href = viewerUrlFor(url);
    }
  },
});

// ---------------------------------------------------------------------------
// 設定の変更をその場で反映
// ---------------------------------------------------------------------------
onSettingsChanged(next => {
  const prev = settings;
  settings = next;
  if (next.theme !== prev.theme) {
    applyThemePreference(next.theme);
  }
  // 設定の綴じ方向を変えたときだけ合わせる(コミック・整えたスキャンで一時的に変えている向きを、ほかの設定の変更で戻さない)
  if (next.bindingDirection !== prev.bindingDirection && next.bindingDirection !== book.direction) {
    book.setDirection(next.bindingDirection);
  }
  if (JSON.stringify(next.bindRoleItems) !== JSON.stringify(prev.bindRoleItems)) {
    applyRoleItems(next.bindRoleItems);
    // 0.9.2: 削除した項目を付けていたページを、役割の無いページ(本文)に戻す
    pageRoles.pruneUnknownRoles().catch(e => console.warn("[製本ビューア] 削除した項目のページ役割を片付けられませんでした", e));
    pageRoles.emit();
    bindDialog.onRoleItemsChanged();
  }
  if (next.rotateStep !== prev.rotateStep) {
    rotateButton.update();
  }
  if (next.perfLog !== prev.perfLog) {
    perf.setEnabled(next.perfLog);
  }
  if (next.printQuality !== prev.printQuality) {
    updatePrintResolution();
  }
  // 印刷ボタン・製本機能の変更を開いている画面にも反映する
  if (next.bindingEnabled !== prev.bindingEnabled || next.printButtonVisible !== prev.printButtonVisible) {
    applyFeatureButtons();
    outputDialog.updateFeatureVisibility();
    if (!next.bindingEnabled) { bindDialog.close(); }
  }
});

// サイドバーの開閉・ページの読み込み状態に応じた体裁
app.eventBus.on("documentloaded", () => document.body.classList.add("sh-document-loaded"));
// 0.19.1: ページの間の隙間を倍率に合わせる(100% 以上は 8px、縮小すると最小 2px)
const updatePageGap = scale => {
  const gap = Math.max(2, Math.min(8, Math.round(8 * (Number(scale) || 1))));
  app.pdfViewer?.viewer?.style.setProperty("--sh-page-gap", `${gap}px`);
};
app.eventBus.on("scalechanging", ({ scale }) => updatePageGap(scale));
app.eventBus.on("pagesinit", () => updatePageGap(app.pdfViewer.currentScale));

// ---------------------------------------------------------------------------
// 起動
// ---------------------------------------------------------------------------
await openInitial();

// 開発時の確認用(テストから参照する)
window.__seihonViewer = {
  app,
  /** 0.19: PDF ツールの結果をビューアで開く(tool-kit.js) */
  openPdf: openPdfInViewer,
  book,
  toolbar,
  annotations,
  perf,
  docSource,
  pageCopy,
  /** 0.1 までの名前(試験・互換用) */
  aiCopy: pageCopy,
  collection,
  collectPanel,
  thumbSelection,
  pageRoles,
  sourceMenu,
  scanArranger,
  scanDialog,
  ebookRouter,
  convertDialog,
  rolesPanel,
  bindDialog,
  outputDialog,
  pageEditor,
  contextMenu,
  get current() {
    return current;
  },
};
