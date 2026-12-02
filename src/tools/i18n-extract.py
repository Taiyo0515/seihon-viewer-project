"""
UI文字列の多言語化ツール(開発用)。

  python tools/i18n-extract.py extract WORK FILE...   日本語を含む文字列を抽出し WORK/items.json と WORK/items.tsv を作る
  python tools/i18n-extract.py apply WORK             WORK/en.tsv(「id<TAB>英訳」、英訳が "-" なら対象外)を適用する
  python tools/i18n-extract.py scan FILE...           コメント以外に日本語が残っている行を表示する

JS: 文字列リテラル "..." '...' `...${a}...` を t("key", a) に置き換え、common/i18n.js の import を加える。
    入れ子のテンプレートは外側だけを対象にする(内側は次の回で抽出される)。
HTML: 日本語を含む要素に data-i18n / data-i18n-html / data-i18n-attr を付ける。
      ほかの要素を含む文字は <span data-i18n> で包む。
文言は _locales/ja と _locales/en の messages.json に追記する。同じ日本語の文言は同じキーを使い回す。
"""
import html as htmllib, io, json, os, re, sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JP = re.compile("[\u3040-\u30ff\u4e00-\u9fff]")
BS = chr(92)

# ---------------------------------------------------------------- JS lexer
REGEX_PREV = set("(,=:[!&|?{};+-*%<>~^")
REGEX_WORDS = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await"}


def scan_string(s, i):
    q = s[i]
    j = i + 1
    while j < len(s):
        c = s[j]
        if c == BS:
            j += 2
            continue
        if c == q or c == "\n":
            return j + 1
        j += 1
    return j


def scan_template(s, i):
    """i は ` の位置。終わりの ` の次の位置と、${...} の (開始, 終了) の一覧を返す。"""
    j = i + 1
    exprs = []
    while j < len(s):
        c = s[j]
        if c == BS:
            j += 2
            continue
        if c == "`":
            return j + 1, exprs
        if s.startswith("${", j):
            k = scan_code(s, j + 2, stop="}")
            exprs.append((j + 2, k))
            j = k + 1
            continue
        j += 1
    return j, exprs


def scan_regex(s, i):
    j = i + 1
    cls = False
    while j < len(s):
        c = s[j]
        if c == BS:
            j += 2
            continue
        if c == "\n":
            return j
        if cls:
            if c == "]":
                cls = False
        elif c == "[":
            cls = True
        elif c == "/":
            j += 1
            while j < len(s) and (s[j].isalnum() or s[j] == "_"):
                j += 1
            return j
        j += 1
    return j


def scan_code(s, i, stop=None, found=None):
    """コードを読み進める。stop の文字(対応が取れたもの)で止まる。found があればトップレベルの文字列を記録。"""
    depth = 0
    prev = "("  # 直前の意味のある文字(正規表現の判定用)
    prev_word = ""
    n = len(s)
    while i < n:
        c = s[i]
        if c in "\"'":
            j = scan_string(s, i)
            if found is not None:
                found.append(("str", i, j, None))
            i = j
            prev, prev_word = "a", ""
            continue
        if c == "`":
            j, exprs = scan_template(s, i)
            if found is not None:
                found.append(("tpl", i, j, exprs))
            i = j
            prev, prev_word = "a", ""
            continue
        if s.startswith("//", i):
            j = s.find("\n", i)
            i = n if j < 0 else j
            continue
        if s.startswith("/*", i):
            j = s.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        if c == "/":
            if prev in REGEX_PREV or prev_word in REGEX_WORDS:
                i = scan_regex(s, i)
                prev, prev_word = "a", ""
                continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            if depth == 0 and stop == c:
                return i
            depth -= 1
        if c.isspace():
            i += 1
            continue
        if c.isalnum() or c in "_$":
            j = i
            while j < n and (s[j].isalnum() or s[j] in "_$"):
                j += 1
            prev_word = s[i:j]
            prev = "a"
            i = j
            continue
        prev, prev_word = c, ""
        i += 1
    return i


def js_literals(src):
    found = []
    scan_code(src, 0, found=found)
    return found


def js_message(src, kind, a, b, exprs):
    """リテラル → (日本語メッセージ, 引数の式)"""
    if kind == "str":
        body = src[a + 1:b - 1]
        args = []
    else:
        parts, args, pos = [], [], a + 1
        for (x, y) in exprs:
            parts.append(src[pos:x - 2])
            args.append(src[x:y].strip())
            parts.append(f"${len(args)}")
            pos = y + 1
        parts.append(src[pos:b - 1])
        body = "".join(parts)
    body = re.sub(BS * 2 + r"(u\{?[0-9a-fA-F]+\}?|x[0-9a-fA-F]{2}|.)", lambda m: unescape_js(m.group(1)), body, flags=re.S)
    return body, args


def unescape_js(e):
    if e.startswith("u"):
        return chr(int(e.strip("u{}"), 16))
    if e.startswith("x") and len(e) == 3:
        return chr(int(e[1:], 16))
    return {"n": "\n", "t": "\t", "r": "\r", "0": "\0", "\n": ""}.get(e, e)


def js_items(f, src):
    items = []
    lines = src.split("\n")
    for kind, a, b, exprs in js_literals(src):
        text = src[a:b]
        if kind == "tpl":
            # 式の中を除いた部分に日本語があるか
            outer = text
            for (x, y) in reversed(exprs):
                outer = outer[: x - a] + outer[y - a:]
            if not JP.search(outer):
                continue
        elif not JP.search(text):
            continue
        ja, args = js_message(src, kind, a, b, exprs)
        line = src.count("\n", 0, a) + 1
        ctx = lines[line - 1].strip()
        before = src[:a].rstrip()
        after = src[b:].lstrip()
        auto = ""
        if re.search(r"console\.\w+\(\s*$", before) or re.search(r"console\.\w+\(", ctx):
            auto = "console"
        elif after.startswith(":") and (before.endswith("{") or before.endswith(",")):
            auto = "key"
        elif re.search(r"\bcase\s*$", before) or before.endswith("import") or re.search(r"\bfrom\s*$", before):
            auto = "code"
        items.append({"file": f, "kind": "js", "start": a, "end": b, "raw": text, "ja": ja, "args": args, "line": line, "ctx": ctx, "auto": auto})
    return items


# ---------------------------------------------------------------- HTML
INLINE = {"b", "strong", "i", "em", "code", "kbd", "br", "small", "span", "a", "sub", "sup", "ruby", "rt", "rp", "u", "mark", "q", "abbr", "s", "wbr", "var", "samp"}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "param"}
TEXT_ATTRS = ("title", "aria-label", "placeholder", "alt", "aria-description", "label", "aria-roledescription")


class Node:
    def __init__(self, tag, attrs, s, e, parent):
        self.tag, self.attrs, self.s, self.e, self.parent = tag, dict(attrs), s, e, parent
        self.children = []  # Node または ("text", start, end)
        self.cs = None  # 終了タグの開始位置
        self.ce = None


class Tree(HTMLParser):
    def __init__(self, src):
        super().__init__(convert_charrefs=False)
        self.src = src
        self.lineoff = [0]
        for m in re.finditer("\n", src):
            self.lineoff.append(m.end())
        self.root = Node("#root", [], 0, 0, None)
        self.cur = self.root
        self.feed(src)
        self.close()

    def off(self):
        l, c = self.getpos()
        return self.lineoff[l - 1] + c

    def handle_starttag(self, tag, attrs):
        s = self.off()
        raw = self.get_starttag_text()
        n = Node(tag, attrs, s, s + len(raw), self.cur)
        self.cur.children.append(n)
        if tag not in VOID and not raw.endswith("/>"):
            self.cur = n

    def handle_startendtag(self, tag, attrs):
        s = self.off()
        raw = self.get_starttag_text()
        self.cur.children.append(Node(tag, attrs, s, s + len(raw), self.cur))

    def handle_endtag(self, tag):
        s = self.off()
        n = self.cur
        while n is not self.root and n.tag != tag:
            n = n.parent
        if n is self.root:
            return
        # 閉じていない子は、ここで閉じたことにする
        m = self.cur
        while m is not n:
            m.cs = m.ce = s
            m = m.parent
        n.cs = s
        n.ce = self.src.find(">", s) + 1
        self.cur = n.parent

    def _text(self, data):
        s = self.off()
        self.cur.children.append(("text", s, s + len(data)))

    handle_data = _text

    def handle_entityref(self, name):
        s = self.off()
        self.cur.children.append(("text", s, s + len(name) + 2))

    def handle_charref(self, name):
        s = self.off()
        self.cur.children.append(("text", s, s + len(name) + 3))


def subtree_text(src, n):
    out = []
    for c in n.children:
        if isinstance(c, tuple):
            out.append(src[c[1]:c[2]])
        else:
            out.append(subtree_text(src, c))
    return "".join(out)


def inline_only(n):
    for c in n.children:
        if isinstance(c, tuple):
            continue
        if c.tag not in INLINE:
            return False
        if any(k == "id" or k == "name" or (k.startswith("data-") and not k.startswith("data-i18n")) for k in c.attrs):
            return False
        if "data-i18n" in c.attrs or "data-i18n-html" in c.attrs or not inline_only(c):
            return False
    return True


def norm(s):
    return re.sub(r"\s+", " ", s).strip()


def html_items(f, src):
    tree = Tree(src)
    items = []

    def add(kind, n, ja, extra=None):
        line = src.count("\n", 0, n.s if n else extra[0]) + 1
        it = {"file": f, "kind": kind, "ja": ja, "args": [], "line": line, "ctx": "", "auto": ""}
        if n is not None:
            it["at"] = n.s + 1 + len(n.tag)
            it["tag"] = n.tag
        if extra:
            it["span"] = extra
        items.append(it)
        return it

    def walk(n):
        if n.tag in ("script", "style"):
            return
        # 属性
        have = n.attrs.get("data-i18n-attr") or ""
        for a in TEXT_ATTRS:
            v = n.attrs.get(a)
            if v and JP.search(v) and f"{a}:" not in have:
                it = add("attr", n, htmllib.unescape(v))
                it["attr"] = a
        if n.tag == "#root":
            for c in n.children:
                if not isinstance(c, tuple):
                    walk(c)
            return
        if "data-i18n" in n.attrs or "data-i18n-html" in n.attrs:
            return
        if n.cs is None:
            return
        text = subtree_text(src, n)
        if not JP.search(text):
            for c in n.children:
                if not isinstance(c, tuple):
                    walk(c)
            return
        if n.tag in ("textarea", "template"):
            return
        has_el = any(not isinstance(c, tuple) for c in n.children)
        if not has_el:
            add("text", n, norm(htmllib.unescape(src[n.e:n.cs])))
            return
        if inline_only(n):
            inner = norm(src[n.e:n.cs])
            add("html", n, inner)  # 中の要素の属性(title など)も一緒に訳される
            return
        # ブロックの子を含む: 直下の文字だけを包む
        for c in n.children:
            if isinstance(c, tuple):
                t = src[c[1]:c[2]]
                if JP.search(t):
                    lead = len(t) - len(t.lstrip())
                    trail = len(t.rstrip())
                    add("wrap", None, norm(htmllib.unescape(t)), [c[1] + lead, c[1] + trail])
            else:
                walk(c)

    walk(tree.root)
    for it in items:
        it["ctx"] = it["ja"][:60]
        if "<" in it["ja"] and it["kind"] == "html":
            pass
    return items


# ---------------------------------------------------------------- commands
ALIAS = os.path.join(ROOT, "tools", "i18n-aliases.json")


def load_aliases():
    """書き直す前の日本語 → キー(書き直した文言も同じキーを使い回すため)"""
    try:
        return json.load(io.open(ALIAS, encoding="utf-8"))
    except FileNotFoundError:
        return {}


def save_aliases(a):
    with io.open(ALIAS, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(a, fh, ensure_ascii=False, indent=1, sort_keys=True)


def load_locales():
    locs = {}
    for loc in ("ja", "en"):
        p = os.path.join(ROOT, "_locales", loc, "messages.json")
        locs[loc] = (p, json.load(io.open(p, encoding="utf-8")))
    return locs


def save_locales(locs):
    for p, d in locs.values():
        with io.open(p, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(d, fh, ensure_ascii=False, indent=2)
            fh.write("\n")


def to_entry(msg):
    nums = sorted(set(re.findall(r"\$(\d)", msg)))
    if not nums:
        return {"message": msg.replace("$", "$$")}
    m = re.sub(r"\$(?!\d)", "$$$$", msg)
    m = re.sub(r"\$(\d)", r"$P\1$", m)
    return {"message": m, "placeholders": {f"p{d}": {"content": f"${d}"} for d in nums}}


def from_entry(e):
    m = e["message"]
    m = re.sub(r"\$P(\d)\$", r"$\1", m, flags=re.I)
    return m.replace("$$", "$")


def extract(work, files):
    os.makedirs(work, exist_ok=True)
    items = []
    for f in files:
        f = f.replace(BS, "/")
        src = io.open(os.path.join(ROOT, f), encoding="utf-8").read()
        items += (html_items if f.endswith(".html") else js_items)(f, src)
    locs = load_locales()
    known = {**load_aliases(), **{from_entry(v): k for k, v in locs["ja"][1].items()}}
    with io.open(os.path.join(work, "items.tsv"), "w", encoding="utf-8", newline="\n") as fh:
        for i, it in enumerate(items):
            it["id"] = i
            it["reuse"] = known.get(it["ja"], "")
            flag = it["auto"] or ("=" + it["reuse"] if it["reuse"] else "")
            ja = it["ja"].replace("\n", "\\n").replace("\t", " ")
            args = (" ARGS:" + " | ".join(it["args"])) if it["args"] else ""
            ctx = "" if it["kind"] != "js" else "  «" + it["ctx"][:110] + "»"
            fh.write(f"{i}\t{it['file'].split('/')[-1]}:{it['line']}\t{it['kind']}\t{flag}\t{ja}{args}{ctx}\n")
    json.dump(items, io.open(os.path.join(work, "items.json"), "w", encoding="utf-8"), ensure_ascii=False)
    print(len(items), "items;", sum(1 for x in items if x["reuse"]), "reusable;", sum(1 for x in items if x["auto"]), "auto-skip")


def new_key(f, locs, used):
    base = re.sub(r"[^a-z0-9]", "", os.path.splitext(os.path.basename(f))[0].lower())[:10] or "msg"
    i = 1
    while True:
        k = f"{base}_{i:03d}"
        if k not in locs["en"][1] and k not in used:
            return k
        i += 1


def apply(work):
    items = json.load(io.open(os.path.join(work, "items.json"), encoding="utf-8"))
    en = {}
    janew = {}  # 書き直した日本語(3列目)
    for line in io.open(os.path.join(work, "en.tsv"), encoding="utf-8"):
        line = line.rstrip("\n")
        if not line.strip() or line.startswith("#"):
            continue
        i, _, rest = line.partition("\t")
        e, _, j = rest.partition("\t")
        en[int(i)] = e.replace("\\n", "\n")
        if j:
            janew[int(i)] = j.replace("\\n", "\n")
    locs = load_locales()
    aliases = load_aliases()
    known = {**aliases, **{from_entry(v): k for k, v in locs["ja"][1].items()}}
    used = set()
    edits = {}  # file -> [(pos, end, text)]
    attr_add = {}  # (file, at) -> [(attr, key)]
    missing = []
    for it in items:
        e = en.get(it["id"])
        if e is None and it["ja"] in known:
            e = ""
        if e is None:
            if it["auto"]:
                continue
            if it["reuse"]:
                e = ""
            else:
                missing.append(it["id"])
                continue
        if e == "-":
            continue
        key = known.get(it["ja"])
        if not key:
            if not e:
                missing.append(it["id"])
                continue
            key = new_key(it["file"], locs, used)
            used.add(key)
            known[it["ja"]] = key
            if it["id"] in janew:
                aliases[it["ja"]] = key
            locs["ja"][1][key] = to_entry(janew.get(it["id"], it["ja"]))
            locs["en"][1][key] = to_entry(e)
        f = it["file"]
        if it["kind"] == "js":
            call = f't("{key}"' + "".join(", " + a for a in it["args"]) + ")"
            edits.setdefault(f, []).append((it["start"], it["end"], call, it["raw"]))
        elif it["kind"] == "text":
            edits.setdefault(f, []).append((it["at"], it["at"], f' data-i18n="{key}"', ""))
        elif it["kind"] == "html":
            edits.setdefault(f, []).append((it["at"], it["at"], f' data-i18n-html="{key}"', ""))
        elif it["kind"] == "attr":
            attr_add.setdefault((f, it["at"]), []).append(f'{it["attr"]}:{key}')
        elif it["kind"] == "wrap":
            a, b = it["span"]
            edits.setdefault(f, []).append((b, b, "</span>", ""))
            edits.setdefault(f, []).append((a, a, f'<span data-i18n="{key}">', ""))
    if missing:
        print("no translation for ids:", missing[:50], "..." if len(missing) > 50 else "")
    for (f, at), pairs in attr_add.items():
        edits.setdefault(f, []).append((at, at, "@ATTR@" + ";".join(pairs), ""))
    for f, eds in edits.items():
        p = os.path.join(ROOT, f)
        src = io.open(p, encoding="utf-8").read()
        # 後ろから適用する(同じ位置では先に入れたものが後ろになるよう安定に)
        for a, b, text, raw in sorted(eds, key=lambda x: (x[0], x[1]), reverse=True):
            if raw and src[a:b] != raw:
                print("mismatch", f, a, raw[:40])
                continue
            if text.startswith("@ATTR@"):
                pairs = text[6:]
                # 既存の data-i18n-attr があれば足す
                tag_end = src.find(">", a)
                m = re.search(r'data-i18n-attr="([^"]*)"', src[a:tag_end])
                if m:
                    s0 = a + m.start(1)
                    src = src[:s0] + m.group(1) + ";" + pairs + src[s0 + len(m.group(1)):]
                    continue
                text = f' data-i18n-attr="{pairs}"'
            src = src[:a] + text + src[b:]
        if f.endswith(".js") and "t(\"" in src and not re.search(r"import \{[^}]*\bt\b[^}]*\} from \"[./]*(common/)?i18n\.js\"", src):
            rel = os.path.relpath(os.path.join(ROOT, "common", "i18n.js"), os.path.dirname(p)).replace(BS, "/")
            rel = rel if rel.startswith(".") else "./" + rel
            imp = f'import {{ t }} from "{rel}";\n'
            last = None
            for m in re.finditer(r"^import\b[\s\S]*?from\s*[\"'][^\"']+[\"'];?[ \t]*\n|^import\s*[\"'][^\"']+[\"'];?[ \t]*\n", src, re.M):
                last = m
            pos = last.end() if last else 0
            src = src[:pos] + imp + src[pos:]
        if f.endswith(".html") and "data-i18n" in src and "i18n.js" not in src:
            rel = os.path.relpath(os.path.join(ROOT, "common", "i18n.js"), os.path.dirname(p)).replace(BS, "/")
            src = re.sub(r"(<head[^>]*>)", lambda m: m.group(1) + f'\n    <script type="module" src="{rel}"></script>', src, count=1)
        io.open(p, "w", encoding="utf-8", newline="").write(src)
    save_locales(locs)
    save_aliases(aliases)
    print("applied", sum(len(v) for v in edits.values()), "edits in", len(edits), "files")


def scan(files):
    for f in files:
        src = io.open(os.path.join(ROOT, f), encoding="utf-8").read()
        if f.endswith(".html"):
            for it in html_items(f, src):
                print(f"{f}:{it['line']} [{it['kind']}] {it['ja'][:80]}")
            continue
        for it in js_items(f, src):
            print(f"{f}:{it['line']} {it['auto'] or ''} {it['raw'][:90]!s}".replace("\n", " "))


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "extract":
        extract(sys.argv[2], sys.argv[3:])
    elif cmd == "apply":
        apply(sys.argv[2])
    elif cmd == "scan":
        scan(sys.argv[2:])
