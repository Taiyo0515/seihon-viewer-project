/**
 * 初回案内画面: ファイルアクセスの許可と Chrome の PDF 設定の確認を促す。
 */

import { loadSettings, saveSettings } from "../common/settings.js";
import { helperStatus } from "../viewer/file-clipboard.js";
import { viewerUrlFor } from "../common/viewer-url.js";
import { applyThemePreference } from "../viewer/theme.js";
import { t } from "../common/i18n.js";

const $ = id => document.getElementById(id);

function setCheck(li, ok, text) {
  const mark = li.querySelector(".mark");
  mark.textContent = ok ? "✓" : "!";
  mark.className = `mark ${ok ? "ok" : "warn"}`;
  li.querySelector(".detail").textContent = text;
}

async function check() {
  const settings = await loadSettings();
  applyThemePreference(settings.theme);

  // Chrome のバージョン(応答ヘッダーを条件にした通信の書き換えは Chrome 128 以降)
  const m = navigator.userAgent.match(/Chrome\/(\d+)/);
  const version = m ? Number(m[1]) : 0;
  let supported = version >= 128;
  try {
    const status = await chrome.runtime.sendMessage({ type: "get-status" });
    if (status) {
      supported = status.headerConditionSupported;
    }
  } catch {}
  setCheck(
    $("checkChrome"),
    supported,
    supported
      ? t("wChromeOk", String(version || ""))
      : t("wChromeOld", version ? String(version) : t("wUnknown"))
  );

  // ファイルアクセス
  const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
  const li = $("checkFile");
  setCheck(
    li,
    fileAccess,
    fileAccess
      ? t("wFileOk")
      : t("wFileNg")
  );
  li.querySelector(".steps").hidden = fileAccess;
  li.querySelector(".buttons").hidden = fileAccess;

  // 0.22.0: 製本機能を使うか(設定の「製本機能を使う」と同じ)
  $("bindingSwitch").checked = !!settings.bindingEnabled;

  // 0.22.0: ファイルのコピーの補助プログラム
  const helper = await helperStatus().catch(() => ({ available: false }));
  const hl = $("checkHelper");
  setCheck(hl, helper.available, helper.available ? t("wHelperOk") : t("wHelperNo"));
  if (!helper.available) {
    hl.querySelector(".mark").className = "mark";
    hl.querySelector(".mark").textContent = "i";
  }
  hl.querySelector(".buttons").hidden = helper.available;
}

$("bindingSwitch").addEventListener("change", () => saveSettings({ bindingEnabled: $("bindingSwitch").checked }));
$("openHelperGuide").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("options/options.html#sec-helper") });
});
// 補助プログラムを入れて戻ってきたら、確かめ直す
window.addEventListener("focus", () => check());

$("openExtSettings").addEventListener("click", () => {
  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
});
$("openPdfSettings").addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://settings/content/pdfDocuments" });
});
$("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("openSample").href = viewerUrlFor(chrome.runtime.getURL("samples/sample-book.pdf"));

check();
