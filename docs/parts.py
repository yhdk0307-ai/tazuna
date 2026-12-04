"""部品帳（parts/catalog.json）— スライドの図の部品（型）の一覧。

figure の props.part に部品の id を書くと、その部品として扱う（props.data にその部品の中身）。
status が registered の部品はまだ描けないので、図の枠に「部品: <名前>」を出す（HTML と PPTX で同じ）。
描けるようになった部品は status を drawn にし、描く処理を足す。
"""
import json
from functools import lru_cache
from pathlib import Path

CATALOG = Path(__file__).resolve().parent / "parts" / "catalog.json"


@lru_cache(maxsize=1)
def catalog():
    data = json.loads(CATALOG.read_text(encoding="utf-8"))
    return {p["id"]: p for p in data["parts"]}, data["chapters"]


def get(part_id):
    return catalog()[0].get(part_id) if isinstance(part_id, str) else None


def place_label(props, fallback):
    """画像の無い図の枠に出す文字。部品なら「部品: 名前」、そうでなければ図の種類ごとの文字（fallback）。"""
    p = get(props.get("part"))
    if not p:
        return fallback
    return f"部品: {p['name']}" + ("（中身 data を入れると描けます）" if p.get("status") == "drawn" else "")
