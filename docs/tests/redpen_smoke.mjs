#!/usr/bin/env node
// 赤ペン（確認ビュー・発表ビュー）のスマホ幅の通し検査。Playwright（playwright-core と Chromium）が要る。
//
//   node tools/tazuna/docs/tests/redpen_smoke.mjs <review.html> [<present.html>] [--shots <フォルダ>]
//
// 確かめること: 箇条書きをタップ → 書き換え → 🤖 → コピー（できなければ選べる欄）の文に期待どおりの JSON が入る・
// スライド全体への指摘・端末に残る（再読み込み）・取り消し・押す所が 40px 以上・発表ビューの切り替え。
// 終了コード: 0 = 全部通った ／ 1 = 落ちた ／ 3 = Playwright が無い（検査できない）
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { mkdirSync } from 'node:fs';

async function loadChromium() {
  for (const spec of ['playwright-core', 'playwright']) {
    try { return (await import(spec)).chromium; } catch { /* 次へ */ }
  }
  for (const base of [process.env.PLAYWRIGHT_NODE_MODULES, '/opt/node22/lib/node_modules/'].filter(Boolean)) {
    try {
      const req = createRequire(base.endsWith('/') ? base : base + '/');
      for (const spec of ['playwright-core', 'playwright']) { try { return req(spec).chromium; } catch { /* 次へ */ } }
    } catch { /* 次へ */ }
  }
  return null;
}

const args = process.argv.slice(2);
const shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? args.splice(shotsAt, 2)[1] : null;
const [reviewPath, presentPath] = args;
if (!reviewPath) { console.error('使い方: redpen_smoke.mjs <review.html> [<present.html>] [--shots <フォルダ>]'); process.exit(2); }
const chromium = await loadChromium();
if (!chromium) { console.error('Playwright が見つかりません（検査を飛ばします）'); process.exit(3); }
if (shots) mkdirSync(shots, { recursive: true });

const fails = [];
const ok = (name, cond, info = '') => { console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ' + info}`); if (!cond) fails.push(name); };
const exe = process.env.CHROMIUM_PATH;
let browser;
try { browser = await chromium.launch(exe ? { executablePath: exe } : {}); }
catch { browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' }).catch(() => null); }
if (!browser) { console.error('Chromium を起動できません（検査を飛ばします）'); process.exit(3); }
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP' });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const url = pathToFileURL(resolve(reviewPath)).href;
await page.goto(url);
await page.evaluate(() => { try { localStorage.clear(); } catch { /* noop */ } });
await page.reload();

const sheet = page.locator('.tz-sheet');
const bulletSel = 'section.slide li[data-id="t04a"]';
const before = await page.evaluate((s) => JSON.parse(document.getElementById('tz-redpen').textContent).src['t04a#name'], bulletSel);
ok('確認ビューに赤ペンの帯が出る（既定で入）', await page.locator('.tz-bar [data-role="rp-toggle"]').getAttribute('aria-pressed') === 'true');

// ① 箇条書きをタップ → 板 → 書き換え
await page.locator(bulletSel).first().scrollIntoViewIfNeeded();
await page.locator(bulletSel).first().tap();
ok('箇条書きをタップすると下に板が出て、板も要素の id を持つ', await sheet.isVisible() && await sheet.getAttribute('data-id') === 't04a');
ok('選んだ要素に印が付く', await page.locator(bulletSel + '.tz-sel').count() === 1);
if (shots) await page.screenshot({ path: join(shots, 'redpen_menu_390.png') });
const heights = await page.evaluate(() => [...document.querySelectorAll('.tz-ui button')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().height)));
ok('押す所はどれも 40px 以上', heights.length > 0 && heights.every(h => h >= 40), JSON.stringify(heights));
await page.locator('[data-role="rp-edit"]').tap();
const ta = page.locator('.tz-sheet textarea[data-role="rp-text"]');
ok('書き換えの欄には今の文が入っている', await ta.inputValue() === before, await ta.inputValue());
const AFTER = '3 つの表から数字を手で写している';
await ta.fill(AFTER);
if (shots) await page.screenshot({ path: join(shots, 'redpen_edit_390.png') });
await page.locator('[data-role="rp-save"]').tap();
ok('書き換えはその場のスライドに出る', (await page.locator(bulletSel).first().innerText()).includes(AFTER));
ok('書き換えた要素に印が付く', await page.locator(bulletSel + '.tz-ed').count() >= 1);

// ② スライド全体への指摘
await page.locator('section.slide[data-id="s05"] h2[data-part="title"]').first().scrollIntoViewIfNeeded();
await page.locator('section.slide[data-id="s05"] h2[data-part="title"]').first().tap();
await page.locator('[data-role="rp-slide"]').tap();
ok('「スライド全体に指摘」で対象がスライドになる', await sheet.getAttribute('data-part') === 'slide' && await sheet.getAttribute('data-id') === 's05');
await page.locator('.tz-sheet textarea[data-role="rp-text"]').fill('グラフが無いと伝わらない');
await page.locator('[data-role="rp-save"]').tap();

// ③ 🤖 → 依頼文（コピーできてもできなくても、選べる欄に同じ文が出る）
await page.locator('[data-role="rp-ai-bar"]').tap();
await page.locator('textarea[data-role="rp-out"]').waitFor();
const text = await page.locator('textarea[data-role="rp-out"]').inputValue();
if (shots) await page.screenshot({ path: join(shots, 'redpen_handoff_390.png') });
const m = /```json\n([\s\S]*?)\n```/.exec(text);
let payload = null;
try { payload = JSON.parse(m[1]); } catch { /* 下で落ちる */ }
ok('🤖 の文に ```json の指摘リストが入る', !!payload && Array.isArray(payload.items), text.slice(0, 300));
const edit = payload?.items.find(x => x.kind === 'edit');
ok('書き換えは {id, part, kind, before, after}', edit && edit.id === 't04a' && edit.part === 'name' && edit.before === before && edit.after === AFTER, JSON.stringify(edit));
const cm = payload?.items.find(x => x.kind === 'comment');
ok('スライド全体の指摘は {id: スライド, part: slide, kind: comment, comment}', cm && cm.id === 's05' && cm.part === 'slide' && cm.comment === 'グラフが無いと伝わらない', JSON.stringify(cm));
ok('依頼文に正本のパスとやり方が書いてある', payload && text.includes('正本: `' + payload.deck + '`') && /--apply/.test(text) && /一字も変えずに/.test(text));
console.log('PAYLOAD ' + JSON.stringify(payload));

// ④ 端末に残る・取り消し
await page.reload();
ok('再読み込みしても指摘リストが残り、書き換えも出る', (await page.evaluate(() => window.tzRedpen.items().length)) === 2
  && (await page.locator(bulletSel).first().innerText()).includes(AFTER));
await page.locator('[data-role="rp-open-list"]').tap();
if (shots) await page.screenshot({ path: join(shots, 'redpen_list_390.png') });
await page.locator('.tz-list li[data-id="t04a"] [data-role="rp-undo"]').tap();
ok('取り消しで 1 件だけ消え、元の文に戻る', (await page.evaluate(() => window.tzRedpen.items().length)) === 1
  && (await page.locator(bulletSel).first().innerText()).includes(before));

// ⑤ 発表ビュー: 切り替えで赤ペン。入のあいだのタップは送らずに要素を選ぶ
if (presentPath) {
  const p2 = await ctx.newPage();
  p2.on('pageerror', e => errors.push(String(e)));
  await p2.goto(pathToFileURL(resolve(presentPath)).href + '#4');
  ok('発表ビューは既定で切', await p2.locator('[data-role="rp-toggle"]').getAttribute('aria-pressed') === 'false');
  await p2.locator('[data-role="rp-toggle"]').tap();
  await p2.locator('.frame:not([hidden]) section.slide li[data-id="t04b"]').tap();
  ok('発表ビューでも赤ペン入ならタップで板が出て、スライドは送られない',
    await p2.locator('.tz-sheet').getAttribute('data-id') === 't04b' && (await p2.evaluate(() => location.hash)) === '#4');
  ok('同じ端末の指摘リストを確認ビューと共有する', (await p2.evaluate(() => window.tzRedpen.items().length)) === 1);
  if (shots) await p2.screenshot({ path: join(shots, 'redpen_present_390.png') });
}
ok('ページのエラーなし', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(fails.length ? `✗ ${fails.length} 件落ちました` : '✓ 全部通りました');
process.exit(fails.length ? 1 : 0);
