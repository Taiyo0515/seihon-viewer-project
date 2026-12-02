/**
 * UI language support built on chrome.i18n (_locales/<lang>/messages.json).
 * - t(key, ...subs): translated string; falls back to the key when it is missing.
 * - In HTML, data-i18n="key" replaces textContent, data-i18n-html="key" replaces innerHTML
 *   (only for our own message strings), and data-i18n-attr="title:key;aria-label:key" sets attributes.
 * Where chrome.i18n is not available (Web Workers, offscreen documents), the messages file for
 * the browser language is loaded synchronously from the extension and substituted the same way.
 */

const SUPPORTED = ["ja", "en"];
const DEFAULT_LOCALE = "en";
let fallbackMessages = null;

function loadFallback() {
  if (fallbackMessages) return fallbackMessages;
  const lang = String(globalThis.navigator?.language || "").toLowerCase().split("-")[0];
  const loc = SUPPORTED.includes(lang) ? lang : DEFAULT_LOCALE;
  fallbackMessages = {};
  try {
    const xhr = new XMLHttpRequest();
    const base = globalThis.chrome?.runtime?.getURL ? chrome.runtime.getURL("") : new URL("/", globalThis.location.href).href;
    xhr.open("GET", `${base}_locales/${loc}/messages.json`, false);
    xhr.send();
    const raw = JSON.parse(xhr.responseText);
    for (const [k, v] of Object.entries(raw)) fallbackMessages[k.toLowerCase()] = v;
  } catch {}
  return fallbackMessages;
}

function fallbackGet(key, subs) {
  const m = loadFallback()[key.toLowerCase()];
  if (!m) return "";
  const ph = m.placeholders || {};
  const fill = s => s.replace(/\$(\d)/g, (_, d) => subs[Number(d) - 1] ?? "");
  return m.message
    .replace(/\$([A-Za-z0-9_@]+)\$/g, (_, name) => (ph[name.toLowerCase()] ? fill(ph[name.toLowerCase()].content) : ""))
    .replace(/\$\$/g, "$");
}

function getMessage(key, subs = []) {
  const api = globalThis.chrome?.i18n;
  if (api?.getMessage) return api.getMessage(key, subs.length ? subs : undefined);
  return fallbackGet(key, subs);
}

export function t(key, ...subs) {
  return getMessage(key, subs.map(String)) || key;
}

/** Current UI language code ("ja" or "en"). */
export function uiLang() {
  return getMessage("lang") || DEFAULT_LOCALE;
}

export function applyI18n(root = document) {
  for (const el of root.querySelectorAll("[data-i18n]")) {
    const s = getMessage(el.dataset.i18n);
    if (s) el.textContent = s;
  }
  for (const el of root.querySelectorAll("[data-i18n-html]")) {
    const s = getMessage(el.dataset.i18nHtml);
    if (s) el.innerHTML = s;
  }
  for (const el of root.querySelectorAll("[data-i18n-attr]")) {
    for (const pair of el.dataset.i18nAttr.split(";")) {
      const [attr, key] = pair.split(":").map(x => x.trim());
      const s = attr && key && getMessage(key);
      if (s) el.setAttribute(attr, s);
    }
  }
  const langEl = root.querySelector?.("[data-i18n-lang]");
  if (langEl) langEl.lang = uiLang();
}

if (typeof document !== "undefined" && document.querySelectorAll) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => applyI18n());
  else applyI18n();
}
