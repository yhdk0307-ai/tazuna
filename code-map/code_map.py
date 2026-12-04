#!/usr/bin/env python3
"""code_map.py — ソースコードの中身（モジュール・クラス・関数・import・呼び出し・継承）を、図エンジンで開ける graph JSON にする。

  python3 code_map.py init <ソースのフォルダ> --rules <規則.json>   # 規則の下書きを作る（あれば何もしない）
  python3 code_map.py build --rules <規則.json>                      # 抽出して graph JSON を書く（overlay があれば重ねる）
  python3 code_map.py classify --rules <規則.json>                   # コードの種類を根拠つきで判定し、提案ファイルに書く
  python3 code_map.py impact --rules <規則.json> --base main      # 変えた関数と呼び出し元（2 段）。図 impact を <out>.impact.json に
  python3 code_map.py facts --rules <規則.json> [--view <図>]        # 箱ごとの事実と型（AI が説明を書く材料・JSON）
  python3 code_map.py lint-desc --rules <規則.json>                  # 提案ファイルの説明（description / say）が型どおりか
  python3 code_map.py langs                                          # 使える言語と拡張子

規則（JSON。パスは規則ファイルからの相対）:
  visibility  "private" | "public"（必須。無ければ build しない）
  root        抽出するフォルダ
  out         書き出す graph JSON
  overlay     人が採った重ね書き（あるときだけ使う）
  exclude     除外する glob（root からの相対。"tests/**" など）
  entry       呼び出し図の起点（記号 id。例 "pkg/main.py#run"）
  title       図の題
  flowchart   フローチャートを作るとき: {"entries": [記号 id, …], "repeat": {"entry", "label", "question"}, "start", "end", "title"}
              drill: [記号 id] 収束判定が無くても掘り下げ図を作る関数（人が足す）
  embed_source  true なら関数・流れの箱・インターフェースの項目にソースの行を props.preview として埋める
              （図エンジンの「開く」で読める）。visibility が "private" の規則でしか使えない
              entries を順につなぎ、repeat.entry 以降を「繰り返し」の枠で囲む（呼ぶ側が回すループを表すとき）
              hide_if: [正規表現] 条件がこれに合う if は主図で else 側だけを流す（検証用の分岐など。掘り下げ図には残る）
  source_root   図を開く場所から見たソースのフォルダ（project.sourceRoot）。「開く」でファイル全体が出る。private のときだけ
  source_url    元の場所の行の URL の型（project.sourceUrl。${path} と ${line}）。private のときだけ
  layers        全体地図の層（上 → 下）: [{"id", "label", "match": [glob]}]。無ければ 入口 / 中核 / 物性・道具。
              match に合わないファイルはファイル名と呼び出しの向きで下書きし、overlay の props.layer が勝つ
  strict        true なら行き止まり（図へのリンクもソースの行も無い箱）があると失敗で終わる（既定は警告だけ）

言語は拡張子で決まる（codemap/adapters/）。どの言語も標準ライブラリだけで動く（追加の導入なし）。ネットワークには触れない。
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from codemap.adapters import ALL  # noqa: E402
from codemap.classify import classify, describe, merge_proposals, proposal  # noqa: E402
from codemap.emit import build_project  # noqa: E402
from codemap.flow import build_flowcharts, tag_styles  # noqa: E402
from codemap.views import apply_importance, arrange, japanese_only  # noqa: E402
from codemap.interface import describe as describe_items  # noqa: E402
from codemap.reach import dead_ends, link_model, link_stages  # noqa: E402
from codemap.groups import group_functions, modules_view  # noqa: E402
from codemap.layers import drafted, overview_view  # noqa: E402
from codemap import impact  # noqa: E402
from codemap.tour import build_tour  # noqa: E402
from codemap import source  # noqa: E402
from codemap.interface import attach_to_drill, collect as collect_interface, view as interface_view  # noqa: E402
from codemap import embedded  # noqa: E402
from codemap import boxdesc  # noqa: E402
from codemap.link import link  # noqa: E402
from codemap.overlay import apply_overlay  # noqa: E402

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache"}
DEFAULT_EXCLUDE = ["tests/**", "test/**", "**/test_*", "**/*_test.*"]


def _match(rel: str, pat: str) -> bool:
    if fnmatch.fnmatch(rel, pat):
        return True
    return pat.startswith("**/") and fnmatch.fnmatch(rel, pat[3:])


def _ext_map():
    return {e: a for a in ALL for e in a.exts}


def scan(root: Path, exclude: list[str], log=print):
    """(FileIR の一覧, 走査数, 除外数, 飛ばした言語の件数, 使ったアダプタ)。"""
    ext_map = _ext_map()
    files, scanned, excluded, skipped, used, warned = [], 0, 0, {}, {}, set()
    root_name = root.name
    for p in sorted(root.rglob("*")):
        if not p.is_file() or any(part in SKIP_DIRS for part in p.relative_to(root).parts):
            continue
        ad = ext_map.get(p.suffix.lower())
        if ad is None:
            continue
        rel_in = p.relative_to(root).as_posix()
        scanned += 1
        if any(_match(rel_in, pat) for pat in exclude):
            excluded += 1
            continue
        ok, why = ad.available()
        if not ok:
            skipped[ad.lang] = skipped.get(ad.lang, 0) + 1
            if ad.lang not in warned:
                log(f"! {ad.lang} を飛ばした: {why}")
                warned.add(ad.lang)
            continue
        rel = f"{root_name}/{rel_in}"
        try:
            files.append(ad.scan(p, rel, rel))
            used[ad.lang] = ad
        except SyntaxError as e:
            log(f"! 読めない（構文エラー）: {rel}:{e.lineno}")
    return files, scanned, excluded, skipped, used


def load_rules(path: Path) -> dict:
    rules = json.loads(path.read_text(encoding="utf-8"))
    base = path.parent
    for k in ("root", "out", "overlay"):
        if rules.get(k):
            rules[k] = (base / rules[k]).resolve()
    return rules


# 図の並び: 概要 → 構成 → フロー（codemap/views.py の木と同じ順）。掘り下げ図は最後
VIEW_ORDER = ["interface", "overview", "blocks", "ros_graph", "modules", "nested", "flow", "flowchart", "flow_detail", "calls", "tree"]
CAPTIONS = {
    "interface": "モデルに何を入れて何が出るか。破線の箱はコードに書かれていない前提。「構成」「計算フロー」「コードの流れ」の箱から下の図へ",
    "flow": "処理ステップ（左から順に）",
    "flowchart": "コードが実際に動く順（関数を呼ぶ順）。アクセント色の枠が要所（凡例）、「↓」の箱は掘り下げられる",
    "flow_detail": "各段でどの関数が働くか",
}


def order_views(project: dict) -> None:
    rank = {v: i for i, v in enumerate(VIEW_ORDER)}
    ds = [d for _, d in sorted(enumerate(project["diagrams"]),
                               key=lambda x: (rank.get(x[1]["meta"]["id"], len(VIEW_ORDER)), x[0]))]
    project["diagrams"] = ds
    for d in ds:
        m = d["meta"]
        if not m.get("caption"):
            if m["id"] in CAPTIONS:
                m["caption"] = CAPTIONS[m["id"]]
            elif m["id"].startswith("flow~"):
                m["caption"] = f"{m['title'].lstrip('↓ ')} の中の流れ。箱を開くとソースの行が分かる"
        if m.get("note"):                                          # 図全体への注記は説明に続けて書く（箱にしない）
            m["caption"] = (m.get("caption", "") + " " + m.pop("note")).strip()
    ids = [d["meta"]["id"] for d in ds]
    if project["project"].get("entry") in (None, "modules") and "interface" in ids:
        project["project"]["entry"] = "interface"


def cmd_build(args) -> int:
    rules_path = Path(args.rules)
    rules = load_rules(rules_path)
    if rules.get("visibility") not in ("private", "public"):
        print(f"✗ {rules_path} に visibility（\"private\" か \"public\"）がありません。非公開のコードの図が公開されないよう、書くまで build しません。", file=sys.stderr)
        return 2
    root = rules["root"]
    files, scanned, excluded, skipped, used = scan(root, rules.get("exclude", DEFAULT_EXCLUDE),
                                                   log=lambda m: print(m, file=sys.stderr))
    index, links = link(files, {a.lang: a for a in ALL})
    project = build_project(files, index, links, root_name=root.name, title=rules.get("title", f"{root.name} のコード"),
                            visibility=rules["visibility"], entry=rules.get("entry"),
                            scanned=scanned, excluded=excluded, skipped=skipped)
    if rules.get("flowchart"):
        gn, ge, views = build_flowcharts(rules["flowchart"], index, links, files, {a.lang: a for a in ALL}, root)
        project["graph"]["nodes"] += gn
        project["graph"]["edges"] += ge
        project["diagrams"] += views
        project["project"]["tagStyles"] = tag_styles()
    icfg = rules.get("interface") or ({"entries": rules["flowchart"]["entries"],
                                        "case_entry": (rules["flowchart"].get("repeat") or {}).get("entry")}
                                       if rules.get("flowchart") else None)
    items = collect_interface(icfg or {}, files, index, links, {a.lang: a for a in ALL}, root)
    project["graph"]["nodes"] += items
    ov = rules.get("overlay")
    if ov and Path(ov).exists():
        project = apply_overlay(project, json.loads(Path(ov).read_text(encoding="utf-8")))
    attach_to_drill(project)
    # インターフェース図は overlay を重ねたあとに作る（人が採った区分・意味・単位・暗黙の前提が出る）
    kind = next((n.get("props", {}).get("codeKind") for n in project["graph"]["nodes"] if n["id"] == root.name), None) \
        or rules.get("kind") or (classify(files)[0]["kind"] if files else None)
    table = json.loads((Path(__file__).resolve().parent / "codemap" / "kinds.json").read_text(encoding="utf-8"))["kinds"]
    cats = table.get(kind, {}).get("interface") or table["numerical_solver"]["interface"]
    if kind == "embedded_robotics" or any(f.ros for f in files):
        en, ev = embedded.diagrams(files, links, root.name, root)
        project["graph"]["nodes"] += en
        project["diagrams"] += ev
    describe_items(project, cats)                    # モデル概要の箱に、持っている事実から説明を組み立てる
    iv = interface_view(project, cats, "インターフェース", (icfg or {}).get("model_label") or f"{root.name}\nモデル / Model",
                        link_to="flowchart" if rules.get("flowchart") else None)
    if iv:
        project["diagrams"] = [d for d in project["diagrams"] if d["meta"]["id"] != "interface"] + [iv]
    link_stages(project)                             # 分解の決まり: 抽象の箱から 1 段下の図へ
    link_model(project)
    if rules.get("embed_source"):                    # 掘り下げの終点でソースを読めるように（非公開の図だけ）
        if rules["visibility"] != "private":
            print("✗ embed_source は visibility が \"private\" の図でしか使えません（コードの本文が図に入るため）。", file=sys.stderr)
            return 2
        source.embed(project, files, root, {a.lang: a for a in ALL})
    ov_map = overview_view(project, rules.get("layers"))   # 全体地図: ファイルを層の帯に（規則の下書き → AI 提案 → 人が ✓）
    mv = modules_view(project, rules.get("layers"))  # 人が採ったモジュールの意味グループがあれば差し替える（層は箱の 2 行目）
    if mv:
        project["diagrams"] = [mv if d["meta"]["id"] == "modules" else d for d in project["diagrams"]]
    group_functions(project)                         # 関数構成も同じグループの枠に分ける
    if ov_map and not mv:                            # グループのある構成図は全体地図を兼ねる（2026-11-09 ユーザー判断）
        project["diagrams"].append(ov_map)
    arrange(project)                                 # 図の分類: 概要 → 構成 / フロー → ソースの行
    order_views(project)
    apply_importance(project)                        # 重要度（§102）: 主役・重要の箱を大きく
    build_tour(project)                              # 読む順番: 図の木の順に図と箱を案内（project.tours）
    for key, pkey in (("source_root", "sourceRoot"), ("source_url", "sourceUrl")):   # ファイル全体・元の場所の行
        if rules.get(key):
            if rules["visibility"] != "private":
                print(f"✗ {key} は visibility が \"private\" の図でしか使えません（非公開の場所が図に入るため）。", file=sys.stderr)
                return 2
            project["project"][pkey] = rules[key]
    dead = dead_ends(project)
    ja_only = japanese_only(project)
    out = Path(rules.get("out") or rules_path.with_name("graph.json"))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"✓ 読んだ: {root.name}（{scanned} ファイル・除外 {excluded}）", file=sys.stderr)
    print(f"  {project['project']['description']}", file=sys.stderr)
    print(f"✓ 書いた: {out}", file=sys.stderr)
    if dead:
        print(f"! 行き止まり {len(dead)} 件（どの箱も 図へのリンク か ソースの行 へ）", file=sys.stderr)
        for vid, name in dead[:20]:
            print(f"    {vid:<14} {name}", file=sys.stderr)
        if rules.get("strict"):
            return 3
    else:
        print("✓ 行き止まり 0 件（どの箱からでもソースの行へ）", file=sys.stderr)
    if drafted(project):
        print(f"・層の下書き {drafted(project)} 件（規則から。AI が P-layer の提案を出し、人が ✓ すると overlay の層が勝つ）", file=sys.stderr)
    if ja_only:                                      # 名前は日英併記（英語名は props.nameEn を提案ファイルで）
        print(f"! 日本語だけの名前 {len(ja_only)} 件（英語名 props.nameEn を提案ファイルで足す）", file=sys.stderr)
        for vid, key, text in ja_only[:20]:
            print(f"    {vid:<14} {key}  {text}", file=sys.stderr)
    return 0


def cmd_impact(args) -> int:
    """build してから、base との差分で変えた関数とその呼び出し元を図 impact にする（LLM を使わない）。"""
    code = cmd_build(args)
    if code not in (0, 3):
        return code
    rules_path = Path(args.rules)
    rules = load_rules(rules_path)
    out = Path(rules.get("out") or rules_path.with_name("graph.json"))
    project = json.loads(out.read_text(encoding="utf-8"))
    try:
        diff, root_rel = impact.git_diff(rules["root"], args.base)
    except subprocess.CalledProcessError as e:
        print(f"✗ git diff {args.base} が使えません: {(e.stderr or '').strip()}", file=sys.stderr)
        return 2
    changed = impact.changed_symbols(project, impact.changed_lines(diff, root_rel, rules["root"].name))
    depth = None if args.depth == "all" else int(args.depth)
    affected = impact.callers(project, changed, depth)
    print("\n".join(impact.report(project, changed, affected)))
    if not changed:
        print(f"・{args.base} から変えた関数はありません（図は書かない）", file=sys.stderr)
        return 0
    impact.apply(project, changed, affected, args.base, depth)
    dest = Path(args.out) if args.out else out.with_name(out.stem + ".impact.json")
    dest.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"✓ 図 impact を書きました: {dest}（全体地図・関数構成でも同じ強調）", file=sys.stderr)
    return 0


def cmd_classify(args) -> int:
    rules_path = Path(args.rules)
    rules = load_rules(rules_path)
    root = rules["root"]
    files, *_ = scan(root, rules.get("exclude", DEFAULT_EXCLUDE), log=lambda m: print(m, file=sys.stderr))
    results = classify(files)
    print("種類の候補（根拠つき・得点の高い順）")
    for i, r in enumerate(results, 1):
        print(f"{i} {r['label']}  {r['score']}")
        if i <= 2:
            print(f"   {describe(r)}")
    ov = Path(rules.get("overlay") or rules_path.with_name("overlay.json"))
    prop_path = ov.with_name(ov.stem + ".proposals.json")
    merge_proposals(prop_path, proposal(results, root.name))
    print(f"✓ 提案を書いた: {prop_path}（P-kind-1。採否は人が図ツールで ✓/✗）", file=sys.stderr)
    if results[0]["kind"] == "embedded_robotics":
        axes = embedded.classify_axes(files, root)
        for axis, hits in axes.items():
            print(f"  {axis}: " + " / ".join(f"{lbl}（{len(ev)}）" for _, lbl, ev in hits[:5]))
        merge_proposals(prop_path, embedded.proposal(axes, root.name))
        print("✓ 組み込み・ロボットの分類も提案に書いた（P-emb-1）", file=sys.stderr)
    return 0


def cmd_init(args) -> int:
    rules_path = Path(args.rules)
    if rules_path.exists():
        print(f"・{rules_path} はもうあります（上書きしない）", file=sys.stderr)
        return 0
    root = Path(args.root).resolve()
    base = rules_path.parent.resolve()
    rules = {"visibility": "private", "root": _relpath(root, base), "out": "graph.json", "overlay": "overlay.json",
             "exclude": DEFAULT_EXCLUDE, "title": f"{root.name} のコード"}
    rules_path.parent.mkdir(parents=True, exist_ok=True)
    rules_path.write_text(json.dumps(rules, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"✓ 下書きを書いた: {rules_path}（visibility は private。公開リポジトリなら人が public に書き換える）", file=sys.stderr)
    return 0


def _relpath(target: Path, base: Path) -> str:
    import os
    return Path(os.path.relpath(target, base)).as_posix()


def _built(args):
    rules_path = Path(args.rules)
    rules = load_rules(rules_path)
    out = Path(rules.get("out") or rules_path.with_name("graph.json"))
    ov = Path(rules.get("overlay") or rules_path.with_name("overlay.json"))
    return json.loads(out.read_text(encoding="utf-8")), ov.with_name(ov.stem + ".proposals.json")


def cmd_facts(args) -> int:
    """build 済みの graph から、図に出る箱ごとの事実と型を JSON で出す（AI はこれだけを材料に説明を書く）。"""
    project, _ = _built(args)
    rows = boxdesc.facts(project, args.view)
    print(json.dumps({"templates": boxdesc.TEMPLATES, "banned": boxdesc.BANNED, "maxChars": boxdesc.MAX_CHARS,
                      "boxes": rows}, ensure_ascii=False, indent=1))
    return 0


def cmd_lint_desc(args) -> int:
    """提案ファイルの説明が型どおりか調べる。合わない所があれば 1 で終わる（人に見せる前に直す）。"""
    project, prop_path = _built(args)
    if args.proposals:
        prop_path = Path(args.proposals)
    if not prop_path.exists():
        print(f"・提案ファイルがありません: {prop_path}", file=sys.stderr)
        return 0
    bad = boxdesc.lint_proposals(project, json.loads(prop_path.read_text(encoding="utf-8")))
    for ref, target, probs in bad:
        print(f"✗ {ref}  {target}\n    " + "\n    ".join(probs))
    print(("✓ 説明はすべて型どおり" if not bad else f"✗ 型に合わない説明 {len(bad)} 件（直してから人に見せる）"), file=sys.stderr)
    return 1 if bad else 0


def cmd_langs(_args) -> int:
    for a in ALL:
        ok, why = a.available()
        print(f"{'✓' if ok else '✗'} {a.lang:<11} {' '.join(a.exts)}" + ("" if ok else f"\n    {why}"))
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--rules", required=True)
    i = sub.add_parser("init")
    i.add_argument("root")
    i.add_argument("--rules", required=True)
    sub.add_parser("langs")
    c = sub.add_parser("classify")
    c.add_argument("--rules", required=True)
    m = sub.add_parser("impact")
    m.add_argument("--rules", required=True)
    m.add_argument("--base", default="main", help="比べる相手（ブランチ・コミット）")
    m.add_argument("--depth", default="2", help="呼び出し元を何段までたどるか（数か all）")
    m.add_argument("--out", help="書き出す先（既定は <out>.impact.json）")
    fa = sub.add_parser("facts")
    fa.add_argument("--rules", required=True)
    fa.add_argument("--view", help="この図の箱だけ")
    ld = sub.add_parser("lint-desc")
    ld.add_argument("--rules", required=True)
    ld.add_argument("--proposals", help="調べる提案ファイル（既定は overlay の隣）")
    args = ap.parse_args(argv)
    return {"build": cmd_build, "init": cmd_init, "langs": cmd_langs, "classify": cmd_classify,
            "impact": cmd_impact, "facts": cmd_facts, "lint-desc": cmd_lint_desc}[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
