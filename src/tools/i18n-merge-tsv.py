"""TSV (key<TAB>ja<TAB>en、$1..$9 は差し込み) を _locales/{ja,en}/messages.json に追加・上書きする。
使い方: python tools/i18n-merge-tsv.py FILE.tsv [...]
"""
import json, re, sys, pathlib

root = pathlib.Path(__file__).resolve().parent.parent

def entry(text):
    text = text.replace("\n", "\n")
    nums = sorted(set(re.findall(r"\$(\d)", text)))
    if not nums:
        return {"message": text.replace("$", "$$")}
    msg = re.sub(r"\$(\d)", lambda m: f"$P{m.group(1)}$", text)
    return {"message": msg, "placeholders": {f"p{n}": {"content": f"${n}"} for n in nums}}

rows = []
for path in sys.argv[1:]:
    for n, line in enumerate(pathlib.Path(path).read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) != 3:
            sys.exit(f"{path}:{n}: expected 3 columns, got {len(parts)}")
        rows.append(parts)

for col, loc in ((1, "ja"), (2, "en")):
    f = root / "_locales" / loc / "messages.json"
    data = json.loads(f.read_text(encoding="utf-8"))
    for row in rows:
        data[row[0]] = entry(row[col])
    f.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"merged {len(rows)} keys")
