"""コードの種類を判定する: kinds.json の根拠を数えて得点を出し、根拠つきの提案（proposals）を作る。決めるのは人。"""
from __future__ import annotations

import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

KINDS = Path(__file__).with_name("kinds.json")


def _hits(words: list[str], bag: Counter, exact: bool) -> list[tuple[str, int]]:
    out = []
    for w in words:
        n = bag.get(w, 0) if exact else sum(c for k, c in bag.items() if w.lower() in k.lower())
        if n:
            out.append((w, n))
    return out


def classify(files) -> list[dict]:
    table = json.loads(KINDS.read_text(encoding="utf-8"))
    W = table["weights"]
    imports = Counter(s.split(".")[0].split("/")[-1] for f in files for s in f.import_specs)
    imports.update(s for f in files for s in f.import_specs)
    calls = Counter(c.name for f in files for c in f.calls)
    names = Counter(s.name for f in files for s in f.symbols)
    roles = Counter(m.role for f in files for m in f.markers)
    langs = Counter(f.lang for f in files)
    total = max(1, sum(langs.values()))
    out = []
    for key, k in table["kinds"].items():
        ev = {"imports": _hits(k.get("imports", []), imports, True),
              "calls": _hits(k.get("calls", []), calls, True),
              "names": _hits(k.get("names", []), names, False),
              "structure": [(r, roles[r]) for r in k.get("structure", []) if roles[r]]}
        score = 0.0
        for g, wgt in W.items():
            pool = k.get(g, [])
            if pool:
                score += wgt * len(ev[g]) / len(pool)
        if k.get("langs"):
            share = sum(langs[l] for l in k["langs"]) / total
            score = max(score, share)
        out.append({"kind": key, "label": k["label"], "score": round(score, 2), "evidence": ev})
    return sorted(out, key=lambda x: -x["score"])


def describe(result: dict, n=4) -> str:
    parts = []
    for g, label in (("imports", "import"), ("calls", "呼び出し"), ("names", "名前"), ("structure", "要所")):
        hits = sorted(result["evidence"][g], key=lambda x: -x[1])[:n]
        if hits:
            parts.append(f"{label}: " + " / ".join(f"{w} ×{c}" for w, c in hits))
    return "、".join(parts) or "根拠なし"


def proposal(results: list[dict], root_id: str) -> dict:
    top = results[0]
    return {
        "id": "P-kind-1", "author": "ai", "createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "title": f"種類: {top['label']}（得点 {top['score']}）",
        "intent": "このコードが何のためのものかを決め、読む観点と出す図を切り替える。",
        "rationale": describe(top) + "。次点: " + "、".join(f"{r['label']} {r['score']}" for r in results[1:3]),
        "ops": [{"op": "set-props", "kind": "node", "target": root_id,
                 "props": {"codeKind": top["kind"], "codeKindLabel": top["label"], "codeKindScore": top["score"]}}],
        "questions": [{"id": "Q1", "target": root_id, "text": f"「{top['label']}」でよいか？ 違うなら正しい種類を書く。"}],
    }


def merge_proposals(path: Path, new: dict) -> None:
    """同じ id の提案だけ差し替え、他の提案は残す。判定済み（*.proposals.done.json にある id）は足さない。"""
    done = path.with_name(path.name.replace(".proposals.json", ".proposals.done.json"))
    if done.exists() and any(p.get("id") == new["id"] for p in json.loads(done.read_text(encoding="utf-8"))["proposals"]):
        return
    doc = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"proposals": []}
    doc["proposals"] = [p for p in doc["proposals"] if p.get("id") != new["id"]] + [new]
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
