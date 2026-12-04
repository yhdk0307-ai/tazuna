// glob.mjs — gitignore 風の glob 一致（Node 標準のみ・依存ゼロ）
//
// ⚠ **1 実装であることが重要**。rules の `exclude` / `roles[].match` / `scopes[].include` は
// すべてこの関数で当たる。bootstrap.mjs が「この一群は既にどのスコープに入っているか」を
// 数えるときも同じ関数を使う — 別実装だと、対話で「カバー済み」と言った範囲と
// extract が実際に割り当てる範囲がずれる。
//
// 文法: '*'（'/' を除く任意）、'?'（'/' を除く 1 文字）、'**'（0 個以上のパスセグメント）、
//       先頭 '/'（**ルート直下に固定**）、末尾 '/'（ディレクトリのみ）、
//       先頭 '!'（否定。パターン列を順に走る呼び出し側が扱う）

export function segToRegex(seg) {
  let re = '';
  for (const ch of seg) {
    if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}

export function segmentsMatch(patSegs, pathSegs) {
  const memo = new Map();
  function rec(pi, si) {
    const key = pi + ',' + si;
    if (memo.has(key)) return memo.get(key);
    let result;
    if (pi === patSegs.length) {
      result = si === pathSegs.length;
    } else if (patSegs[pi] === '**') {
      result = rec(pi + 1, si) || (si < pathSegs.length && rec(pi, si + 1));
    } else if (si === pathSegs.length) {
      result = false;
    } else {
      result = new RegExp('^' + segToRegex(patSegs[pi]) + '$').test(pathSegs[si]) && rec(pi + 1, si + 1);
    }
    memo.set(key, result);
    return result;
  }
  return rec(0, 0);
}

export function globMatch(pattern, relPath, isDir) {
  let p = pattern;
  let dirOnly = false;
  if (p.endsWith('/')) { dirOnly = true; p = p.slice(0, -1); }
  if (dirOnly && !isDir) return false;
  // 先頭 '/' は**ルート直下に固定**する（.gitignore と同じ意味論）。
  // 2026-09-19 まで no-op として捨てていたため、'outputs' と書くと どの階層の outputs にも
  // 当たってしまい、第 1 階層だけを名指しできなかった（要約図の層分けでこれが要る）。
  const anchored = p.startsWith('/');
  if (anchored) p = p.slice(1);
  const hasSlash = p.includes('/');
  const pathSegs = relPath.split('/').filter(Boolean);
  const patSegs = (hasSlash || anchored) ? p.split('/') : ['**', p];
  return segmentsMatch(patSegs, pathSegs);
}

// .gitignore 形式のテキストを順序付きパターン列へ。'!' は否定（後勝ち）。
export function parseIgnoreFile(text) {
  const patterns = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('!')) patterns.push({ pattern: line.slice(1), negate: true });
    else patterns.push({ pattern: line, negate: false });
  }
  return patterns;
}

// パターン列を**順に**当てて最後の判定を採る（あとに書いた '!' が勝つ＝.gitignore と同じ）。
export function isExcluded(relPath, isDir, patterns) {
  let excluded = false;
  for (const { pattern, negate } of patterns) {
    if (globMatch(pattern, relPath, isDir)) excluded = !negate;
  }
  return excluded;
}

// 開発メモ 項目5-B（網羅性）: 除外の**理由**（どのパターンが当たったか）を返す版。isExcluded と
// 同じ「最後に当たったものが勝つ」規則（.gitignore と同じ意味論）だが、抽出器のカバレッジ集計
// （bin/extract.mjs の project.coverage）はパターン名ごとの件数が要るので、真偽値だけの
// isExcluded とは別関数にした（isExcluded の既存呼び出し元 = bootstrap.mjs の返り値の型を
// 変えないため）。除外されていなければ null。除外されていれば当たったパターン文字列を返す
// （最後に当たったのが `!` 否定なら「除外されていない」なので null）。
export function matchExcludePattern(relPath, isDir, patterns) {
  let excluded = false;
  let hitPattern = null;
  for (const { pattern, negate } of patterns) {
    if (!globMatch(pattern, relPath, isDir)) continue;
    excluded = !negate;
    hitPattern = negate ? null : pattern;
  }
  return excluded ? hitPattern : null;
}

// exclude を 1 つも書かなくても**必ず**飛ばすもの。抽出器も対話ブートストラップも共有する。
// ⚠ ここが片方にしか無いと、対話が「スコープにしますか」と聞いたフォルダを抽出器が 1 件も
//    出さない、という食い違いになる。実際 `.git` は extract.mjs の中にだけ直書きされていて、
//    bootstrap.mjs が ある実リポジトリに対して **`.git`（1016 ファイル）をスコープ候補に出した**。
export const ALWAYS_SKIP = new Set(['.git']);
export const isAlwaysSkipped = name => ALWAYS_SKIP.has(name);
