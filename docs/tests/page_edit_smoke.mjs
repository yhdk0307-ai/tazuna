#!/usr/bin/env node
// 直接編集（確認ビュー・発表ビュー）の通し検査。Playwright（playwright-core と Chromium）が要る。
//
//   node tools/tazuna/docs/tests/page_edit_smoke.mjs <review.html> <present.html> [--shots <フォルダ>]
//
// 確かめること（PC の幅・マウス）: 箱を押すと選べる・ダブルクリックでその場で直す・掴んで動かす（位置は %）・
//   💬 付箋を箱に／余白に置く・「直し N」の一覧と未送信の数・AI に送る（受け口が無いのでコピー）の文に期待どおりの JSON・
//   端末に残る（再読み込み）・Ctrl+Z で戻す・発表ビューの ▶ 発表で押すと次へ・端の ▷・← → で送る。
// スマホの幅（タッチ）: 長押しで直せる・タップで選べる。
// 最後に、送る JSON を 1 行 "PAYLOAD {…}" で出す（test_apply.py がそれを --apply に通す）。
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
if (!reviewPath || !presentPath) { console.error('使い方: page_edit_smoke.mjs <review.html> <present.html> [--shots <フォルダ>]'); process.exit(2); }
const chromium = await loadChromium();
if (!chromium) { console.error('Playwright が見つかりません（検査を飛ばします）'); process.exit(3); }
if (shots) mkdirSync(shots, { recursive: true });

const fails = [];
const ok = (name, cond, info = '') => { console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ' + info}`); if (!cond) fails.push(name); };
const exe = process.env.CHROMIUM_PATH;
let browser;
try { browser = await chromium.launch(exe ? { executablePath: exe } : {}); }
catch { browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' }).catch(() => null); }
if (!browser) { console.error('Chromium を起動できません（検査を飛ばします）'); process.exit(3); }
const errors = [];
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); };

// ── 発表ビュー（PC・マウス） ──
const pc = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'ja-JP' });
const page = await pc.newPage();
page.on('pageerror', e => errors.push(String(e)));
await page.goto(pathToFileURL(resolve(presentPath)).href + '#4');
await page.evaluate(() => { try { localStorage.clear(); } catch { /* noop */ } });
await page.reload();
const cfg = await page.evaluate(() => JSON.parse(document.getElementById('tz-edit').textContent));
const li = page.locator('section.slide[data-id="s04"] li[data-id="t04a"]');
ok('右上に 💬 付箋・直し・▶ 発表が出る', await page.locator('.tz-tools [data-role="sticky"]').isVisible() && await page.locator('.tz-tools [data-role="show"]').isVisible());
ok('別アプリの名前がどこにも無い', !(await page.content()).includes('\u8d64\u30da\u30f3'));

// ① 押すと選べる（スライドは送らない）
await li.click();
ok('箱を押すと選べる（枠とつまみが出る）', await page.locator('.tz-selbox').count() === 1 && await page.locator('.tz-handle').count() === 4);
ok('箱を押してもスライドは送らない', (await page.locator('#cnt').textContent()).startsWith('4 '));

// ② ダブルクリックでその場で直す
await li.dblclick();
const holder = li.locator('span').last();
ok('ダブルクリックで文字を直せる（その場）', await holder.getAttribute('contenteditable') !== 'false' && await holder.evaluate(el => el.classList.contains('tz-inl')));
await page.keyboard.press('ControlOrMeta+a');
await page.keyboard.type('3 つの表から数字を手で写している');
await page.keyboard.press('Enter');
ok('Enter で確定し、画面の文が変わる', (await li.textContent()).includes('手で写している'));
ok('直しの数が 1・未送信 1', (await page.locator('.tz-tools [data-role="list"]').textContent()).includes('未送信 1'));

// ③ 掴んで動かす
const fig = page.locator('section.slide[data-id="s04"] figure[data-id="f_flow"]');
await fig.scrollIntoViewIfNeeded();
const fb = await fig.boundingBox();
await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
await page.mouse.down();
await page.mouse.move(fb.x + fb.width / 2 + 40, fb.y + fb.height / 2 + 30, { steps: 8 });
await page.mouse.up();
const items1 = await page.evaluate(() => window.tzEdit.items());
const pl = items1.find(x => x.t === 'place');
ok('掴んで動かすと位置の直しが残る（スライドに対する %）', !!pl && pl.slide === 's04' && pl.id === 'f_flow' && pl.place.x > 0 && pl.place.w > 0 && pl.place.w <= 100, JSON.stringify(pl));
ok('動かした箱はその位置に置かれる', await fig.evaluate(el => el.classList.contains('tz-placed')));
await shot(page, 'pc_moved');

// ④ 付箋: 箱へ・余白へ
await page.locator('[data-role="sticky"]').click();
{ const t = page.locator('section.slide[data-id="s04"] li[data-id="t04b"]'); const bb = await t.boundingBox(); await page.mouse.click(bb.x + bb.width - 8, bb.y + bb.height / 2); }
ok('💬 → 箱を押すと付箋が開く', await page.locator('.tz-note').isVisible());
await page.locator('.tz-note textarea').fill('体裁の手間を数字で');
await page.locator('[data-role="note-save"]').click();
await page.locator('[data-role="sticky"]').click();
const sb = await page.locator('section.slide[data-id="s04"]').boundingBox();
await page.mouse.click(sb.x + sb.width - 20, sb.y + sb.height - 20);
await page.locator('.tz-note textarea').fill('自分用: 図をもっと大きく');
await page.locator('[data-role="note-memo"]').click();
await page.locator('[data-role="note-save"]').click();
await page.locator('[data-role="sticky"]').click();
await page.mouse.click(sb.x + sb.width / 2, sb.y + 12);
await page.locator('.tz-note textarea').fill('結論を先に');
await page.locator('[data-role="note-save"]').click();
const items2 = await page.evaluate(() => window.tzEdit.items());
const asks = items2.filter(x => x.t === 'ask');
ok('箱への付箋は id を持ち、余白の付箋はスライド全体', asks.length === 3 && asks[0].id === 't04b' && !asks[1].id && asks[1].slide === 's04' && asks[1].ai === false, JSON.stringify(asks));
ok('付箋の印がスライドに出る', await page.locator('section.slide[data-id="s04"] .tz-pin').count() === 3);
await shot(page, 'pc_notes');

// ⑤ 一覧 → 送る（受け口が無いのでコピー）
await page.locator('[data-role="list"]').click();
ok('一覧に 5 件・未送信は 4（メモは自分用）', await page.locator('.tz-panel li').count() === 5 && (await page.locator('[data-role="send"]').textContent()).includes('4 件'));
await page.locator('[data-role="send"]').click();
await page.waitForTimeout(300);
const out = await page.locator('.tz-panel textarea[data-role="out"]').inputValue().catch(() => '');
const m = /```json\n([\s\S]*?)\n```/.exec(out);
let payload = null; try { payload = JSON.parse(m[1]); } catch { /* 下で落ちる */ }
ok('依頼文に JSON（書き換え・位置・付箋 2）があり、メモは入らない', !!payload && payload.items.length === 4 && payload.items.some(x => x.kind === 'edit' && x.after === '3 つの表から数字を手で写している' && x.before === cfg.src['t04a#name']) && payload.items.some(x => x.kind === 'place') && payload.items.filter(x => x.kind === 'ask').length === 2 && !out.includes('自分用'), out.slice(0, 400));
ok('依頼文に手順（--apply）がある', out.includes('--apply'));
await shot(page, 'pc_panel');
await page.locator('.tz-panel [data-role="close"]').click();

// ⑥ 端末に残る・Ctrl+Z
await page.reload();
ok('再読み込みしても直しが残る', (await page.evaluate(() => window.tzEdit.items())).length === 5 && (await li.textContent()).includes('手で写している'));
await page.locator('section.slide[data-id="s04"]').click({ position: { x: 5, y: 5 } });
await page.keyboard.press('ControlOrMeta+z');
ok('Ctrl+Z で最後の直しを戻す', (await page.evaluate(() => window.tzEdit.items())).length === 4);

// ⑦ 送る: ◁ ▷・← →・▶ 発表
await page.keyboard.press('ArrowRight');
ok('→ で次へ', (await page.locator('#cnt').textContent()).startsWith('5 '));
// 左の端（左ペインの細い帯の右。帯の幅は --tz-rail）
const edgeX = await page.evaluate(() => { const r = document.querySelector('.tz-edge.l').getBoundingClientRect(); return r.left + r.width / 2; });
await page.mouse.move(edgeX - 6, 400);
ok('左端に寄せると ◁ が出る', await page.locator('.tz-edge.l.near').count() === 1);
await page.mouse.click(edgeX, 380);
ok('端の ◁ で前へ', (await page.locator('#cnt').textContent()).startsWith('4 '));
await page.locator('[data-role="show"]').click();
await page.mouse.click(900, 400);
ok('▶ 発表のあとは押すと次へ', (await page.locator('#cnt').textContent()).startsWith('5 '));
ok('発表中は道具と付箋の印を隠す', !(await page.locator('[data-role="sticky"]').isVisible()) && await page.evaluate(() => document.body.classList.contains('tz-show')));
await page.keyboard.press('Escape');
ok('Esc で直せる状態に戻る', !(await page.evaluate(() => document.body.classList.contains('tz-show'))));

// ── 確認ビュー（スマホ・タッチ） ──
const sp = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP' });
const ph = await sp.newPage();
ph.on('pageerror', e => errors.push(String(e)));
await ph.goto(pathToFileURL(resolve(reviewPath)).href);
await ph.evaluate(() => { try { localStorage.clear(); } catch { /* noop */ } });
await ph.reload();
const pli = ph.locator('section.slide[data-id="s04"] li[data-id="t04c"]').first();
await pli.scrollIntoViewIfNeeded();
await pli.tap();
ok('スマホ: タップで選べる', await ph.locator('.tz-selbox').count() === 1);
const pb = await pli.boundingBox();
const cdp = await sp.newCDPSession(ph);
const pt = { x: pb.x + 20, y: pb.y + pb.height / 2 };
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
await ph.waitForTimeout(750);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
ok('スマホ: 長押しでその場で直せる', await ph.locator('section.slide[data-id="s04"] li[data-id="t04c"] .tz-inl').count() === 1);
const tb = await ph.locator('.tz-tools button').first().boundingBox();
ok('スマホ: 右上の道具は押せる大きさ（36px 以上）', tb.height >= 36);
await shot(ph, 'sp_longpress');

ok('ページの JS エラーが無い', errors.length === 0, errors.join(' | '));
await browser.close();
if (payload) console.log('PAYLOAD ' + JSON.stringify(payload));
process.exit(fails.length ? 1 : 0);
