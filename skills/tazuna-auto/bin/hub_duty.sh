#!/usr/bin/env bash
# hub 当番の決まった処理を 1 回まとめて回す（AI のトークンを使わない部分）。
#   1. 受け口の新しい記録を拾い、担当の code を付ける（auto.mjs duty）
#   1b. --verify-url（受け口の /api/verify）か APPROVAL_SIGN_KEY があれば、押した承認ボタンのカードを decided にする（auto.mjs decide）
#   2. patrol.json・カードが変わったら「<作業ブランチ>-<時刻>」のブランチへコミットして push（強制 push はしない）（PR とマージは呼んだ側＝AI か CI が行う）
#   3. main が前回の配信より新しければ、--deploy に渡したコマンドを順に回す（配信・秘書への連絡など。無ければ配らない）
# 出力の最後の行は JSON: { ran, added, handed, lapses, decided, merge_prs, pr_branch, deployed }。merge_prs はカードの merge_on が押された PR（マージの条件を確かめてから AI がマージする）。AI はこの 1 行だけを見て、PR が要るときだけ動く。
# 使い方: bash hub_duty.sh [--dir tazuna/hub] [--branch <作業ブランチ>] [--replies <受け口のブランチ>]
#                          [--deployed-ref <前回配った main を指す ref>] [--deploy "<コマンド>"]... [--verify-url <受け口>/api/verify]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$(git rev-parse --show-toplevel)"
DIR=tazuna/hub; BR=hub-duty; REPLIES=review-replies; DREF=""; DEPLOYS=(); VURL=""
while [ $# -gt 0 ]; do case "$1" in
  --dir) DIR="$2"; shift 2;; --branch) BR="$2"; shift 2;; --replies) REPLIES="$2"; shift 2;;
  --deployed-ref) DREF="$2"; shift 2;; --deploy) DEPLOYS+=("$2"); shift 2;; --verify-url) VURL="$2"; shift 2;;
  *) echo "知らない引数: $1" >&2; exit 2;; esac; done
# ブランチは refspec で取る（1 本のブランチだけの clone でも origin/<名> を作る）。浅い clone は履歴を足す（マージ済みの PR を git log から拾うため）
fetch_ref() { git fetch -q origin "+refs/heads/$1:refs/remotes/origin/$1"; }
if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then git fetch -q --unshallow origin 2>/dev/null || true; fi
fetch_ref main
fetch_ref "$REPLIES" 2>/dev/null || true
[ -n "$DREF" ] && { fetch_ref "${DREF%%^*}" 2>/dev/null || true; DREF="origin/$DREF"; }
git checkout -q -B "$BR" origin/main
R=$(node "$HERE/auto.mjs" duty --dir "$DIR" --ref "origin/$REPLIES")
D='{"decided":[]}'
if [ -n "$VURL" ] || [ -n "${APPROVAL_SIGN_KEY:-}" ]; then
  D=$(node "$HERE/auto.mjs" decide --dir "$DIR" --ref "origin/$REPLIES" ${VURL:+--verify-url "$VURL"} || echo '{"decided":[]}')
fi
PR=""
if ! git diff --quiet -- "$DIR/patrol.json" "$DIR/approvals"; then
  git add "$DIR/patrol.json" "$DIR/approvals"
  git -c user.name="${GIT_AUTHOR_NAME:-hub-duty}" -c user.email="${GIT_AUTHOR_EMAIL:-$(git config user.email || echo hub-duty)}" commit -qm "見回り: patrol.json・押したカード（hub 当番）"
  # 強制 push はしない（安全チェックに止められて毎時の実行が止まった・2026-11-24）。回ごとに新しいブランチの名前で普通に push する
  NB="$BR-$(date -u +%Y%m%d-%H%M%S)"; git branch -q -M "$NB"
  git push -q origin "$NB"; PR="$NB"
fi
# 受け口から取り込んだ IDEA（duty の ideas_added）は、ideas/ だけの別の PR にする（権限移譲 merge-ideas。patrol の PR と混ぜない）
IB=""
if [ -n "$(git status --porcelain -- "$DIR/ideas")" ]; then
  IB="$BR-ideas-$(date -u +%Y%m%d-%H%M%S)"; git checkout -q -B "$IB" origin/main
  git add "$DIR/ideas"
  git -c user.name="${GIT_AUTHOR_NAME:-hub-duty}" -c user.email="${GIT_AUTHOR_EMAIL:-$(git config user.email || echo hub-duty)}" commit -qm "IDEA: 受け口から取り込む（hub 当番）"
  git push -q origin "$IB"
fi
DEP=false; ERR=""
if [ ${#DEPLOYS[@]} -gt 0 ]; then
  last=$( [ -n "$DREF" ] && git rev-parse -q --verify "$DREF" 2>/dev/null || echo none)
  if [ "$(git rev-parse origin/main)" != "$last" ]; then
    git checkout -q --detach origin/main
    # 失敗したらそこで止める（後の秘書への連絡は「配った印」になるので、配れていないのに回さない）。失敗は JSON の deploy_error に出す
    DEP=true
    for c in "${DEPLOYS[@]}"; do
      if ! out=$(bash -c "$c" 2>&1); then DEP=false; ERR="$(printf '%s' "$out" | grep -v '^\s*$' | tail -n 2 | tr '\n' ' ' | cut -c1-300)"; break; fi
    done
  fi
fi
node -e 'const r=JSON.parse(process.argv[1]);const d=JSON.parse(process.argv[5]).decided||[];console.log(JSON.stringify({...r,decided:d.filter(x=>x.ok).map(x=>x.id),merge_prs:d.filter(x=>x.ok&&x.merge).map(x=>({id:x.id,pr:x.pr,sha:x.sha||null})),pr_branch:process.argv[2]||null,deployed:process.argv[3]==="true",deploy_error:process.argv[4]||null,ideas_branch:process.argv[6]||null}))' "$R" "$PR" "$DEP" "$ERR" "$D" "$IB"
