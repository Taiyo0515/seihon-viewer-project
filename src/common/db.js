import { t } from "./i18n.js";
/**
 * IndexedDB(拡張機能の中だけに保存されるデータベース)の読み書き。
 *
 * 保存するもの
 *  - pdfs:       収集したページの元PDF(同じPDFは1つだけ。内容の指紋が主キー)
 *  - collection: 収集したページ(どのPDFの何ページ目か、並び順、サムネイル)
 *  - roles:      ページ役割(フェーズ3で使用。PDFの指紋ごと)
 *
 * ビューア・詳細設定画面・Service Worker のどこからでも同じデータを読み書きできる
 * (すべて拡張機能の同じオリジン)。変更は BroadcastChannel で他の画面に知らせる。
 * 外部には一切送信しない。
 */

const DB_NAME = "seihon";
const DB_VERSION = 1;
const CHANNEL_NAME = "seihon-data";

let dbPromise = null;

const STORES = ["pdfs", "collection", "roles", "scanPlans", "scanCache", "scanAnalysis"];

function createStores(db) {
  if (!db.objectStoreNames.contains("scanAnalysis")) {
    const store = db.createObjectStore("scanAnalysis", { keyPath: "key" });
    store.createIndex("byTime", "t", { unique: false });
  }
  if (!db.objectStoreNames.contains("pdfs")) {
    db.createObjectStore("pdfs", { keyPath: "key" });
  }
  if (!db.objectStoreNames.contains("collection")) {
    const store = db.createObjectStore("collection", { keyPath: "id", autoIncrement: true });
    store.createIndex("byPdf", "pdfKey", { unique: false });
  }
  if (!db.objectStoreNames.contains("roles")) {
    db.createObjectStore("roles", { keyPath: "pdfKey" });
  }
  if (!db.objectStoreNames.contains("scanPlans")) {
    db.createObjectStore("scanPlans", { keyPath: "key" });
  }
  if (!db.objectStoreNames.contains("scanCache")) {
    db.createObjectStore("scanCache", { keyPath: "key" });
  }
}

function openWithVersion(version) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => createStores(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => console.warn("[製本ビューア] データベースの更新待ち(他のタブを閉じてください)");
  });
}

/** データベースを開く(初回は表を作る。表が欠けていたら作り直す) */
export function openDb() {
  dbPromise ||= (async () => {
    let db = await openWithVersion(null).catch(() => openWithVersion(DB_VERSION));
    if (db.version < DB_VERSION || STORES.some(n => !db.objectStoreNames.contains(n))) {
      const next = Math.max(DB_VERSION, db.version + 1);
      db.close();
      db = await openWithVersion(next);
    }
    // 別の画面が新しい版で開き直そうとしたら、こちらは閉じて譲る
    db.onversionchange = () => {
      db.close();
      dbPromise = null;
    };
    return db;
  })().catch(e => {
    dbPromise = null;
    throw e;
  });
  return dbPromise;
}

function promisify(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new DOMException(t("db_001"), "AbortError"));
  });
}

async function withStores(names, mode, fn) {
  const db = await openDb();
  const tx = db.transaction(names, mode);
  const stores = names.map(n => tx.objectStore(n));
  const result = await fn(...stores);
  await txDone(tx);
  return result;
}

// ---------------------------------------------------------------------------
// 変更の通知
// ---------------------------------------------------------------------------

let channel = null;
function getChannel() {
  channel ||= new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

/** 他の画面(と自分)に変更を知らせる */
export function notifyChange(kind) {
  const message = { kind, time: Date.now() };
  getChannel().postMessage(message);
  // BroadcastChannel は自分自身には届かないので、同じ画面の購読者にも直接知らせる
  for (const fn of localListeners) {
    try {
      fn(message);
    } catch (e) {
      console.error(e);
    }
  }
}

const localListeners = new Set();

/** 変更を購読する。callback({kind}) / 戻り値は購読解除の関数 */
export function onDataChanged(callback) {
  const ch = getChannel();
  const listener = e => callback(e.data || {});
  ch.addEventListener("message", listener);
  localListeners.add(callback);
  return () => {
    ch.removeEventListener("message", listener);
    localListeners.delete(callback);
  };
}

// ---------------------------------------------------------------------------
// PDF の保存(収集の元データ)
// ---------------------------------------------------------------------------

/** 保存済みの PDF の情報(データ本体は含めない) */
export async function getPdfInfo(key) {
  const rec = await withStores(["pdfs"], "readonly", s => promisify(s.get(key)));
  if (!rec) {
    return null;
  }
  const { data, ...info } = rec;
  return info;
}

/** 保存済みの PDF のデータ(Uint8Array)。無ければ null */
export async function getPdfBytes(key) {
  const rec = await withStores(["pdfs"], "readonly", s => promisify(s.get(key)));
  if (!rec?.data) {
    return null;
  }
  return new Uint8Array(await rec.data.arrayBuffer());
}

/** PDF を保存する(同じ指紋のものがあれば名前などを更新するだけ) */
export async function putPdf({ key, name, url, size, pages, bytes, decrypted = false }) {
  await withStores(["pdfs"], "readwrite", async s => {
    const old = await promisify(s.get(key));
    if (old) {
      old.name = name || old.name;
      old.url = url || old.url;
      old.usedAt = Date.now();
      s.put(old);
      return;
    }
    s.put({
      key,
      name: name || "",
      url: url || "",
      size,
      pages,
      decrypted,
      data: new Blob([bytes], { type: "application/pdf" }),
      addedAt: Date.now(),
      usedAt: Date.now(),
    });
  });
}

export async function hasPdf(key) {
  const count = await withStores(["pdfs"], "readonly", s => promisify(s.count(key)));
  return count > 0;
}

/** 範囲画像と収集項目を一緒に登録し、他のタブの整理と競合しても片方だけを残さない。 */
export async function addCollectedClip(name, bytes, limit) {
  const key = "clip:" + crypto.randomUUID();
  const data = new Blob([bytes], { type: "application/pdf" });
  await withStores(["pdfs", "collection"], "readwrite", async (pdfs, items) => {
    const [sources, entries] = await Promise.all([promisify(pdfs.getAll()), promisify(items.getAll())]);
    const usage = sources.reduce((n, p) => n + (p.size || 0), 0) + entries.reduce((n, i) => n + (i.thumb?.size || 0), 0);
    if (usage + data.size > limit) { throw new Error(t("db_002")); }
    const order = entries.reduce((n, i) => Math.max(n, i.order), 0) + 1;
    const now = Date.now();
    pdfs.add({ key, name, data, size: data.size, pages: 1, addedAt: now, usedAt: now });
    items.add({ pdfKey: key, name, sourceType: "image", pageIndex: 0, label: "", order, addedAt: now, thumb: null });
  });
  notifyChange("collection");
}

/** 保存している PDF の一覧(データ本体は含めない) */
export async function listPdfInfos() {
  const out = [];
  await withStores(["pdfs"], "readonly", s => {
    return new Promise((resolve, reject) => {
      const req = s.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const { data, ...info } = cursor.value;
        out.push(info);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  });
  return out;
}

/** 保存容量(バイト)。PDF 本体とサムネイルの合計の目安 */
export async function storageUsage() {
  const pdfs = await listPdfInfos();
  const items = await getCollection();
  const pdfBytes = pdfs.reduce((sum, p) => sum + (p.size || 0), 0);
  const thumbBytes = items.reduce((sum, i) => sum + (i.thumb?.size || 0), 0);
  return { pdfBytes, thumbBytes, total: pdfBytes + thumbBytes, pdfCount: pdfs.length };
}

/** どの収集にも使われていない PDF を消す */
export async function removeUnusedPdfs() {
  await withStores(["pdfs", "collection"], "readwrite", async (pdfs, collection) => {
    const used = new Set((await promisify(collection.getAll())).map(i => i.pdfKey));
    const keys = await promisify(pdfs.getAllKeys());
    for (const key of keys) {
      if (!used.has(key)) {
        pdfs.delete(key);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// スキャンの整えの保存(0.6.7)。
// 保存しておくのは「変更の内容」(計画: どのページのどこをどう切り並べるか)と、
// 次回をそ速く開くための出来上がりの PDF。鍵は元の PDF の内容の指紋+整え方。
// 収集の保存領域(pdfs)とは別の表にして、収集の容量の計算に影響しないようにする
// ---------------------------------------------------------------------------

const MAX_SCAN_PLANS = 60;
const MAX_SCAN_CACHE_BYTES = 1.2e9;

/** 保存しておいた整えの計画。無ければ null */
export async function getScanPlan(key) {
  const rec = await withStores(["scanPlans"], "readonly", s => promisify(s.get(key)));
  return rec && Array.isArray(rec.pages) ? rec : null;
}

/** 整えの計画を保存する(古いものから消す)。complete: 全部のページがそろった計画か(部分の計画は保存しないが、保険として区別する。0.8) */
export async function putScanPlan(key, pages, pageCount, complete = true) {
  await withStores(["scanPlans"], "readwrite", async s => {
    s.put({ key, pages, pageCount, complete: complete !== false, t: Date.now() });
    const recs = await promisify(s.getAll());
    if (recs.length > MAX_SCAN_PLANS) {
      recs.sort((a, b) => (a.t || 0) - (b.t || 0));
      for (const r of recs.slice(0, recs.length - MAX_SCAN_PLANS)) {
        s.delete(r.key);
      }
    }
  });
}

export async function deleteScanPlan(key) {
  await withStores(["scanPlans"], "readwrite", s => {
    s.delete(key);
  });
}

/** 保存しておいた整えた PDF。無ければ null */
export async function getScanCache(key) {
  const rec = await withStores(["scanCache"], "readonly", s => promisify(s.get(key)));
  if (!rec?.data) {
    return null;
  }
  return new Uint8Array(await rec.data.arrayBuffer());
}

/**
 * 整えた PDF を保存する。同じ元の PDF の別の整え方のものは消し、
 * 合計の大きさも上限(MAX_SCAN_CACHE_BYTES)に収める
 */
export async function putScanCache(key, bytes, baseKey) {
  await withStores(["scanCache"], "readwrite", async s => {
    s.put({
      key,
      baseKey: baseKey || "",
      size: bytes.length,
      t: Date.now(),
      data: new Blob([bytes], { type: "application/pdf" }),
    });
    // 同じ元の PDF(別の整え方)は使わなくなったので消す
    const recs = (await promisify(s.getAll())).filter(r => r.key !== key);
    const rest = [];
    for (const r of recs) {
      if (r.baseKey === baseKey) {
        s.delete(r.key);
      } else {
        rest.push(r);
      }
    }
    // それでも大きすぎるときは、ほかの PDF の古いものから消す
    let total = rest.reduce((sum, r) => sum + (r.size || 0), 0);
    if (total > MAX_SCAN_CACHE_BYTES) {
      rest.sort((a, b) => (a.t || 0) - (b.t || 0));
      for (const r of rest) {
        if (total <= MAX_SCAN_CACHE_BYTES) {
          break;
        }
        s.delete(r.key);
        total -= r.size || 0;
      }
    }
  });
}

export async function deleteScanCache(key) {
  await withStores(["scanCache"], "readwrite", s => {
    s.delete(key);
  });
}

/**
 * 0.21.0: スキャンの整えの控え(整えの計画・整えた PDF・調べた結果)をすべて消す。
 * 詳細設定の「記憶した整え方を削除」から呼ぶ(整え方だけ消して、整えた PDF の写しが残っていた)。
 */
export async function clearScanData() {
  await withStores(["scanPlans", "scanCache", "scanAnalysis"], "readwrite", (plans, cache, analysis) => {
    plans.clear();
    cache.clear();
    analysis.clear();
  });
}

/** 0.21.0: スキャンの整えの控えの件数(整えた PDF の数) */
export async function scanCacheCount() {
  return withStores(["scanCache"], "readonly", s => promisify(s.count()));
}

// ---------------------------------------------------------------------------
// 収集
// ---------------------------------------------------------------------------

/** 収集したページの一覧(並び順) */
export async function getCollection() {
  const items = await withStores(["collection"], "readonly", s => promisify(s.getAll()));
  items.sort((a, b) => a.order - b.order || a.id - b.id);
  return items;
}

export async function collectionCount() {
  return withStores(["collection"], "readonly", s => promisify(s.count()));
}

/**
 * 収集の末尾にページを追加する。
 * @param {string} pdfKey 元PDFの指紋(先に putPdf で保存しておく)
 * @param {Array<{pageIndex:number, label?:string}>} pages 0始まりのページ番号
 * @returns {Promise<number[]>} 追加した項目のID
 */
export async function addCollectionItems(pdfKey, name, pages) {
  const ids = await withStores(["collection"], "readwrite", async s => {
    const all = await promisify(s.getAll());
    let order = all.reduce((max, i) => Math.max(max, i.order), 0);
    const added = [];
    for (const p of pages) {
      order += 1;
      const id = await promisify(
        s.add({ pdfKey, name, pageIndex: p.pageIndex, sourceType: p.sourceType || "pdf", label: p.label || "", order, addedAt: Date.now(), thumb: null })
      );
      added.push(id);
    }
    return added;
  });
  notifyChange("collection");
  return ids;
}

/** 項目のサムネイルを保存する(変更通知はしない: 一覧の描き直しを避ける) */
export async function setCollectionThumb(id, thumb, expectedEdits = null) {
  await withStores(["collection"], "readwrite", async s => {
    const item = await promisify(s.get(id));
    if (item && (expectedEdits === null || JSON.stringify(item.edits || {}) === expectedEdits)) {
      item.thumb = thumb;
      s.put(item);
    }
  });
}

/** 項目を削除する */
export async function removeCollectionItems(ids) {
  await withStores(["collection"], "readwrite", s => {
    for (const id of ids) {
      s.delete(id);
    }
  });
  await removeUnusedPdfs();
  notifyChange("collection");
}

/** 収集を空にする */
export async function clearCollection() {
  await withStores(["collection"], "readwrite", s => s.clear());
  await removeUnusedPdfs();
  notifyChange("collection");
}

/** 並び順を、渡したIDの順にする */
export async function reorderCollection(idsInOrder) {
  await withStores(["collection"], "readwrite", async s => {
    const all = await promisify(s.getAll());
    const byId = new Map(all.map(i => [i.id, i]));
    let order = 0;
    for (const id of idsInOrder) {
      const item = byId.get(id);
      if (item) {
        item.order = ++order;
        s.put(item);
        byId.delete(id);
      }
    }
    // 渡されなかった項目は末尾に
    for (const item of [...byId.values()].sort((a, b) => a.order - b.order)) {
      item.order = ++order;
      s.put(item);
    }
  });
  notifyChange("collection");
}

// ---------------------------------------------------------------------------
// ページ役割(フェーズ3)
// ---------------------------------------------------------------------------

export async function getRoles(pdfKey) {
  return (await withStores(["roles"], "readonly", s => promisify(s.get(pdfKey)))) || null;
}

export async function putRoles(record) {
  await withStores(["roles"], "readwrite", s => s.put({ ...record, updatedAt: Date.now() }));
  notifyChange("roles");
}

export async function deleteRoles(pdfKey) {
  await withStores(["roles"], "readwrite", s => s.delete(pdfKey));
  notifyChange("roles");
}

export async function listRoles() {
  return withStores(["roles"], "readonly", s => promisify(s.getAll()));
}

/** すべての PDF のページ役割を消す */
export async function clearRoles() {
  await withStores(["roles"], "readwrite", s => s.clear());
  notifyChange("roles");
}

/** ページ単位の検査結果。途中で閉じても、調べ終えたページから再開する。 */
export async function getScanAnalysis(key) {
  const prefix = `${key}|page:`;
  const rows = await withStores(["scanAnalysis"], "readonly", s => promisify(s.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))));
  if (!rows.length) { return null; }
  return { pageCount: rows[0].pageCount, pages: Object.fromEntries(rows.map(r => [r.index, r.value])) };
}

/** 検査結果は1ページ1レコード。長いPDFでも、保存のたびに全ページを複製しない。 */
export async function putScanAnalysisPage(key, pageCount, index, value) {
  await withStores(["scanAnalysis"], "readwrite", async s => {
    s.put({ key: `${key}|page:${index}`, pageCount, index, value, t: Date.now() });
    const excess = (await promisify(s.count())) - 3000;
    if (excess > 0) {
      await new Promise((resolve, reject) => {
        let left = excess;
        const req = s.index("byTime").openCursor();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor || left <= 0) { resolve(); return; }
          cursor.delete(); left--; cursor.continue();
        };
      });
    }
  });
}

/** 編集内容を保存する。元PDF・他の画面で変更された順序を保つ。 */
export async function editCollectionItem(id, edits) {
  await withStores(["collection"], "readwrite", async s => {
    const item = await promisify(s.get(id));
    if (!item) { throw new Error(t("db_003")); }
    s.put({ ...item, edits, thumb: null });
  });
  notifyChange("collection");
}

/** 複製を独立した項目として追加する。 */
export async function duplicateCollectionItem(id) {
  const newId = await withStores(["collection"], "readwrite", async s => {
    const item = await promisify(s.get(id));
    if (!item) { throw new Error(t("db_003")); }
    const copy = { ...item, order: item.order + 0.5, addedAt: Date.now() };
    delete copy.id;
    return promisify(s.add(copy));
  });
  notifyChange("collection");
  return newId;
}
