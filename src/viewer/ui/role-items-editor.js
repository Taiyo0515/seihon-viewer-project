/**
 * 0.5: 「カバー・表紙・帯などのページ」の項目を編集する表(製本用PDF出力の画面の詳細設定と、拡張機能の詳細設定で使う)。
 *  - 表示: 製本用PDF出力の画面・右クリックの「ページ役割」・役割の一覧に出すか
 *  - 複数: 製本用PDF出力の画面で、複数のページを選べるか(カバーの表紙・裏表紙は1ページなので選べない)
 *  - 追加した項目は、名前・使い道を変えたり、消したりできる
 *  - ↑↓ で並びを変える
 */

import {
  COVER_IDS,
  MAX_CUSTOM_ROLES,
  MAX_ROLE_LABEL,
  ROLE_USE_VALUES,
  cleanRoleLabel,
  isBuiltinRole,
  nextCustomRoleId,
  normalizeRoleItems,
  roleItemLabel,
} from "../../common/role-items.js";
import { t } from "../../common/i18n.js";

const USE_LABEL = {
  obi: t("options_192"),
  cover: t("roleitemse_001"),
  back: t("roleitemse_002"),
  none: t("options_189"),
};

/**
 * @param {HTMLElement} container
 * @param {object} o
 * @param {() => Array} o.getItems いまの項目(設定 bindRoleItems)
 * @param {(items:Array) => Promise<void>|void} o.save 変えた項目を保存する
 * @param {string} [o.idPrefix] 部品の id の頭
 * @param {(message:string) => void} [o.notify]
 */
export function buildRoleItemsEditor(container, { getItems, save, idPrefix = "ri", notify = null }) {
  container.classList.add("sh-ri");
  // 保存の知らせが届く前に作り直しても古い内容に戻らないよう、いまの内容を手元に持つ
  let current = normalizeRoleItems(getItems());
  const render = () => {
    const items = current;
    container.textContent = "";
    const table = document.createElement("table");
    table.className = "sh-ri-table";
    const head = document.createElement("tr");
    for (const [text, cls] of [
      [t("options_023"), "sh-ri-c-show"],
      [t("roleitemse_003"), "sh-ri-c-name"],
      [t("roleitemse_004"), "sh-ri-c-multi"],
      [t("roleitemse_005"), "sh-ri-c-use"],
      ["", "sh-ri-c-ops"],
    ]) {
      const th = document.createElement("th");
      th.textContent = text;
      th.className = cls;
      th.scope = "col";
      head.append(th);
    }
    const thead = document.createElement("thead");
    thead.append(head);
    const tbody = document.createElement("tbody");
    table.append(thead, tbody);

    const commit = async (next, message = null) => {
      current = normalizeRoleItems(next);
      render();
      await save(current);
      if (message) {
        notify?.(message);
      }
    };

    items.forEach((item, index) => {
      const builtin = isBuiltinRole(item.id);
      const tr = document.createElement("tr");
      tr.dataset.roleId = item.id;
      // 表示
      const show = document.createElement("input");
      show.type = "checkbox";
      show.checked = item.show;
      show.id = `${idPrefix}-show-${item.id}`;
      show.setAttribute("aria-label", t("roleitemse_006", roleItemLabel(item)));
      show.addEventListener("change", () => commit(items.map(x => (x.id === item.id ? { ...x, show: show.checked } : x))));
      // 項目の名前
      let name;
      if (builtin) {
        name = document.createElement("label");
        name.htmlFor = show.id;
        name.textContent = roleItemLabel(item);
      } else {
        name = document.createElement("input");
        name.type = "text";
        name.className = "sh-ri-name";
        name.value = item.label;
        name.maxLength = MAX_ROLE_LABEL;
        name.setAttribute("aria-label", t("roleitemse_007"));
        name.addEventListener("change", () => {
          const label = cleanRoleLabel(name.value);
          if (!label || items.some(x => x.id !== item.id && roleItemLabel(x) === label)) {
            notify?.(label ? t("roleitemse_008", label) : t("roleitemse_009"));
            name.value = item.label;
            return;
          }
          commit(items.map(x => (x.id === item.id ? { ...x, label } : x)));
        });
      }
      // 複数
      const multi = document.createElement("input");
      multi.type = "checkbox";
      multi.checked = item.multi;
      multi.id = `${idPrefix}-multi-${item.id}`;
      const cover = COVER_IDS.includes(item.id);
      multi.disabled = cover;
      multi.title = cover ? t("roleitemse_010") : t("roleitemse_011");
      multi.setAttribute("aria-label", t("roleitemse_012", roleItemLabel(item)));
      multi.addEventListener("change", () => commit(items.map(x => (x.id === item.id ? { ...x, multi: multi.checked } : x))));
      // 使い道(追加した項目だけ。決まった項目は「付属の出力」の欄で変える)
      let use;
      if (builtin) {
        use = document.createElement("span");
        use.className = "sh-ri-muted";
        use.textContent = cover ? (item.id === "cover" ? t("roleitemse_013") : t("roleitemse_014")) : t("roleitemse_015");
      } else {
        use = document.createElement("select");
        use.className = "sh-select sh-select-small";
        use.setAttribute("aria-label", t("roleitemse_016", item.label));
        for (const v of ROLE_USE_VALUES) {
          const o = document.createElement("option");
          o.value = v;
          o.textContent = USE_LABEL[v];
          use.append(o);
        }
        use.value = item.use;
        use.addEventListener("change", () => commit(items.map(x => (x.id === item.id ? { ...x, use: use.value } : x))));
      }
      // 並べ替え・削除
      const ops = document.createElement("span");
      ops.className = "sh-ri-ops";
      const move = (delta, label) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "sh-ri-btn";
        b.textContent = delta < 0 ? "↑" : "↓";
        b.title = label;
        b.setAttribute("aria-label", t("roleitemse_017", roleItemLabel(item), label));
        const to = index + delta;
        b.disabled = to < 0 || to >= items.length;
        b.addEventListener("click", () => {
          const next = [...items];
          [next[index], next[to]] = [next[to], next[index]];
          commit(next);
        });
        return b;
      };
      ops.append(move(-1, t("cpUp")), move(1, t("cpDown")));
      if (!builtin) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "sh-ri-btn sh-ri-del";
        del.textContent = t("ceDelete");
        del.setAttribute("aria-label", t("roleitemse_018", item.label));
        del.addEventListener("click", () => {
          if (!confirm(t("roleitemse_019", item.label))) {
            return;
          }
          commit(
            items.filter(x => x.id !== item.id),
            t("roleitemse_020", item.label)
          );
        });
        ops.append(del);
      }
      for (const [el, cls] of [
        [show, "sh-ri-c-show"],
        [name, "sh-ri-c-name"],
        [multi, "sh-ri-c-multi"],
        [use, "sh-ri-c-use"],
        [ops, "sh-ri-c-ops"],
      ]) {
        const td = document.createElement("td");
        td.className = cls;
        td.append(el);
        tr.append(td);
      }
      tbody.append(tr);
    });

    // 追加
    const add = document.createElement("div");
    add.className = "sh-ri-add";
    const input = document.createElement("input");
    input.type = "text";
    input.id = `${idPrefix}-new`;
    input.className = "sh-ri-name";
    input.placeholder = t("roleitemse_021");
    input.maxLength = MAX_ROLE_LABEL;
    input.setAttribute("aria-label", t("roleitemse_022"));
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `${idPrefix}-add`;
    btn.className = "sh-btn sh-btn-small";
    btn.textContent = t("roleitemse_023");
    const customs = items.filter(x => !isBuiltinRole(x.id)).length;
    btn.disabled = customs >= MAX_CUSTOM_ROLES;
    const doAdd = () => {
      const label = cleanRoleLabel(input.value);
      if (!label) {
        notify?.(t("roleitemse_024"));
        input.focus();
        return;
      }
      if (items.some(x => roleItemLabel(x) === label)) {
        notify?.(t("roleitemse_008", label));
        input.focus();
        return;
      }
      commit([...items, { id: nextCustomRoleId(items), label, show: true, multi: true, use: "obi" }], t("roleitemse_025", label));
    };
    btn.addEventListener("click", doAdd);
    input.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        doAdd();
      }
    });
    add.append(input, btn);
    const help = document.createElement("p");
    help.className = "sh-ri-help";
    help.textContent =
      t("roleitemse_026") +
      t("roleitemse_027");
    container.append(table, add, help);
  };
  render();
  return {
    render,
    /** 設定から読み直して作り直す */
    reload() {
      current = normalizeRoleItems(getItems());
      render();
    },
  };
}
