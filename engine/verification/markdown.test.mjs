#!/usr/bin/env node
// markdown.test.mjs — src/markdown.js（§35 Markdown プレビュー）の恒久検証スイート
//
// 使い方:  cd tools/tazuna/engine && node verification/markdown.test.mjs
// 設計: layout_algos.test.mjs と同じトーン（PASS/FAIL の行 + 集計 + exit code）。ブラウザ不要・
// Node標準のみ・依存ゼロ。renderMarkdown は文字列→文字列の純粋関数なので、ここでは
// 「記法ごとの変換が正しいか」「安全性（§35.4）が保たれるか」だけを見る。
// 「実際にブラウザで開いて見える」ことは verify.mjs 側（g14a 系）で確認する。

import { renderMarkdown } from '../src/markdown.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const R = (src, opts) => renderMarkdown(src, opts);

// ─── 見出し・段落・改行 ────────────────────────────────────────────────
{
  ok('heading: # ~ ###### の6段階',
    R('# a\n## b\n### c\n#### d\n##### e\n###### f') ===
    '<h1>a</h1><h2>b</h2><h3>c</h3><h4>d</h4><h5>e</h5><h6>f</h6>');
  ok('heading: # の直後に空白が無ければ見出しにしない（地の文のまま）',
    R('#nospace') === '<p>#nospace</p>', R('#nospace'));
  ok('paragraph: 連続行は空白1つで連結される',
    R('line one\nline two') === '<p>line one line two</p>');
  ok('paragraph: 空行で段落が分かれる',
    R('a\n\nb') === '<p>a</p><p>b</p>');
  ok('hard break: 行末スペース2つ以上で <br>',
    R('a  \nb') === '<p>a<br>b</p>', R('a  \nb'));
  ok('hard break: 行末バックスラッシュでも <br>',
    R('a\\\nb') === '<p>a<br>b</p>', R('a\\\nb'));
  ok('hr: --- / *** / ___',
    R('---') === '<hr>' && R('***') === '<hr>' && R('___') === '<hr>');
}

// ─── 強調・打ち消し線・コード ──────────────────────────────────────────
{
  ok('bold **', R('**bold**') === '<p><strong>bold</strong></p>');
  ok('italic *', R('*it*') === '<p><em>it</em></p>');
  ok('bold __', R('__bold__') === '<p><strong>bold</strong></p>');
  ok('italic _', R('a _word_ here') === '<p>a <em>word</em> here</p>');
  ok('strike ~~', R('~~gone~~') === '<p><del>gone</del></p>');
  ok('inline code', R('`code`') === '<p><code>code</code></p>');
  ok('inline code はマークダウン記法を解釈しない（中の * はそのまま）',
    R('`*a*`') === '<p><code>*a*</code></p>');
  // ⚠ 独立検証（コーディネーター実測 2026-09-21）で発見された回帰: _ が語中でも開閉すると
  // snake_case/dunder な識別子（このリポジトリの地の文に大量にある）が壊れる。
  // 直す前は "MAP<em>PRIVATE と MAP</em>DEV" のように化けていた（実際に落ちることを確認済み）。
  ok('CommonMark: _ は語中では強調を開始しない（MAP_A のような識別子を壊さない）',
    R('MAP_A と MAP_B') === '<p>MAP_A と MAP_B</p>', R('MAP_A と MAP_B'));
  ok('CommonMark: _ は語中では強調を終了しない（snake_case_name のような識別子を壊さない）',
    R('snake_case_name_here') === '<p>snake_case_name_here</p>', R('snake_case_name_here'));
  ok('CommonMark: __ も語中では開始しない（__XSS_SCRIPT_RAN のような dunder を壊さない）',
    R('__XSS_SCRIPT_RAN') === '<p>__XSS_SCRIPT_RAN</p>', R('__XSS_SCRIPT_RAN'));
  ok('* は語中でも従来どおり強調になる（CommonMark も * の語中開閉は許すので制約しない）',
    R('a*b*c') === '<p>a<em>b</em>c</p>', R('a*b*c'));
  ok('通常の __bold__ / _italic_（単語境界）は従来どおり効く',
    R('very __important__ note') === '<p>very <strong>important</strong> note</p>'
    && R('a _word_ here') === '<p>a <em>word</em> here</p>');
}

// ─── フェンス付きコードブロック ────────────────────────────────────────
{
  ok('fenced code: 言語指定つき（表示には使わないが壊れない）',
    R('```js\nconst x = 1;\n```') === '<pre><code class="language-js">const x = 1;</code></pre>',
    R('```js\nconst x = 1;\n```'));
  ok('fenced code: 言語指定なし',
    R('```\nplain\n```') === '<pre><code>plain</code></pre>');
  ok('fenced code: 中の # や - はブロック記法として解釈されない',
    R('```\n# not a heading\n- not a list\n```').includes('# not a heading')
    && R('```\n# not a heading\n- not a list\n```').includes('- not a list'));
  ok('fenced code: 未閉鎖（EOF まで）でも例外を投げず、残り全部をコードとして閉じ切る',
    (() => {
      const out = R('before\n```js\nconst x = 1;\nconst y = 2\n// no closing fence');
      return out.startsWith('<p>before</p><pre><code class="language-js">')
        && out.includes('const y = 2') && out.includes('// no closing fence')
        && out.endsWith('</code></pre>');
    })());
  ok('fenced code: 中の生 HTML は文字として出る（実行可能にはならない）',
    R('```html\n<script>alert(1)</script>\n```') ===
    '<pre><code class="language-html">&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>',
    R('```html\n<script>alert(1)</script>\n```'));
}

// ─── リスト（順序つき・なし・ネスト・タスク・tight/loose）──────────────
{
  ok('unordered list', R('- a\n- b\n- c') === '<ul><li>a</li><li>b</li><li>c</li></ul>');
  ok('ordered list', R('1. a\n2. b\n3. c') === '<ol><li>a</li><li>b</li><li>c</li></ol>');
  ok('ordered list: start 番号を保持', R('3. a\n4. b') === '<ol start="3"><li>a</li><li>b</li></ol>');
  ok('nested list',
    R('- a\n  - a1\n  - a2\n- b') === '<ul><li>a<ul><li>a1</li><li>a2</li></ul></li><li>b</li></ul>',
    R('- a\n  - a1\n  - a2\n- b'));
  ok('task list: 未チェック/チェック済み',
    R('- [ ] todo\n- [x] done') ===
    '<ul><li class="de-md-task"><input type="checkbox" disabled>todo</li>'
    + '<li class="de-md-task"><input type="checkbox" disabled checked>done</li></ul>',
    R('- [ ] todo\n- [x] done'));
  ok('task list: 大文字 X もチェック済み扱い', R('- [X] done').includes('checked'));

  // ⚠ 独立検証で発見された tight/loose の回帰。直す前は全リストが <li><p> で間延びしていた
  // （実測: CLAUDE.md 36/36・GRAPH_CONTRACT.md 226/226・README.md 33/33 が <li><p>）。GitHub は
  // 項目間に空行の無い tight list を <p> なしで詰めて描く。
  ok('tight list（項目間に空行なし）は <li> の中を <p> で包まない — GitHub 準拠',
    R('- a\n- b\n- c') === '<ul><li>a</li><li>b</li><li>c</li></ul>');
  ok('loose list（項目間に空行あり）は <li> の中を <p> で包む',
    R('- a\n\n- b\n\n- c') === '<ul><li><p>a</p></li><li><p>b</p></li><li><p>c</p></li></ul>',
    R('- a\n\n- b\n\n- c'));
  // 直す前のバグ: 項目間の空行を検出すると break で outer loop を空行のまま抜けてしまい、
  // 2項目目以降（b, c）が丸ごと消えていた。「全項目が残っている」ことも固定する。
  ok('loose list でも全項目が残る（空行のあと2項目目以降が消えない・実際に壊れていたバグの回帰）',
    (() => { const m = R('- a\n\n- b\n\n- c').match(/<li>/g); return (R('- a\n\n- b\n\n- c').match(/<li><p>/g) || []).length === 3; })());
  // 直す前の別バグ: リストの直後に空行を挟んで表や段落が続くだけの普通の文書まで loose と
  // 誤判定していた（リストと後続ブロックの区切りの空行を「項目間の空行」と混同）。
  ok('リストの直後に空行→表が続くだけでは loose にしない（後続ブロックとの区切りを項目間の空行と混同しない）',
    (() => {
      const out = R('- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |');
      return out.startsWith('<ul><li>a</li><li>b</li></ul><table');
    })(), R('- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |'));
}

// ─── 表（GFM）───────────────────────────────────────────────────────
{
  ok('table: ヘッダ・区切り・本文',
    R('| a | b |\n|---|---|\n| 1 | 2 |') ===
    '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    R('| a | b |\n|---|---|\n| 1 | 2 |'));
  ok('table: 寄せ :---: / ---: / :---',
    R('| l | c | r |\n|:---|:---:|---:|\n| 1 | 2 | 3 |').includes('style="text-align:center"')
    && R('| l | c | r |\n|:---|:---:|---:|\n| 1 | 2 | 3 |').includes('style="text-align:right"')
    && R('| l | c | r |\n|:---|:---:|---:|\n| 1 | 2 | 3 |').includes('style="text-align:left"'));
  ok('table: 先頭/末尾の | は省略しても表になる（GFM）',
    R('a | b\n---|---\n1 | 2') === '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>');
  // ⚠ 独立検証で発見された回帰: | を含むだけの地の文（表ではない）が段落を分断していた
  // （このリポジトリの地の文に "arc1|arc2" のような表記が実在する。CLAUDE.md 参照）。
  ok('| を含むだけの地の文（次行が区切り行でない）は段落のまま——表として分断しない',
    R('see arc1|arc2 for details, not a table') === '<p>see arc1|arc2 for details, not a table</p>',
    R('see arc1|arc2 for details, not a table'));
  ok('地の文中の | を含む行のあとに普通の文が続いても1つの段落のまま',
    R('path is arc1|arc2 here\nand continues here') === '<p>path is arc1|arc2 here and continues here</p>');
}

// ─── 引用 ───────────────────────────────────────────────────────────
{
  ok('blockquote: 単純',
    R('> quoted') === '<blockquote><p>quoted</p></blockquote>');
  ok('blockquote: 複数行は1段落に連結される',
    R('> a\n> b') === '<blockquote><p>a b</p></blockquote>');
  ok('blockquote: 中に見出しやリストを含められる（再帰）',
    R('> # h\n> - x') === '<blockquote><h1>h</h1><ul><li>x</li></ul></blockquote>',
    R('> # h\n> - x'));
}

// ─── リンク・画像・自動リンク・相対解決 ──────────────────────────────────
{
  ok('link: 基本形', R('[t](https://example.com)') === '<p><a href="https://example.com">t</a></p>');
  ok('link: title 属性',
    R('[t](https://example.com "T")') === '<p><a href="https://example.com" title="T">t</a></p>');
  ok('image: 基本形',
    R('![alt](https://example.com/a.png)') === '<p><img src="https://example.com/a.png" alt="alt" loading="lazy"></p>');
  ok('autolink: <https://...>',
    R('<https://example.com>') === '<p><a href="https://example.com">https://example.com</a></p>');
  ok('autolink: <email>',
    R('<a@b.co>') === '<p><a href="mailto:a@b.co">a@b.co</a></p>');
  ok('認識できない <...>（生 HTML）はリンクにも要素にもせず、文字として出す',
    R('<div>not html</div>') === '<p>&lt;div&gt;not html&lt;/div&gt;</p>', R('<div>not html</div>'));

  // 相対リンク/画像の解決（要件5）
  const base = 'https://example.org/docs/here.md';
  ok('相対リンクは baseUrl（md 自身の URL）から解決される',
    R('[x](./other.md)', { baseUrl: base }) === '<p><a href="https://example.org/docs/other.md">x</a></p>',
    R('[x](./other.md)', { baseUrl: base }));
  ok('相対リンク（上位ディレクトリ）も同様に解決される',
    R('[x](../up.md)', { baseUrl: base }) === '<p><a href="https://example.org/up.md">x</a></p>');
  ok('相対画像は baseUrl から解決され <img> になる',
    R('![x](./figures/foo.png)', { baseUrl: base }) ===
    '<p><img src="https://example.org/docs/figures/foo.png" alt="x" loading="lazy"></p>',
    R('![x](./figures/foo.png)', { baseUrl: base }));
  ok('baseUrl が無い相対リンクは生のまま「リンクとして」出す（壊れた見た目にしない）',
    R('[x](./other.md)') === '<p><a href="./other.md">x</a></p>');
}

// ─── HTML エンティティを壊さない ──────────────────────────────────────
{
  ok('既存の実体 &amp; はそのまま（二重エスケープしない）',
    R('already &amp; encoded') === '<p>already &amp; encoded</p>');
  ok('数値実体 &#39; もそのまま',
    R('it&#39;s fine') === '<p>it&#39;s fine</p>');
  ok('地の文の裸の & はエスケープする',
    R('a & b') === '<p>a &amp; b</p>');
  ok('< > は常にエスケープする（実体の有無に関わらず）',
    R('1 < 2 and 3 > 2') === '<p>1 &lt; 2 and 3 &gt; 2</p>');
}

// ─── 安全性（§35.4・最重要）─────────────────────────────────────────
// ここで固定する不変条件: 生成される HTML に実行可能なタグ・属性・危険スキームの href/src が
// 1つも現れないこと。タグの集合そのものを見る（部分文字列一致の "script" 探しだけでは、
// エスケープされた &lt;script&gt; まで誤検出したり、逆に属性値に紛れた危険文字列を見落とし得る
// ため、簡易 DOM 的にタグと属性を拾って判定する）。
{
  // 生成 HTML からタグ名と属性を拾う簡易パーサ（開きタグのみ。安全性判定用途に限定した粗い実装）。
  function scanTags(html) {
    const tags = [];
    const re = /<([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
    let m;
    while ((m = re.exec(html))) {
      const [, tag, attrsRaw] = m;
      const attrs = {};
      const are = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
      let am;
      while ((am = are.exec(attrsRaw))) attrs[am[1].toLowerCase()] = am[2] ?? am[3] ?? am[4] ?? '';
      tags.push({ tag: tag.toLowerCase(), attrs });
    }
    return tags;
  }
  const ALLOWED_TAGS = new Set(['a', 'blockquote', 'br', 'code', 'del', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'hr', 'img', 'input', 'li', 'ol', 'p', 'pre', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul']);
  const isDangerousUrl = (v) => /^\s*(javascript|data|vbscript|file):/i.test(String(v || '').trim());

  function assertSafe(name, src, opts) {
    const html = R(src, opts);
    const tags = scanTags(html);
    const forbiddenTags = tags.filter(t => !ALLOWED_TAGS.has(t.tag));
    const onAttrs = tags.flatMap(t => Object.keys(t.attrs).filter(a => a.startsWith('on')));
    const badUrls = tags.flatMap(t => ['href', 'src'].filter(a => t.attrs[a] !== undefined && isDangerousUrl(t.attrs[a])));
    ok(`safety: ${name}`,
      forbiddenTags.length === 0 && onAttrs.length === 0 && badUrls.length === 0,
      JSON.stringify({ html, forbiddenTags, onAttrs, badUrls }));
  }

  assertSafe('生の <script> はタグにならず文字として出る',
    'before <script>alert(1)</script> after');
  assertSafe('生の <img onerror=...> はタグにならない',
    '<img src=x onerror="alert(1)">');
  assertSafe('生の <iframe> はタグにならない',
    '<iframe src="javascript:alert(1)"></iframe>');
  assertSafe('on* 属性つきの生タグ全般',
    '<div onclick="alert(1)" onmouseover="alert(2)">x</div>');
  assertSafe('画像の javascript: スキームは拒否', '![x](javascript:alert(1))');
  assertSafe('画像の javascript: スキーム（大文字混在）は拒否', '![x](JaVaScRiPt:alert(1))');
  assertSafe('画像の javascript: スキーム（前後空白）は拒否', '![x]( javascript:alert(1) )');
  assertSafe('画像の data: スキームは拒否', '![x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)');
  assertSafe('画像の vbscript: スキームは拒否', '![x](vbscript:alert(1))');
  assertSafe('リンクの javascript: スキームは拒否', '[click](javascript:alert(1))');
  assertSafe('リンクの javascript: スキーム（タブ混入）は拒否', '[click](java\tscript:alert(1))');
  assertSafe('リンクの data: スキームは拒否', '[click](data:text/html,<script>alert(1)</script>)');
  assertSafe('HTML 実体参照でスキームを難読化しても危険な href にならない（javascript&#58;）',
    '[x](javascript&#58;alert(1))');
  assertSafe('HTML 実体参照でスキームを難読化しても危険な href にならない（java&#115;cript:）',
    '[x](java&#115;cript:alert(1))');
  assertSafe('自動リンクは javascript: を通さない（<> 記法でも危険スキームは拒否）',
    '<javascript:alert(1)>');
  assertSafe('リンクラベル側に onerror 等を混ぜても属性へ割り込めない（alt/title は escapeAttr 済み）',
    '![x" onerror="alert(1)](https://example.com/a.png)');
  assertSafe('href に引用符を混ぜても属性を抜け出せない（URL 正規化 or escapeAttr で無害化）',
    '[a](https://example.com/"><script>alert(1)</script>)');
  assertSafe('コードブロック内の <script> は文字として出るのが正しい（コード表示なので実行可能タグにはならない）',
    '```\n<script>alert(1)</script>\n```');
  assertSafe('通常のコンテンツ（対照群: 相対リンク・https・強調・表・引用）は誤爆しない', `
# Title
**bold** and [a link](https://example.com/x) and ![img](./local.png)

| a | b |
|---|---|
| 1 | 2 |

> a quote
- a list
- item
`);
}

// ─── 切れたテキスト（§12.5 OPEN_TEXT_MAX 由来）の扱い（§35.6）────────────────────
{
  ok('truncated: 末尾の（改行で終わっていない）行を丸ごと落とす',
    R('line1\nline2\nline3-partial', { truncated: true }).includes('line2')
    && !R('line1\nline2\nline3-partial', { truncated: true }).includes('line3-partial'));
  ok('truncated: 末尾に "…(以下略)" の注記ブロックが付く',
    R('a', { truncated: true }).includes('de-md-truncated') && R('a', { truncated: true }).includes('以下略'));
  ok('truncated: 未閉鎖のフェンスを暗黙に閉じて描き切る（例外を投げない）',
    (() => {
      // OPEN_TEXT_MAX で切れた実ファイル2件（Universal_System_Development_Framework.md /
      // Specification_Builder_Prompt.md）は実測で必ず ``` が奇数個で切れる。同じ形を固定する。
      const src = '# T\n\n```js\nconst x = 1;\nconst y = 2';
      let out = null, threw = null;
      try { out = R(src, { truncated: true }); } catch (e) { threw = e; }
      return threw === null && out.includes('<pre><code class="language-js">') && out.includes('const x = 1;');
    })());
  ok('truncated=false（既定）では末尾の行を落とさない',
    R('line1\nline2-partial', {}).includes('line2-partial'));
}

// ─── 集計 ───
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
