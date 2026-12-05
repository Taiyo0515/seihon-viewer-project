/**
 * 詳細設定画面。変更はその場で chrome.storage.local に保存する。
 */

import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSiteList,
  onSettingsChanged,
  resetSettings,
  saveSettings,
} from "../common/settings.js";
import { RESERVED_SHORTCUTS, shortcutFromEvent } from "../common/shortcut.js";
import {
  clearCollection,
  clearRoles,
  clearScanData,
  scanCacheCount,
  collectionCount,
  deleteRoles,
  listRoles,
  onDataChanged,
  storageUsage,
} from "../common/db.js";
import { BACKUP_MAX_BYTES, applyBackup, createBackup, describeBackup, parseBackup } from "../common/backup.js";
import { saveFile, timestampForFileName } from "../common/files.js";
import { ROLES, ROLE_LABEL, applyRoleItems } from "../viewer/roles.js";
import { buildRoleItemsEditor } from "../viewer/ui/role-items-editor.js";
import { applyThemePreference } from "../viewer/theme.js";
import { HELPER_PERMISSION, helperStatus } from "../viewer/file-clipboard.js";

const RADIO_SETTINGS = [
  "launchMode",
  "initialView",
  "bindingDirection",
  "uiTheme",
  "theme",
  "printQuality",
  "guardOriginalFile",
  "aiCopySingle",
  "aiCopyMulti",
  "copyImagesAs",
  "imageQuality",
  "bindBlankPosition",
  "bindDuplex",
  "bindSizeRef",
  "bindObiOutput",
  "comicDirection",
  "scanDirection",
  "scanFirstPage",
  "scanDeskew",
];
const CHECK_SETTINGS = ["bindingEnabled", "printButtonVisible", "openLocalFiles", "restorePosition", "guardEnabled", "perfLog", "collectClearAfterExport", "bindImpose", "scanTrim", "comicSplitSpreads", "openLocalEbooks", "bindPreviewSheets", "scanDebugShow"];
const SELECT_SETTINGS = [
  "bindPaper",
  "bindUseObiFront",
  "bindUseObiBack",
  "bindUseObi",
  "bindUseFlapFront",
  "bindUseFlapBack",
  "bindUseBookmark",
];
const TEXT_SETTINGS = ["bindNameSuffix", "bindObiSuffix"];
const NUMBER_SETTINGS = { imageDpi: [100, 1200], collectLimitMB: [50, 20000] };

const $ = id => document.getElementById(id);
let toastTimer = 0;

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 1800);
}

/** 画面に設定値を反映する */
function render(settings) {
  currentSettings = settings;
  renderEasySettings(settings);
  for (const name of RADIO_SETTINGS) {
    for (const input of document.querySelectorAll(`input[name="${name}"]`)) {
      input.checked = input.value === settings[name];
    }
  }
  for (const id of CHECK_SETTINGS) {
    $(id).checked = !!settings[id];
  }
  // 0.22.0: 「ボタンを押したときだけ開く」のときは効かない設定(自動で開く系)を、押せない表示にする(値は消さない)
  {
    const manual = settings.launchMode === "manual";
    const deps = ["autoExcludeSites", "openLocalFiles", "openLocalEbooks", "guardEnabled"].map(id => $(id))
      .concat([$("guardExcludeSites")], [...document.querySelectorAll('input[name="guardOriginalFile"]')]);
    for (const el of deps) {
      if (!el) {
        continue;
      }
      el.disabled = manual;
      const row = el.closest("label") || el;
      row.classList.toggle("is-off", manual);
      row.title = manual ? t("opt2_manualOff") : "";
    }
  }
  // 製本の設定は機能を有効にしたときだけ表示する。値は消さず保持する。
  for (const el of document.querySelectorAll("[data-binding-settings]")) {
    el.hidden = !settings.bindingEnabled;
  }
  for (const id of Object.keys(NUMBER_SETTINGS)) {
    if (document.activeElement !== $(id)) {
      $(id).value = String(settings[id]);
    }
  }
  if (!capturing) {
    $("aiCopyShortcutView").textContent = settings.aiCopyShortcut;
  }
  for (const id of SELECT_SETTINGS) {
    $(id).value = settings[id];
  }
  for (const id of TEXT_SETTINGS) {
    if (document.activeElement !== $(id)) {
      $(id).value = settings[id];
    }
  }
  $("bindNameSuffixEcho").textContent = t("options_270", settings.bindNameSuffix, settings.bindNameSuffix);
  $("bindObiSuffixEcho").textContent = t("options_271", settings.bindObiSuffix);
  if (document.activeElement !== $("rotateStep")) {
    $("rotateStep").value = String(settings.rotateStep);
  }
  // 0.5: カバー・表紙・帯などの項目(ほかの画面で変えたときも作り直す)
  applyRoleItems(settings.bindRoleItems);
  const items = JSON.stringify(settings.bindRoleItems);
  if (roleItemsEditor && items !== lastRoleItems) {
    roleItemsEditor.reload();
  }
  lastRoleItems = items;
  for (const input of document.querySelectorAll('input[name="guardOriginalFile"]')) {
    input.disabled = !settings.guardEnabled || settings.launchMode === "manual";
  }
  for (const id of ["autoExcludeSites", "guardExcludeSites"]) {
    if (document.activeElement !== $(id)) {
      $(id).value = settings[id].join("\n");
    }
  }
  $("guardExcludeSites").disabled = !settings.guardEnabled || settings.launchMode === "manual";
  // 「指定する」dpi の目安(A4 の長辺 297mm = 11.69in)
  const dpiEcho = $("imageDpiEcho");
  if (dpiEcho) {
    dpiEcho.textContent = String(Math.round(((Number(settings.imageDpi) || 300) * 11.69) / 10) * 10);
  }
  // dpi の指定は「指定する」のときだけ
  const custom = settings.imageQuality === "custom";
  $("imageCustomOptions").classList.toggle("disabled", !custom);
  for (const input of $("imageCustomOptions").querySelectorAll("input")) {
    input.disabled = !custom;
  }
  applyThemePreference(settings.theme);
}

async function save(patch, message = t("options_272")) {
  await saveSettings(patch);
  toast(message);
}

let capturing = false;
let roleItemsEditor = null;
let lastRoleItems = "";
let currentSettings = null;

function bind() {
  for (const name of RADIO_SETTINGS) {
    for (const input of document.querySelectorAll(`input[name="${name}"]`)) {
      input.addEventListener("change", () => {
        if (input.checked) {
          save({ [name]: input.value });
        }
      });
    }
  }
  for (const id of CHECK_SETTINGS) {
    $(id).addEventListener("change", () => save({ [id]: $(id).checked }));
  }
  for (const [id, [min, max]] of Object.entries(NUMBER_SETTINGS)) {
    $(id).addEventListener("change", async () => {
      const value = Number($(id).value);
      if (!Number.isFinite(value) || value < min || value > max) {
        toast(t("options_273", min, max));
        $(id).value = String((await loadSettings())[id]);
        return;
      }
      await save({ [id]: value });
      if (id === "collectLimitMB") {
        renderCollectUsage();
      }
    });
  }
  bindShortcut();
  $("rotateStep").addEventListener("change", () => save({ rotateStep: Number($("rotateStep").value) }));
  roleItemsEditor = buildRoleItemsEditor($("roleItemsEditor"), {
    getItems: () => currentSettings?.bindRoleItems || DEFAULT_SETTINGS.bindRoleItems,
    save: items => save({ bindRoleItems: items }),
    idPrefix: "optRi",
    notify: toast,
  });
  lastRoleItems = JSON.stringify(currentSettings?.bindRoleItems);
  for (const id of SELECT_SETTINGS) {
    $(id).addEventListener("change", () => save({ [id]: $(id).value }));
  }
  for (const id of TEXT_SETTINGS) {
    $(id).addEventListener("change", async () => {
      const value = $(id).value.trim();
      if (/[\\/:*?"<>|]/.test(value)) {
        toast(t("options_274"));
        $(id).value = (await loadSettings())[id];
        return;
      }
      await save({ [id]: value || DEFAULT_SETTINGS[id] });
    });
  }
  $("collectClear").addEventListener("click", async () => {
    const count = await collectionCount();
    if (!count) {
      toast(t("options_275"));
      return;
    }
    if (!confirm(t("options_276", count))) {
      return;
    }
    await clearCollection();
    toast(t("cpCleared"));
    renderCollectUsage();
  });
  for (const id of ["autoExcludeSites", "guardExcludeSites"]) {
    const el = $(id);
    el.addEventListener("change", async () => {
      const list = normalizeSiteList(el.value);
      el.value = list.join("\n");
      await save({ [id]: list }, list.length ? t("options_277", list.length) : t("options_278"));
    });
  }
  $("resetAll").addEventListener("click", async () => {
    if (!confirm(t("options_279"))) {
      return;
    }
    await resetSettings();
    render({ ...DEFAULT_SETTINGS });
    toast(t("options_280"));
  });
  $("rolesClearAll").addEventListener("click", async () => {
    const list = await listRoles();
    if (!list.length) {
      toast(t("options_281"));
      return;
    }
    if (!confirm(t("options_282", list.length))) {
      return;
    }
    await clearRoles();
    toast(t("options_283"));
  });
  bindBackup();
  bindHelper();
  $("perfCopy").addEventListener("click", copyPerfLogs);
  $("perfClear").addEventListener("click", async () => {
    await chrome.storage.local.remove("perfLogs");
    renderPerfLogs([]);
    toast(t("options_284"));
  });
}

// ---- ショートカットの登録 ----------------------------------------------------
function bindShortcut() {
  const view = $("aiCopyShortcutView");
  const status = $("aiCopyShortcutStatus");
  const change = $("aiCopyShortcutChange");
  const stop = async () => {
    capturing = false;
    view.classList.remove("capturing");
    change.textContent = t("options_112");
    window.removeEventListener("keydown", onKey, true);
    view.textContent = (await loadSettings()).aiCopyShortcut;
  };
  const onKey = async e => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      status.hidden = true;
      await stop();
      return;
    }
    const spec = shortcutFromEvent(e);
    if (!spec) {
      status.hidden = false;
      status.className = "status warn";
      status.textContent = t("options_285");
      return;
    }
    if (RESERVED_SHORTCUTS.has(spec)) {
      status.hidden = false;
      status.className = "status warn";
      status.textContent = t("options_286", spec);
      return;
    }
    await save({ aiCopyShortcut: spec }, t("options_287", spec));
    status.hidden = true;
    await stop();
  };
  change.addEventListener("click", () => {
    if (capturing) {
      stop();
      return;
    }
    capturing = true;
    view.classList.add("capturing");
    view.textContent = t("options_288");
    change.textContent = t("cpCancel");
    status.hidden = true;
    window.addEventListener("keydown", onKey, true);
  });
  $("aiCopyShortcutReset").addEventListener("click", async () => {
    await save({ aiCopyShortcut: DEFAULT_SETTINGS.aiCopyShortcut }, t("options_289", DEFAULT_SETTINGS.aiCopyShortcut));
  });
}

// ---- 補助プログラム(ファイルをクリップボードに入れる) -------------------------
const OS_NAME = { windows: "Windows", mac: "Mac", linux: "Linux" };

// 0.22.0: 補助プログラムを入れるまでの案内。お使いのパソコンの手順だけを出し、いまの段階の手順を目立たせる
function helperOs() {
  const p = String(navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  return p.includes("mac") ? "mac" : p.includes("linux") || p.includes("cros") ? "linux" : "windows";
}

function renderHelperGuide(status) {
  const steps = $("helperRow")?.querySelectorAll(".steps > li");
  if (!steps || steps.length < 3) {
    return;
  }
  const osItems = steps[1].querySelectorAll("ul > li");
  const os = helperOs();
  ["windows", "mac", "linux"].forEach((name, i) => {
    if (osItems[i]) {
      osItems[i].hidden = name !== os;
    }
  });
  const current = status.available ? -1 : status.reason === "permission" ? 0 : status.reason === "not-installed" ? 1 : 2;
  steps.forEach((li, i) => li.classList.toggle("step-now", i === current));
}

async function renderHelper() {
  const el = $("helperStatus");
  const status = await helperStatus();
  renderHelperGuide(status);
  $("helperEnable").hidden = status.reason !== "permission";
  $("helperDisable").hidden = status.reason === "permission";
  $("helperCheck").hidden = status.reason === "permission";
  if (status.available) {
    el.className = "status ok";
    el.textContent = t("opt2_helperOk", OS_NAME[status.os] || status.os || t("options_349"), status.version ? t("options_350", status.version) : "");
  } else if (status.reason === "permission") {
    el.className = "status";
    el.textContent = t("opt2_helperOff");
  } else if (status.reason === "reload") {
    el.className = "status warn";
    el.textContent = t("opt2_helperReload");
  } else if (status.reason === "not-installed") {
    el.className = "status warn";
    el.textContent = t("opt2_helperMissing");
  } else {
    el.className = "status warn";
    el.textContent = t("options_294", status.error || t("options_351"));
  }
}

function bindHelper() {
  $("helperEnable").addEventListener("click", async () => {
    let granted = false;
    try {
      granted = await chrome.permissions.request(HELPER_PERMISSION);
    } catch (e) {
      toast(t("options_295", e?.message || e));
    }
    if (granted) {
      await chrome.storage.local.set({ clipboardHelperEnabled: true });
      toast(t("options_296"));
    }
    renderHelper();
  });
  $("helperCheck").addEventListener("click", async () => {
    $("helperStatus").textContent = t("wChecking");
    await renderHelper();
  });
  $("helperDisable").addEventListener("click", async () => {
    try {
      await chrome.storage.local.set({ clipboardHelperEnabled: false });
      if (!(await chrome.storage.local.get("texLiveLinked")).texLiveLinked) {
        await chrome.permissions.remove(HELPER_PERMISSION);
      }
      toast(t("options_297"));
    } catch (e) {
      toast(t("options_298", e?.message || e));
    }
    renderHelper();
  });
  chrome.permissions.onAdded?.addListener(() => renderHelper());
  chrome.permissions.onRemoved?.addListener(() => renderHelper());
}

// ---- 保存しているページ役割 ---------------------------------------------------
function roleSummary(roles) {
  const counts = new Map();
  for (const role of Object.values(roles || {})) {
    counts.set(role, (counts.get(role) || 0) + 1);
  }
  return ROLES.filter(r => counts.get(r.id))
    .map(r => `${r.label} ${counts.get(r.id)}`)
    .join("、");
}

async function renderRoles() {
  const summary = $("rolesSummary");
  const wrap = $("rolesTableWrap");
  const body = $("rolesBody");
  let list = [];
  try {
    list = await listRoles();
  } catch {
    summary.className = "status warn";
    summary.textContent = t("options_299");
    return;
  }
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  $("backupRolesCount").textContent = String(list.length);
  $("rolesClearAll").disabled = !list.length;
  summary.className = "status";
  summary.textContent = list.length ? t("opt2_rolesSummary", list.length) : t("options_301");
  wrap.hidden = !list.length;
  body.textContent = "";
  for (const rec of list) {
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    name.className = "name";
    name.textContent = rec.name || t("cpNoName");
    name.title = rec.name || "";
    const pages = document.createElement("td");
    pages.className = "num";
    pages.textContent = rec.pages ? String(rec.pages) : "-";
    const roles = document.createElement("td");
    roles.className = "roles";
    roles.textContent = roleSummary(rec.roles);
    roles.title = Object.entries(rec.roles || {})
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([i, r]) => t("options_302", Number(i) + 1, ROLE_LABEL[r] || r))
      .join("\n");
    const when = document.createElement("td");
    when.textContent = rec.updatedAt ? new Date(rec.updatedAt).toLocaleString("ja-JP") : "-";
    const act = document.createElement("td");
    act.className = "act";
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn small danger";
    del.textContent = t("options_303");
    del.setAttribute("aria-label", t("options_304", rec.name || t("ceNoName")));
    del.addEventListener("click", async () => {
      if (!confirm(t("options_305", rec.name || t("ceNoName")))) {
        return;
      }
      await deleteRoles(rec.pdfKey);
      toast(t("options_306"));
    });
    act.append(del);
    tr.append(name, pages, roles, when, act);
    body.append(tr);
  }
}

// ---- 設定の書き出し・読み込み --------------------------------------------------
let pendingBackup = null;

function showBackupStatus(message, kind = "") {
  const el = $("backupStatus");
  el.hidden = !message;
  el.className = `status${kind ? ` ${kind}` : ""}`;
  el.textContent = message || "";
}

function hideBackupPreview() {
  $("backupPreview").hidden = true;
  pendingBackup = null;
}

function bindBackup() {
  $("backupExport").addEventListener("click", async () => {
    const settings = $("backupIncludeSettings").checked;
    const roles = $("backupIncludeRoles").checked;
    if (!settings && !roles) {
      showBackupStatus(t("options_307"), "warn");
      return;
    }
    try {
      const data = await createBackup({ settings, roles });
      const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json" });
      const name = t("options_308", timestampForFileName());
      const res = await saveFile(blob, name);
      if (res.canceled) {
        showBackupStatus(t("options_309"), "warn");
        return;
      }
      if (!res.ok) {
        throw new Error(res.error || t("options_310"));
      }
      const parts = [settings ? t("mmOptions") : null, roles ? t("options_311", data.roles.length) : null].filter(Boolean);
      const where = res.picked ? t("options_312") : t("options_313");
      showBackupStatus(t("options_314", res.fileName || name, parts.join("、"), where), "ok");
    } catch (e) {
      showBackupStatus(t("options_315", e?.message || e), "error");
    }
  });

  const input = $("backupImportFile");
  $("backupImportPick").addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }
    hideBackupPreview();
    if (file.size > BACKUP_MAX_BYTES) {
      showBackupStatus(t("options_316"), "error");
      return;
    }
    let parsed;
    try {
      parsed = parseBackup(await file.text());
    } catch (e) {
      parsed = { ok: false, error: t("options_317", e?.message || e) };
    }
    if (!parsed.ok) {
      showBackupStatus(parsed.error, "error");
      return;
    }
    showBackupStatus("");
    await showBackupPreview(file.name, parsed);
  });
  $("backupImportCancel").addEventListener("click", () => {
    hideBackupPreview();
    showBackupStatus(t("options_318"));
  });
  $("backupImportApply").addEventListener("click", async () => {
    const parsed = pendingBackup;
    if (!parsed) {
      return;
    }
    const settings = $("importSettings").checked;
    const roles = $("importRoles").checked;
    if (!settings && !roles) {
      showBackupStatus(t("options_319"), "warn");
      return;
    }
    try {
      const result = await applyBackup(parsed, { settings, roles });
      hideBackupPreview();
      const parts = [];
      if (settings && parsed.settings) {
        parts.push(result.settings ? t("options_320", result.settings) : t("options_321"));
      }
      if (roles && parsed.roles.length) {
        parts.push(t("options_322", result.roles, result.replacedRoles));
      }
      showBackupStatus(t("options_323", parts.join("、")), "ok");
      toast(t("options_324"));
    } catch (e) {
      showBackupStatus(t("options_317", e?.message || e), "error");
    }
  });
}

async function showBackupPreview(fileName, parsed) {
  const desc = await describeBackup(parsed);
  pendingBackup = parsed;
  $("backupPreviewTitle").textContent = t("options_325", fileName);
  const list = $("backupPreviewList");
  list.textContent = "";
  const add = text => {
    const li = document.createElement("li");
    li.textContent = text;
    list.append(li);
  };
  if (parsed.exportedAt) {
    const when = new Date(parsed.exportedAt);
    add(t("options_326", Number.isNaN(when.getTime()) ? parsed.exportedAt : when.toLocaleString("ja-JP"), parsed.appVersion ? t("options_352", parsed.appVersion) : ""));
  }
  if (parsed.settings) {
    const names = desc.changedLabels;
    add(
      names.length
        ? t("options_327", parsed.settingKeys.length, names.length, names.slice(0, 8).join("、"), names.length > 8 ? t("options_353") : "")
        : t("options_328", parsed.settingKeys.length)
    );
    if (parsed.invalidSettings.length) {
      add(t("options_329", parsed.invalidSettings.length));
    }
  } else {
    add(t("options_330"));
  }
  if (parsed.roles.length) {
    add(t("options_331", parsed.roles.length, desc.newRoles, desc.replacedRoles));
  } else {
    add(t("options_332"));
  }
  if (parsed.skippedRoles) {
    add(t("options_333", parsed.skippedRoles));
  }
  const settingsBox = $("importSettings");
  settingsBox.disabled = !parsed.settings;
  settingsBox.checked = !!parsed.settings;
  const rolesBox = $("importRoles");
  rolesBox.disabled = !parsed.roles.length;
  rolesBox.checked = !!parsed.roles.length;
  $("backupPreview").hidden = false;
  $("backupImportApply").focus();
}

// ---- 収集の保存容量 ----------------------------------------------------------
async function renderCollectUsage() {
  const el = $("collectUsage");
  try {
    const [usage, count, settings] = await Promise.all([storageUsage(), collectionCount(), loadSettings()]);
    const limit = settings.collectLimitMB * 1024 * 1024;
    el.className = usage.total > limit ? "status warn" : "status";
    el.textContent = t("opt2_collectUsage", count, usage.pdfCount, formatBytes(usage.total), formatBytes(limit));
  } catch {
    el.textContent = t("options_299");
  }
}

// ---- 速度ログの一覧 ----------------------------------------------------------
function formatBytes(bytes) {
  if (!bytes) {
    return bytes === 0 ? "0 KB" : "-";
  }
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function renderPerfLogs(logs) {
  const body = $("perfLogBody");
  body.textContent = "";
  if (!logs.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "empty";
    td.textContent = t("options_254");
    tr.append(td);
    body.append(tr);
    return;
  }
  for (const log of logs) {
    const tr = document.createElement("tr");
    const name = (() => {
      try {
        return decodeURIComponent((log.label || "").split(/[/?#]/).filter(Boolean).pop() || log.label || "");
      } catch {
        return log.label || "";
      }
    })();
    const cells = [
      new Date(log.date).toLocaleString("ja-JP"),
      name,
      log.pages ?? "-",
      formatBytes(log.bytes),
      log.firstPageMs != null ? `${log.firstPageMs} ms` : "-",
    ];
    cells.forEach((text, i) => {
      const td = document.createElement("td");
      td.textContent = String(text);
      if (i === 1) {
        td.title = log.label || "";
        td.className = "name";
      }
      if (i >= 2) {
        td.className = "num";
      }
      tr.append(td);
    });
    tr.title = (log.marks || []).map(([n, t]) => `${n}: ${t} ms`).join("\n");
    body.append(tr);
  }
}

async function copyPerfLogs() {
  const { perfLogs = [] } = await chrome.storage.local.get("perfLogs");
  const lines = [t("options_335")];
  for (const l of perfLogs) {
    lines.push(
      [l.date, l.label, l.pages, l.bytes, l.firstPageMs, (l.marks || []).map(([n, t]) => `${n}=${t}`).join(" / ")].join("\t")
    );
  }
  await navigator.clipboard.writeText(lines.join("\n"));
  toast(t("options_336"));
}

// ---- 状態表示 ---------------------------------------------------------------
async function renderStatus() {
  const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
  const el = $("fileAccessStatus");
  el.textContent = "";
  if (fileAccess) {
    el.className = "status ok";
    el.textContent = t("opt2_fileOk");
  } else {
    el.className = "status warn";
    el.append(t("opt2_fileOff"));
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn small";
    b.textContent = t("wOpenExtSettings");
    b.addEventListener("click", () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
    el.append(b);
  }
  $("aboutVersion").textContent = chrome.runtime.getManifest().version;
  try {
    const status = await chrome.runtime.sendMessage({ type: "get-status" });
    $("aboutStatus").textContent = status?.headerConditionSupported
      ? t("opt2_statusOk", status.ruleCount)
      : t("opt2_statusOld");
  } catch {
    $("aboutStatus").textContent = t("options_299");
  }
}

// ---- スキャンの整え(0.3): PDF ごとに覚えている整え方 ------------------------------
const SCAN_CHOICES_KEY = "scanChoices";

async function renderScanChoices() {
  let count = 0;
  let cached = 0;
  try {
    const items = await chrome.storage.local.get(SCAN_CHOICES_KEY);
    count = Object.keys(items[SCAN_CHOICES_KEY] || {}).length;
  } catch {}
  try {
    cached = await scanCacheCount();
  } catch {}
  $("scanChoicesStatus").textContent = count ? t("opt2_scanChoicesCount", count) : t("opt2_scanChoicesNone");
  // 0.21.0: 整え方を覚えていなくても、整えた PDF の控えが残っていれば消せるようにする
  $("clearScanChoices").disabled = !count && !cached;
}

function bindScanChoices() {
  $("clearScanChoices").addEventListener("click", async () => {
    if (!confirm(t("opt2_scanChoicesConfirm"))) {
      return;
    }
    await chrome.storage.local.remove(SCAN_CHOICES_KEY);
    // 0.21.0: 整え方だけでなく、整えた PDF の控え・調べた結果も消す
    try {
      await clearScanData();
    } catch (e) {
      console.warn("[製本ビューア] スキャンの控えを消せませんでした", e);
    }
    toast(t("opt2_scanChoicesCleared"));
    renderScanChoices();
  });
}

// ---- 起動 -------------------------------------------------------------------
import { TEX_ENABLED, connectTexLive, disconnectTexLive, isTexLiveLinked } from "../viewer/tex-live.js";
import { t } from "../common/i18n.js";
let texLinked;
async function showTexLink() {
  texLinked = await isTexLiveLinked();
  $("texLink").textContent = texLinked ? t("options_345") : t("options_241");
  $("texStatus").textContent = texLinked ? t("options_346") : t("options_347");
  $("texLink").disabled = false;
}
$("texLink").onclick = async () => {
  $("texLink").disabled = true;
  try {
    if (texLinked) await disconnectTexLive();
    else await connectTexLive();
    await showTexLink();
  } catch (error) {
    $("texStatus").textContent = error.message;
    $("texLink").disabled = false;
  }
};
if (TEX_ENABLED) {
  void showTexLink();
}
buildEasySettings();
const settings = await loadSettings();
render(settings);
bind();
renderStatus();
renderCollectUsage();
renderRoles();
renderHelper();
// 0.22.0: 補助プログラムを入れて戻ってきたら、確かめ直す
window.addEventListener("focus", () => renderHelper());
renderScanChoices();
bindScanChoices();
onDataChanged(({ kind }) => {
  if (kind === "collection") {
    renderCollectUsage();
  } else if (kind === "roles") {
    renderRoles();
  }
});
const { perfLogs = [] } = await chrome.storage.local.get("perfLogs");
renderPerfLogs(perfLogs);
onSettingsChanged(next => {
  render(next);
  renderStatus();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.perfLogs) {
    renderPerfLogs(changes.perfLogs.newValue || []);
  }
  if (area === "local" && changes[SCAN_CHOICES_KEY]) {
    renderScanChoices();
  }
});

// ---- 0.5: 分類を入口にした画面の切り替え ---------------------------------
// アドレスの # で表示する分類を決める(# なし = 入口、#read など = 分類、#sec-copy など = その項目のある分類を開いて、その項目へ)
const CATEGORIES = ["read", "copy", "scan", "print", "data", "advanced"];

// ---- 0.22.0: かんたん設定(よく使う設定だけを最初に出す。細かい設定の行を写して作り、同じ設定を変える) ----
function buildEasySettings() {
  // 出す設定(この順に並べる)
  const EASY_SETTINGS = ["launchMode", "initialView", "bindingDirection", "theme", "restorePosition", "bindingEnabled"];
  const host = $("easyRows");
  if (!host) {
    return;
  }
  for (const key of EASY_SETTINGS) {
    const source = document.querySelector(`input[name="${key}"], #${key}`)?.closest(".row");
    if (!source) {
      continue;
    }
    const row = source.cloneNode(true);
    row.dataset.easy = key;
    row.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
    row.querySelectorAll("[for]").forEach(el => el.removeAttribute("for"));
    for (const input of row.querySelectorAll("input, select")) {
      if (input.type === "radio") {
        input.name = `easy-${key}`;
      }
      input.disabled = false;
      input.addEventListener("change", () => {
        if (input.type === "radio" && !input.checked) {
          return;
        }
        const value = input.type === "checkbox" ? input.checked : input.value;
        save({ [key]: value });
      });
    }
    host.append(row);
  }
}

function renderEasySettings(settings) {
  for (const row of document.querySelectorAll("[data-easy]")) {
    const key = row.dataset.easy;
    for (const input of row.querySelectorAll("input, select")) {
      if (input.type === "radio") {
        input.checked = input.value === settings[key];
      } else if (input.type === "checkbox") {
        input.checked = !!settings[key];
      } else {
        input.value = String(settings[key]);
      }
    }
  }
}

function route() {
  const hash = decodeURIComponent(location.hash.slice(1));
  let cat = CATEGORIES.includes(hash) ? hash : null;
  let target = null;
  if (!cat && hash) {
    target = document.getElementById(hash);
    cat = target?.closest(".cat")?.dataset.cat || null;
  }
  $("catHome").hidden = !!cat;
  // 0.22.0: かんたん設定は、設定のトップだけに出す
  $("easyHome").hidden = !!cat;
  $("catHomeTitle").hidden = !!cat;
  for (const el of document.querySelectorAll(".cat")) {
    el.hidden = el.dataset.cat !== cat;
  }
  const title = cat ? document.querySelector(`#cat-${cat} h2`)?.textContent.replace(/^\d/, "") : "";
  document.title = cat ? t("opt2_doctitle", title) : t("options_001");
  if (target) {
    target.scrollIntoView({ block: "start" });
    target.classList.add("flash");
    setTimeout(() => target.classList.remove("flash"), 1500);
  } else {
    window.scrollTo(0, 0);
  }
}
window.addEventListener("hashchange", route);
route();
