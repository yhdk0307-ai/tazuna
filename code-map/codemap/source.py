"""掘り下げの終点: ソースの行を図データに埋める（props.preview）。

図エンジンの「開く」は props.href → project.sourceRoot＋props.path → props.preview の順に探すので、
ソースを配っていない閲覧先でも preview があれば読める。**コードの本文がそのまま図に入る**ため、
規則の visibility が "private" のときだけ許す（公開の図には入れない）。"""

from pathlib import Path

FN_MAX = 200        # 関数 1 つに埋める行数の上限
AROUND = (2, 8)     # 流れの箱・インターフェースの項目: 該当行の前後


def _numbered(lines: list[str], start: int, path: str) -> str:
    return f"{path}:{start}\n" + "\n".join(f"{start + i:>5}  {t}" for i, t in enumerate(lines))


def embed(project: dict, files, root: Path, adapters) -> int:
    """graph のノードに props.preview を入れ、入れた数を返す。"""
    def disk(rel: str) -> Path:                       # f.path はルート名から始まる（"pkg/a.py"）
        return root / (rel.split("/", 1)[1] if "/" in rel else rel)

    text = {f.path: disk(f.path).read_text(encoding="utf-8", errors="replace").splitlines() for f in files}
    starts: dict[str, list[int]] = {}
    for f in files:
        starts[f.path] = sorted(s.line for s in f.symbols)
    lang = {f.path: f.lang for f in files}
    n = 0
    for node in project["graph"]["nodes"]:
        p = node.get("props", {})
        path, line = p.get("path"), p.get("line")
        if path not in text or not isinstance(line, int):
            continue
        src = text[path]
        if node.get("type") in ("function", "block") and "#" in node["id"] and "interface" not in node.get("tags", []):
            # 関数・クラスの本文全体（アダプタが範囲を知っていればそれ、無ければ次の記号の手前まで）
            ad = adapters.get(lang[path])
            ext = ad.extent(disk(path), node["id"].split("#", 1)[1]) if ad and hasattr(ad, "extent") else None
            if ext:
                a, b = ext
            else:
                nxt = [s for s in starts[path] if s > line]
                a, b = line, (nxt[0] - 1 if nxt else len(src))
            b = min(b, a + FN_MAX - 1)
        else:
            a, b = max(1, line - AROUND[0]), min(len(src), line + AROUND[1])
        p["preview"] = _numbered(src[a - 1:b], a, path)
        node["props"] = p
        n += 1
    return n
