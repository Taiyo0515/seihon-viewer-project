/**
 * 設定とページ役割の書き出し・読み込み(JSON)。
 *
 * 書き出すもの: 詳細設定のすべての項目、PDF ごとのページ役割。
 * 書き出さないもの: 収集したページと元の PDF(大きくなるため)、速度ログ。
 *
 * ファイルの形(formatVersion 1):
 * {
 *   "format": "seihon-viewer-backup", "formatVersion": 1,
 *   "appVersion": "0.0.4", "exportedAt": "2026-10-07T09:30:00.000Z",
 *   "settings": { ...詳細設定... },            // 含めなかった場合は無い
 *   "roles": [ { "pdfKey": "sha256:…:12345", "name": "本.pdf", "pages": 12,
 *                "roles": { "0": "cover", "11": "back" } } ],  // 0始まりのページ番号 → 役割
 *   "extras": { "storage": { ... }, "local": { ... } }   // 0.22.0: 詳細設定に無い記憶(下の EXTRA_*)
 * }
 * 0.22.0: 詳細設定を含めるときは、電子書籍リーダーの表示と読んだ位置・スキャンの覚えた整え方・
 * 文書ビューアの自動更新・変換の前回の選択も一緒に書き出す(別のパソコンへ移したときに、一部だけ戻らなかった)。
 */

import { listRoles, putRoles } from "./db.js";
import { isCustomRoleId } from "./role-items.js";
import { DEFAULT_SETTINGS, SETTING_LABELS, loadSettings, normalizeSettings, saveSettings } from "./settings.js";
import { t } from "./i18n.js";

export const BACKUP_FORMAT = "seihon-viewer-backup";
export const BACKUP_VERSION = 1;
/** 読み込むファイルの大きさの上限(役割が数万件あっても数 MB に収まる) */
export const BACKUP_MAX_BYTES = 20 * 1024 * 1024;

/** 0.22.0: 詳細設定と一緒に書き出す記憶(chrome.storage.local のキー。末尾が . のものは前方一致) */
const EXTRA_STORAGE_KEYS = ["readerPrefs", "readerPositions", "scanChoices", "documentLive.", "docViewPrefs"];
/** 0.22.0: 同じく localStorage のキー(変換の前回の選択) */
const EXTRA_LOCAL_KEYS = ["seihon.convertPrefs.v2"];
const isExtraStorageKey = k => EXTRA_STORAGE_KEYS.some(e => (e.endsWith(".") ? k.startsWith(e) : k === e));

async function collectExtras() {
  const all = await chrome.storage.local.get(null);
  const storage = Object.fromEntries(Object.entries(all).filter(([k]) => isExtraStorageKey(k)));
  const local = {};
  for (const k of EXTRA_LOCAL_KEYS) {
    try {
      const v = localStorage.getItem(k);
      if (v !== null) {
        local[k] = v;
      }
    } catch {
      // localStorage が使えないときは書き出さない
    }
  }
  return { storage, local };
}

const ROLE_IDS = new Set(["cover", "back", "obi", "obiFront", "obiBack", "flapFront", "flapBack", "bookmark"]);
const PDF_KEY = /^sha256:[0-9a-f]{64}:\d+$/;

/**
 * 書き出す内容を作る。
 * @param {{settings?:boolean, roles?:boolean}} [what]
 */
export async function createBackup({ settings = true, roles = true } = {}) {
  const out = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_VERSION,
    appVersion: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
  };
  if (settings) {
    out.settings = await loadSettings();
    out.extras = await collectExtras();
  }
  if (roles) {
    out.roles = (await listRoles())
      .map(r => ({
        pdfKey: r.pdfKey,
        name: r.name || "",
        pages: r.pages || null,
        roles: r.roles || {},
        updatedAt: r.updatedAt || null,
      }))
      .sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
  }
  return out;
}

/**
 * 読み込む内容を確かめる(まだ反映しない)。
 * @param {string} text JSON の文字列
 * @returns {{ok:boolean, error?:string, settings?:object|null, settingKeys?:string[], invalidSettings?:string[],
 *            roles?:Array, skippedRoles?:number, exportedAt?:string|null, appVersion?:string|null}}
 */
export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ""));
  } catch {
    return { ok: false, error: t("backup_001") };
  }
  if (!data || typeof data !== "object" || data.format !== BACKUP_FORMAT) {
    return { ok: false, error: t("backup_002") };
  }
  if (typeof data.formatVersion !== "number" || data.formatVersion > BACKUP_VERSION) {
    return { ok: false, error: t("backup_003") };
  }
  const result = {
    ok: true,
    settings: null,
    settingKeys: [],
    invalidSettings: [],
    roles: [],
    skippedRoles: 0,
    exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : null,
    appVersion: typeof data.appVersion === "string" ? data.appVersion : null,
  };
  if (data.settings && typeof data.settings === "object" && !Array.isArray(data.settings)) {
    // ファイルにある項目だけを読み込む(古い版のファイルに無い項目は、今の設定のまま)
    result.settingKeys = Object.keys(DEFAULT_SETTINGS).filter(k => k in data.settings);
    result.settings = normalizeSettings(data.settings);
    // 範囲外・形式違いで使えなかった値(初期値になる)
    result.invalidSettings = result.settingKeys.filter(k => !sameValue(result.settings[k], normalizeInput(k, data.settings[k])));
  }
  for (const r of Array.isArray(data.roles) ? data.roles : []) {
    if (!r || typeof r.pdfKey !== "string" || !PDF_KEY.test(r.pdfKey) || !r.roles || typeof r.roles !== "object") {
      result.skippedRoles++;
      continue;
    }
    const roles = {};
    for (const [index, role] of Object.entries(r.roles)) {
      const i = Number(index);
      // 0.5 で追加できるようにした項目(custom1 など)の役割も読み込む(書き出したものがそのまま戻るように)
      if (Number.isInteger(i) && i >= 0 && i < 100000 && (ROLE_IDS.has(role) || isCustomRoleId(role))) {
        roles[String(i)] = role;
      }
    }
    if (!Object.keys(roles).length) {
      result.skippedRoles++;
      continue;
    }
    result.roles.push({
      pdfKey: r.pdfKey,
      name: typeof r.name === "string" ? r.name.slice(0, 300) : "",
      pages: Number.isInteger(r.pages) && r.pages > 0 ? r.pages : null,
      roles,
    });
  }
  // 0.22.0: 詳細設定に無い記憶(決まったキーだけを受け取る)
  if (data.extras && typeof data.extras === "object") {
    const storage = {};
    for (const [k, v] of Object.entries(data.extras.storage || {})) {
      if (isExtraStorageKey(k)) {
        storage[k] = v;
      }
    }
    const local = {};
    for (const [k, v] of Object.entries(data.extras.local || {})) {
      if (EXTRA_LOCAL_KEYS.includes(k) && typeof v === "string" && v.length < 100000) {
        local[k] = v;
      }
    }
    if (Object.keys(storage).length || Object.keys(local).length) {
      result.extras = { storage, local };
    }
  }
  if (!result.settings && !result.roles.length) {
    return {
      ok: false,
      error: result.skippedRoles
        ? t("backup_004")
        : t("backup_005"),
    };
  }
  return result;
}

/** 比べるときの形にそろえる(サイト一覧は正規化したものどうしで比べる) */
function normalizeInput(key, value) {
  if (Array.isArray(DEFAULT_SETTINGS[key])) {
    return normalizeSettings({ [key]: value })[key];
  }
  return value;
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 読み込むと今の状態から何が変わるか(確認の画面に出す)。
 * @returns {Promise<{changedSettings:string[], changedLabels:string[], newRoles:number, replacedRoles:number}>}
 */
export async function describeBackup(parsed) {
  const current = await loadSettings();
  const changedSettings = (parsed.settingKeys || []).filter(k => !sameValue(parsed.settings[k], current[k]));
  const existing = new Set((await listRoles()).map(r => r.pdfKey));
  const replacedRoles = parsed.roles.filter(r => existing.has(r.pdfKey)).length;
  return {
    changedSettings,
    changedLabels: changedSettings.map(k => SETTING_LABELS[k] || k).concat(parsed.extras ? [t("backup_extras")] : []),
    newRoles: parsed.roles.length - replacedRoles,
    replacedRoles,
  };
}

/**
 * 読み込んだ内容を反映する。
 * 設定はファイルにある項目だけを置き換え、ページ役割は同じ PDF のものだけを置き換える(ほかの PDF の役割は残す)。
 * @returns {Promise<{settings:number, roles:number, replacedRoles:number}>} settings は変わった設定の数
 */
export async function applyBackup(parsed, { settings = true, roles = true } = {}) {
  let changed = 0;
  let replaced = 0;
  if (settings && parsed.settings && parsed.settingKeys.length) {
    const current = await loadSettings();
    const patch = {};
    for (const k of parsed.settingKeys) {
      patch[k] = parsed.settings[k];
      if (!sameValue(parsed.settings[k], current[k])) {
        changed++;
      }
    }
    await saveSettings(patch);
  }
  // 0.22.0: 詳細設定と一緒に、電子書籍の表示などの記憶も戻す
  if (settings && parsed.extras) {
    if (Object.keys(parsed.extras.storage).length) {
      await chrome.storage.local.set(parsed.extras.storage);
    }
    for (const [k, v] of Object.entries(parsed.extras.local)) {
      try {
        localStorage.setItem(k, v);
      } catch {
        // 戻せなくても、ほかは続ける
      }
    }
  }
  if (roles && parsed.roles.length) {
    const existing = new Set((await listRoles()).map(r => r.pdfKey));
    for (const r of parsed.roles) {
      if (existing.has(r.pdfKey)) {
        replaced++;
      }
      await putRoles(r);
    }
  }
  return { settings: changed, roles: roles ? parsed.roles.length : 0, replacedRoles: replaced };
}
