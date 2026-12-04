#!/usr/bin/env bash
# ダッシュボードを Cloudflare Pages へ配る（tazuna-auto のひな形・任意）。hub_duty.sh の --deploy に渡す。
#   bash deploy_pages.sh --dir <hub> [--site <組み立てる場所>] [--functions <受け口の functions/>]
# 要るもの（人がクラウド環境・PC の設定に入れる。AI は値を見ない）:
#   CF_PAGES_PROJECT（Pages のプロジェクト名）・CLOUDFLARE_ACCOUNT_ID・CLOUDFLARE_API_TOKEN（Pages の編集だけ）
# 作業ツリーが origin/main と同じときだけ配る（配ったものと main がずれないように）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$(git rev-parse --show-toplevel)"
DIR=tazuna/hub; SITE=""; FN=""
while [ $# -gt 0 ]; do case "$1" in
  --dir) DIR="$2"; shift 2;; --site) SITE="$2"; shift 2;; --functions) FN="$2"; shift 2;;
  *) echo "知らない引数: $1" >&2; exit 2;; esac; done
: "${CF_PAGES_PROJECT:?CF_PAGES_PROJECT が無い}"
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && git diff --quiet || { echo "作業ツリーが origin/main と違うので配らない" >&2; exit 1; }
SITE="${SITE:-$(mktemp -d)}"; mkdir -p "$SITE/room"
node "$HERE/../bin/auto.mjs" room --dir "$DIR" --out "$SITE/room/index.html"
[ -n "$FN" ] && cp -r "$FN" "$SITE/functions"
cd "$SITE" && npx --yes wrangler@3 pages deploy . --project-name "$CF_PAGES_PROJECT" --branch main --commit-dirty=true
