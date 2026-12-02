import { t } from "../common/i18n.js";
/**
 * 製本用 PDF の組み立ての計画(計算だけ。PDF の作成は bookbinding-export.js)。
 *
 * 1. 本体の組み立て: 最初のページ(カバーの表紙。選んだ候補)+ 本文 + 最後のページ(カバーの裏表紙。選んだ候補)
 *    本文は「役割の付いていないページ」を元の順番で並べたもの。
 *    付属の役割(表紙・裏表紙・帯・表紙の折り返し・裏表紙の折り返し・しおり)のページは付属の出力へ回す。
 *    (役割の id は 0.1 までと同じ。cover = カバーの表紙、back = カバーの裏表紙、obiFront = 表紙、obiBack = 裏表紙)
 * 2. 白紙の挿入: 本体のページ数 N が 4 の倍数になるよう、0〜3 枚の白紙を入れる(既定: 裏表紙の直前)
 * 3. 面付け(中綴じ): 用紙 k 枚目(k = 1〜N/4)
 *      表面: 左 = N − 2(k − 1)、右 = 2k − 1
 *      裏面: 左 = 2k、右 = N − 2k + 1
 *    右綴じでは左右を入れ替える。
 */

export const ROLE_IDS = Object.freeze({
  cover: "cover",
  back: "back",
  obiFront: "obiFront",
  obiBack: "obiBack",
  obi: "obi",
  flapFront: "flapFront",
  flapBack: "flapBack",
  bookmark: "bookmark",
});
/** 決まった付属の役割 */
export const BUILTIN_ACCESSORY_ROLES = Object.freeze(["obiFront", "obiBack", "obi", "flapFront", "flapBack", "bookmark"]);
/**
 * 付属の役割(本体には入れず、付属として出力する。使い道は設定で変えられる)。並びは画面に出す順。
 * 0.5: 詳細設定で追加した項目(custom1 など)も入る(setCustomAccessoryRoles で入れ替える。同じ配列のまま)
 */
export const ACCESSORY_ROLES = [...BUILTIN_ACCESSORY_ROLES];

/** 追加した項目を付属の役割に加える(roles.js の applyRoleItems から呼ぶ) */
export function setCustomAccessoryRoles(ids) {
  ACCESSORY_ROLES.splice(0, ACCESSORY_ROLES.length, ...BUILTIN_ACCESSORY_ROLES, ...ids);
}
/** 0.1 までの名前(互換のため) */
export const OBI_ROLES = ACCESSORY_ROLES;

/** 付属の役割 → 設定の項目名 */
export const ROLE_USE_SETTING = Object.freeze({
  obiFront: "bindUseObiFront",
  obiBack: "bindUseObiBack",
  obi: "bindUseObi",
  flapFront: "bindUseFlapFront",
  flapBack: "bindUseFlapBack",
  bookmark: "bindUseBookmark",
});

/**
 * 付属の役割のページの使い道(詳細設定で変えられる)。
 * "obi" 付属として出力 / "cover" 最初のページ(カバーの表紙)の候補 / "back" 最後のページ(カバーの裏表紙)の候補 / "none" 出力しない
 */
export const ROLE_USES = Object.freeze(["obi", "cover", "back", "none"]);
export const DEFAULT_ROLE_USE = Object.freeze(Object.fromEntries(BUILTIN_ACCESSORY_ROLES.map(r => [r, "obi"])));
export const ROLE_USE_LABEL = Object.freeze({
  obi: t("options_192"),
  cover: t("roleitemse_001"),
  back: t("roleitemse_002"),
  none: t("options_189"),
});

/** 設定から使い道の割り当てを作る */
export function roleUseFromSettings(s) {
  const use = Object.fromEntries(BUILTIN_ACCESSORY_ROLES.map(r => [r, s?.[ROLE_USE_SETTING[r]] || "obi"]));
  // 0.5: 追加した項目の使い道は、項目の中に持つ
  for (const item of Array.isArray(s?.bindRoleItems) ? s.bindRoleItems : []) {
    if (/^custom\d+$/.test(item?.id || "")) {
      use[item.id] = ROLE_USES.includes(item.use) ? item.use : "obi";
    }
  }
  return use;
}

/** 役割 → 出力での使い道("cover" "back" "obi" "none")。役割が無ければ null(本文) */
export function useOfRole(role, roleUse = DEFAULT_ROLE_USE) {
  if (!role) {
    return null;
  }
  if (role === "cover" || role === "back") {
    return role;
  }
  const use = roleUse?.[role];
  return ROLE_USES.includes(use) ? use : "obi";
}

/** 横向きの用紙(幅 > 高さ、単位 pt) */
export const PAPERS = Object.freeze({
  A3: { label: t("options_158"), width: 1190.55, height: 841.89 },
  A4: { label: t("options_159"), width: 841.89, height: 595.28 },
  A5: { label: t("options_160"), width: 595.28, height: 419.53 },
  B4: { label: t("options_161"), width: 1031.81, height: 728.5 },
  B5: { label: t("options_162"), width: 728.5, height: 515.91 },
  Letter: { label: t("options_163"), width: 792, height: 612 },
  Tabloid: { label: t("options_164"), width: 1224, height: 792 },
});

/**
 * 製本の計画を立てる。
 * @param {object} o
 * @param {number} o.numPages
 * @param {Map<number,string>} o.roles 0始まりのページ番号 → 役割
 * @param {number|null} [o.coverIndex] 使う表紙(0始まり)。null なら自動
 * @param {number|null} [o.backIndex] 使う裏表紙(0始まり)。null なら自動
 * @param {{mode:"beforeBack"|"afterCover"|"custom", after?:number[], extra?:number}} [o.blank] 白紙の位置。after は「何ページ目の後ろ」(0は先頭、1以上は元ページ番号、重複可)
 * @param {Object<string,string>} [o.roleUse] 付属の役割のページの使い道
 */
export function planBook({ numPages, roles = new Map(), coverIndex = null, backIndex = null, blank = { mode: "beforeBack" }, roleUse = DEFAULT_ROLE_USE }) {
  const warnings = [];
  const roleOf = i => roles.get(i) || null;
  const useOf = i => useOfRole(roleOf(i), roleUse);
  const all = Array.from({ length: numPages }, (_, i) => i);
  const coverCandidates = all.filter(i => useOf(i) === "cover");
  const backCandidates = all.filter(i => useOf(i) === "back");
  const unassigned = all.filter(i => !roleOf(i));

  // ---- 表紙・裏表紙 ----
  let cover = coverIndex;
  let coverAuto = false;
  if (cover === null || cover === undefined || cover < 0 || cover >= numPages) {
    cover = coverCandidates[0] ?? null;
    if (cover === null) {
      cover = unassigned[0] ?? null; // 役割が無ければ、役割の無い最初のページを表紙にする
      coverAuto = cover !== null;
    }
  }
  let back = backIndex;
  let backAuto = false;
  if (back === null || back === undefined || back < 0 || back >= numPages || back === cover) {
    back = backCandidates.find(i => i !== cover) ?? null;
    if (back === null) {
      const rest = unassigned.filter(i => i !== cover);
      back = rest.length ? rest[rest.length - 1] : null; // 役割が無ければ、役割の無い最後のページを裏表紙にする
      backAuto = back !== null;
    }
  }

  // ---- 本文(役割の無いページ。表紙・裏表紙に使ったページは除く) ----
  const body = unassigned.filter(i => i !== cover && i !== back);
  // 付属(元のページの順)
  // 表紙・裏表紙に選んだページは、付属・出力しないページには入れない
  const obi = all.filter(i => i !== cover && i !== back && ACCESSORY_ROLES.includes(roleOf(i)) && useOf(i) === "obi");
  const omitted = all.filter(i => i !== cover && i !== back && useOf(i) === "none");

  const sequence = [];
  if (cover !== null) {
    sequence.push({ kind: "page", pageIndex: cover, part: "cover" });
  }
  for (const i of body) {
    sequence.push({ kind: "page", pageIndex: i, part: "body" });
  }
  if (back !== null) {
    sequence.push({ kind: "page", pageIndex: back, part: "back" });
  }
  const n0 = sequence.length;
  if (!n0) {
    return { error: t("bookbindin_092"), warnings, sequence: [], N: 0, blanks: 0, obi, omitted, cover, back, body, coverCandidates, backCandidates };
  }

  // ---- 白紙 ----
  // 0.18: extra は利用者が足した白紙(4枚単位)
  let blanks = (4 - (n0 % 4)) % 4 + Math.max(0, Math.floor((blank.extra || 0) / 4) * 4);
  // 0は先頭への明示挿入。元が4の倍数でも、指定分を確保して4の倍数へそろえる。
  const leading = blank.mode === "custom" && Array.isArray(blank.after) ? blank.after.filter(n => n === 0).length : 0;
  while (blanks < leading) { blanks += 4; }
  let remaining = blanks;
  // 指定の位置(「何ページ目の後ろ」)に1枚ずつ入れる
  if (remaining && blank.mode === "custom" && Array.isArray(blank.after) && blank.after.length) {
    const afterCount = new Map();
    // 先頭指定を先に確保し、正数指定で必要枚数を使い切らないようにする。
    const positions = [...blank.after.filter(n => n === 0), ...blank.after.filter(n => n !== 0)];
    for (const pageNumber of positions) {
      const inBook = pageNumber === 0 || sequence.some(s => s.pageIndex === pageNumber - 1);
      if (!inBook) {
        warnings.push(t("bookbindin_093", pageNumber));
        continue;
      }
      if (!remaining) {
        warnings.push(t("bookbindin_094", blanks, pageNumber));
        continue;
      }
      afterCount.set(pageNumber - 1, (afterCount.get(pageNumber - 1) || 0) + 1);
      remaining--;
    }
    const rebuilt = Array.from({ length: afterCount.get(-1) || 0 }, () => ({ kind: "blank" }));
    for (const item of sequence) {
      rebuilt.push(item);
      for (let k = 0; k < (afterCount.get(item.pageIndex) || 0); k++) {
        rebuilt.push({ kind: "blank" });
      }
    }
    sequence.splice(0, sequence.length, ...rebuilt);
  }
  // 残り(または既定): 裏表紙の直前 / 表紙の直後
  if (remaining) {
    const filler = Array.from({ length: remaining }, () => ({ kind: "blank" }));
    const coverPos = sequence.findIndex(s => s.part === "cover");
    const backPos = sequence.findIndex(s => s.part === "back");
    if (blank.mode === "afterCover" && coverPos >= 0) {
      sequence.splice(coverPos + 1, 0, ...filler);
    } else {
      sequence.splice(backPos >= 0 ? backPos : sequence.length, 0, ...filler);
    }
  }
  const N = sequence.length;
  return {
    error: null,
    warnings,
    sequence,
    N,
    blanks,
    obi,
    omitted,
    cover,
    back,
    body,
    coverAuto,
    backAuto,
    coverCandidates,
    backCandidates,
  };
}

/**
 * 0.19: 紙の半分(枠)にページを置くときの大きさと位置。出力とプレビューで共通に使う。
 * fit "fit" 収める(比率を保って枠に収める・余白が出る) / "fill" 紙いっぱい(比率を保って枠を埋め、はみ出しは切る) /
 * "actual" 元の大きさ(拡大縮小しない。はみ出しは切る)
 * @returns {{s:number, x:number, y:number, clip:boolean}} x, y は枠の左下からの位置
 */
export function placeInCell(dw, dh, cellW, cellH, fit = "fit") {
  const s = fit === "fill" ? Math.max(cellW / dw, cellH / dh) : fit === "actual" ? 1 : Math.min(cellW / dw, cellH / dh);
  const x = (cellW - dw * s) / 2;
  const y = (cellH - dh * s) / 2;
  return { s, x, y, clip: dw * s > cellW + 0.5 || dh * s > cellH + 0.5 };
}

/** 余白の大きさ(mm)。収めるときに、枠の左右・上下にできる余白の片側分 */
export function fitMarginMm(dw, dh, cellW, cellH) {
  const { s, x, y } = placeInCell(dw, dh, cellW, cellH, "fit");
  const mm = v => Math.round((v * 25.4) / 72);
  return { side: mm(Math.max(0, x)), top: mm(Math.max(0, y)), scale: s };
}

/** 分冊の数(signatureSheets が 0 以下なら 1 冊)。N は 4 の倍数 */
export function signatureCount(N, signatureSheets = 0) {
  const per = 4 * Math.floor(signatureSheets || 0);
  if (!(per > 0) || N <= 0) {
    return N > 0 ? 1 : 0;
  }
  return Math.ceil(N / per);
}

/**
 * 中綴じの面付け。position は本体の並び(白紙を含む)での 1始まりの位置。
 * 分冊(signatureSheets > 0): 並びを 4 * signatureSheets ページずつに区切り、それぞれを 1 冊の中綴じとして面付けする
 * (最後の冊は余り)。position は全体の並びでの位置のまま。
 * @param {number} N
 * @param {"ltr"|"rtl"} [direction]
 * @param {{signatureSheets?:number}} [opts]
 * @returns {Array<{sheet:number, front:[number,number], back:[number,number], signature:number, sheetInSignature:number}>} [左, 右]
 */
export function imposition(N, direction = "ltr", { signatureSheets = 0 } = {}) {
  if (N % 4 !== 0) {
    throw new Error(t("bookbindin_095"));
  }
  const per = Math.floor(signatureSheets || 0) > 0 ? 4 * Math.floor(signatureSheets) : N;
  const sheets = [];
  let signature = 0;
  for (let start = 0; start < N; start += per) {
    const n = Math.min(per, N - start); // この冊のページ数(4 の倍数)
    signature++;
    for (let k = 1; k <= n / 4; k++) {
      let front = [start + n - 2 * (k - 1), start + 2 * k - 1];
      let back = [start + 2 * k, start + n - 2 * k + 1];
      if (direction === "rtl") {
        front = [front[1], front[0]];
        back = [back[1], back[0]];
      }
      sheets.push({ sheet: sheets.length + 1, front, back, signature, sheetInSignature: k });
    }
  }
  return sheets;
}

/**
 * 0.9.2: 用紙1枚の表・裏に置くページの並び(出力とプレビューで共通に使う)。
 * 長辺とじで印刷すると裏面が上下逆さまになるため、裏面は左右を入れ替えて180度回して作る。
 * @param {{front:[number,number], back:[number,number]}} sheet imposition() の1枚
 * @param {"short"|"long"} [duplex] 両面の綴じ方向
 * @returns {{front:[number,number], back:[number,number], backRotate:number}}
 */
export function sheetSides(sheet, duplex = "short") {
  return duplex === "long"
    ? { front: sheet.front, back: [sheet.back[1], sheet.back[0]], backRotate: 180 }
    : { front: sheet.front, back: sheet.back, backRotate: 0 };
}

// 0.9.3: 「印刷互換性重視」(画像化)の出力の、見込みの大きさ。保存(Chrome の Blob)に
// 載せられる目安(2GB)より少し小さめにしておく
export const RASTER_SAFE_BYTES = 1.8 * 1024 * 1024 * 1024;

/**
 * 画像化した出力の見込みの大きさ(バイト)。写真・スキャンの面を JPEG(0.95)の 1px あたり 1.6バイト と見て概算する
 * (0.13.0 から文字中心の面は PNG になり、実際はこれより小さくなることが多い)。
 * @param {number} N 本体のページ数(4の倍数)
 * @param {{width:number,height:number,label:string}} paper 印刷用紙(pt)
 * @param {number} dpi
 * @returns {number}
 */
export function estimateRasterizedBytes(N, paper, dpi) {
  const pxW = Math.round((paper.width / 72) * dpi);
  const pxH = Math.round((paper.height / 72) * dpi);
  const faces = Math.max(0, Math.ceil(N / 4)) * 2; // 用紙1枚 = 表+裏の2面
  return Math.round(faces * pxW * pxH * 1.6);
}

/** ページの大きさ(回転を反映した見た目の大きさ) */
export function displaySize(width, height, rotate = 0) {
  return ((rotate % 180) + 180) % 180 === 90 ? { width: height, height: width } : { width, height };
}

/**
 * ページの大きさがそろっているかを調べ、基準の大きさを決める。
 * @param {Array<{width:number,height:number}>} sizes 本体のページの見た目の大きさ(並び順)
 * @param {"mode"|"first"|"page"} ref 最も多い大きさ / 最初のページ / 指定したページ(0.5)
 * @param {{width:number,height:number}|null} [pageSize] ref が "page" のときの、指定したページの大きさ
 */
export function referenceSize(sizes, ref = "mode", pageSize = null) {
  const TOL = 2; // pt(スキャンの端数などの誤差は同じ大きさとみなす)
  const groups = [];
  for (const s of sizes) {
    const g = groups.find(x => Math.abs(x.width - s.width) <= TOL && Math.abs(x.height - s.height) <= TOL);
    if (g) {
      g.count++;
    } else {
      groups.push({ width: s.width, height: s.height, count: 1 });
    }
  }
  if (!groups.length) {
    return { width: 595.28, height: 841.89, mixed: false, kinds: 0 };
  }
  if (ref === "page" && pageSize) {
    return { width: pageSize.width, height: pageSize.height, mixed: groups.length > 1, kinds: groups.length };
  }
  const chosen = ref === "first" ? groups.find(g => Math.abs(g.width - sizes[0].width) <= TOL && Math.abs(g.height - sizes[0].height) <= TOL) : [...groups].sort((a, b) => b.count - a.count)[0];
  return { width: chosen.width, height: chosen.height, mixed: groups.length > 1, kinds: groups.length };
}

/**
 * 元のページの大きさから、面付けに使う用紙を推定する(2ページを横に並べて収まるもの)。
 * 例: A5 縦 → A4 横、B5 縦 → B4 横。
 * @returns {{id:string, label:string, width:number, height:number, scale:number}}
 */
export function estimatePaper(pageWidth, pageHeight) {
  const needW = pageWidth * 2;
  const needH = pageHeight;
  const options = Object.entries(PAPERS).map(([id, p]) => ({
    id,
    ...p,
    scale: Math.min(p.width / needW, p.height / needH),
  }));
  // 3% までの縮小で収まる用紙のうち、いちばん小さいもの(= 拡大縮小がいちばん少ないもの)
  const fitting = options.filter(o => o.scale >= 0.97).sort((a, b) => a.scale - b.scale);
  if (fitting.length) {
    const best = fitting[0];
    // 大きすぎる(元のページより 1.15 倍以上に拡大する)用紙しか無いときは、元の大きさの2ページ分にする
    if (best.scale <= 1.15) {
      return best;
    }
  }
  if (!fitting.length) {
    // どれにも収まらない大きなページ: いちばん大きく印刷できる用紙
    return options.sort((a, b) => b.scale - a.scale)[0];
  }
  return doublePaper(pageWidth, pageHeight);
}

/** 元のページ2枚分の大きさの用紙 */
export function doublePaper(pageWidth, pageHeight) {
  return { id: "double", label: t("options_165"), width: pageWidth * 2, height: pageHeight, scale: 1 };
}

/** 用紙の指定(設定値)から用紙を決める */
export function resolvePaper(choice, refSize) {
  if (choice === "double") {
    return doublePaper(refSize.width, refSize.height);
  }
  if (choice && PAPERS[choice]) {
    const p = PAPERS[choice];
    return { id: choice, ...p, scale: Math.min(p.width / (refSize.width * 2), p.height / refSize.height) };
  }
  return estimatePaper(refSize.width, refSize.height);
}

/**
 * 完成する本のページの大きさ(0.9): 面付けした用紙を縦に半分に折った1ページぶん。
 * 例: A4 横(841.89×595.28) → A5 縦(420.94×595.28)
 */
export function finishedSize(paper) {
  return { width: paper.width / 2, height: paper.height };
}

/** ページの大きさを mm の表記にする(例: 「148×210 mm」) */
export function sizeLabelMm({ width, height }) {
  return `${Math.round((width * 25.4) / 72)}×${Math.round((height * 25.4) / 72)} mm`;
}

/**
 * 「5, 12」「5の後ろに2枚 → 5, 5」のような白紙の位置の指定を読み取る(0は先頭、1以上は元ページ番号の配列)。
 * 区切りは「、」「,」「;」「/」のどれでもよい(0.9.2)。
 * @returns {{after:number[], error:string|null, truncated:boolean}} truncated: 1つの指定が3枚を超えていたら true
 */
export function parseBlankPositions(text) {
  const s = String(text || "").normalize("NFKC").replace(/[、,;\/]/g, " ").trim();
  if (!s) {
    return { after: [], error: null, truncated: false };
  }
  const after = [];
  let truncated = false;
  for (const token of s.split(/\s+/)) {
    const m = token.match(/^(\d+)(?:[x×*](\d+))?$/i);
    if (!m) {
      return { after: [], error: t("bookbindin_096", token), truncated: false };
    }
    const count = m[2] ? Number(m[2]) : 1;
    if (count > 3) {
      truncated = true;
    }
    for (let k = 0; k < Math.min(count, 3); k++) {
      after.push(Number(m[1]));
    }
  }
  return { after, error: null, truncated };
}
