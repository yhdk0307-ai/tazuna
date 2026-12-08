// 秘書の to-hub の見張り（Cloudflare Worker・cron 1 分おき・AI を使わない）
// 秘書が Google ドライブの to-hub に書類を書く → 1 分以内に見つけ、hub の受け取り箱（fire.json の P0）を起動用 URL で起こす。
// 起きた受け取り箱は文に従い、写しの定期実行（secretary-copy）を起こす → 写しが mail/<P>/ へ置く。
// 状態を持たない: 書類の作られた時刻が直前の 1 分（cron の時刻の前 60 秒）に入れば起こす。15・30・45 分たっても残っていればもう一度起こす。
// 秘密（Worker の secret）: SA = サービスアカウントの鍵 JSON・FIRE = 受け取り箱の定期実行の鍵。値は auto.mjs tohub-worker が標準入力から渡す（AI も人も画面に出さない）
//   GH = GitHub の読み取り鍵（あれば mail の止まりも見る）・FIRE_<P> = 各プロジェクトの受け取り箱の鍵
// 変数（vars）: FOLDER = to-hub のフォルダ id・TRIGGER = 起こす定期実行の id（trig_…）・TRIGGERS = { P0: trig_…, … }・REPO = owner/name
// mail の止まり（2026-12-06 秘書の伝言を受け取り箱が既読にして渡さず、30 分だれも気づかなかった）: 直近 45 分に変わった mail を読み、
//   open のまま／読んだのに渡した印（handed）が無い／to-hub の書類が mail に写っていない が 10・20・40 分になった回に、宛先の受け取り箱を起こし直す
const RETRY_MIN = [10, 20, 40];

export function due(files, scheduled) {
  const out = [];
  for (const f of files) {
    const age = scheduled - Date.parse(f.createdTime || '');
    if (!Number.isFinite(age) || age < 0) continue;
    if (age < 60000) out.push({ ...f, why: 'new' });
    else if (RETRY_MIN.some((m) => age >= m * 60000 && age < m * 60000 + 60000)) out.push({ ...f, why: `retry${Math.floor(age / 60000)}` });
  }
  return out;
}

function b64url(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function b64urlText(s) { return b64url(new TextEncoder().encode(s)); }

async function driveToken(sa) {
  const raw = String(sa).trim(); // 鍵は JSON そのままか base64
  const k = JSON.parse(raw.startsWith('{') ? raw : new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64urlText(JSON.stringify({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 600 }));
  const der = Uint8Array.from(atob(k.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${head}.${body}.${b64url(sig)}` });
  const j = await r.json(); if (!j.access_token) throw new Error(`token ${j.error || r.status}`); return j.access_token;
}

async function listFiles(env) {
  const tok = await driveToken(env.SA);
  const q = encodeURIComponent(`'${env.FOLDER}' in parents and trashed=false`);
  const r = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,createdTime)&pageSize=100`, { headers: { authorization: `Bearer ${tok}` } });
  const j = await r.json(); if (!Array.isArray(j.files)) throw new Error(`files ${j.error?.code || r.status}`); return j.files;
}

async function fire(env, text) {
  const r = await fetch(`https://api.anthropic.com/v1/claude_code/routines/${env.TRIGGER}/fire`, { method: 'POST', headers: { authorization: `Bearer ${env.FIRE}`, 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  return r.status;
}

export async function check(env, scheduled = Date.now()) {
  const files = await listFiles(env); const hit = due(files, scheduled);
  if (!hit.length) return { files: files.length, fired: 0 };
  const names = hit.map((f) => `「${f.name}」(${f.why})`).join('・');
  const status = await fire(env, `WAKE tohub ${names}（Cloudflare の見張り）: 秘書の to-hub に書類が来た。ops/inbox.md の「起こされた文が WAKE tohub」の手順で、写しの定期実行（secretary-copy）を fire_trigger（文なし）で 1 回起こす。書類は読まない・消さない。`);
  return { files: files.length, fired: hit.length, status };
}

// 頭（front matter）だけ読む
export function front(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(String(text || '').replace(/\r\n/g, '\n')); const o = {};
  if (m) for (const l of m[1].split('\n')) { const k = /^([a-z_]+):\s*(.*)$/.exec(l); if (k) o[k[1]] = k[2].trim(); }
  o.title = (/^#\s+(.+)$/m.exec(String(text || '').replace(/^---[\s\S]*?---/, '')) || [])[1] || ''; return o;
}
const inWin = (age) => RETRY_MIN.find((m) => age >= m * 60000 && age < m * 60000 + 60000);
// mails: [{ path: 'tazuna/hub/mail/P3/x.md', text }]・docs: to-hub の書類。返すのは [{ P, why, path }]（その回に起こす分だけ）
export function lapses(mails, docs, scheduled) {
  const out = []; const ids = new Set();
  for (const x of mails) {
    const f = front(x.text); const P = (/mail\/(P\d+)\//.exec(x.path) || [])[1]; if (f.tohub) ids.add(f.tohub);
    if (!P || /E2E e2e-/.test(f.title) || f.kind === 'e2e') continue;
    if (f.status === 'open') { const w = inWin(scheduled - Date.parse(f.at || '')); if (w) out.push({ P, why: `open${w}`, path: x.path }); }
    else if (f.status === 'read' && !f.handed && !['reply', 'notice'].includes(f.kind)) { const w = inWin(scheduled - Date.parse(f.read_at || '')); if (w) out.push({ P, why: `unhanded${w}`, path: x.path }); }
  }
  for (const d of docs || []) { if (ids.has(d.id) || /E2E e2e-/.test(d.name)) continue; const w = inWin(scheduled - Date.parse(d.createdTime || '')); if (w) out.push({ P: 'P0', why: `uncopied${w}`, path: `to-hub「${d.name}」` }); }
  return out;
}
async function gh(env, path, raw = false) {
  const r = await fetch(`https://api.github.com/repos/${env.REPO}/${path}`, { headers: { authorization: `Bearer ${env.GH}`, accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'user-agent': 'tazuna-watch' } });
  if (!r.ok) throw new Error(`gh ${r.status}`); return raw ? r.text() : r.json();
}
async function recentMail(env, scheduled) {
  const since = new Date(scheduled - 45 * 60000).toISOString();
  const commits = await gh(env, `commits?path=tazuna/hub/mail&since=${since}&per_page=50`); const paths = new Set();
  for (const c of commits) { const d = await gh(env, `commits/${c.sha}`); for (const f of d.files || []) if (/^tazuna\/hub\/mail\/P\d+\/[^_][^/]*\.md$/.test(f.filename) && f.status !== 'removed') paths.add(f.filename); }
  const out = []; for (const p of paths) { try { out.push({ path: p, text: await gh(env, `contents/${encodeURI(p)}?ref=main`, true) }); } catch { /* 消えた */ } }
  return out;
}
async function fireP(env, P, text) {
  const ids = (() => { try { return JSON.parse(env.TRIGGERS || '{}'); } catch { return {}; } })();
  const id = ids[P] || (P === 'P0' ? env.TRIGGER : ''); const key = env[`FIRE_${P}`] || (P === 'P0' ? env.FIRE : ''); if (!id || !key) return 0;
  const r = await fetch(`https://api.anthropic.com/v1/claude_code/routines/${id}/fire`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  return r.status;
}
export async function checkMail(env, scheduled = Date.now(), docs = []) {
  if (!env.GH || !env.REPO) return { mail: 'nokey' };
  const hits = lapses(await recentMail(env, scheduled), docs, scheduled); const byP = {};
  for (const h of hits) (byP[h.P] = byP[h.P] || []).push(h);
  const fired = {};
  for (const [P, hs] of Object.entries(byP)) {
    const list = hs.map((h) => `${h.path}（${h.why.replace(/^open/, 'open のまま ').replace(/^unhanded/, '読んだが渡していない ').replace(/^uncopied/, 'mail に写っていない ')}分）`).join('・');
    fired[P] = await fireP(env, P, `WAKE lapse ${list}（Cloudflare の見張り）: 連絡が止まっている。ops/inbox.md の 1〜6 を行い、読んだ依頼は担当（分からなければ統括）へ渡して mail-hand を付ける。写っていない書類は tohub-copy。済んだら統括へ message_coordinator で「止まっていた連絡を渡した: <題>」と 1 行知らせる。`);
  }
  return { hits: hits.length, fired };
}

export default {
  async scheduled(ev, env, ctx) {
    const run = async () => { let docs = []; let a = {}; try { docs = await listFiles(env); a = await check(env, ev.scheduledTime); } catch (e) { a = { err: e.message }; } let b = {}; try { b = await checkMail(env, ev.scheduledTime, docs); } catch (e) { b = { err: e.message }; } return { ...a, ...b }; };
    ctx.waitUntil(run().then((r) => console.log(JSON.stringify(r)), (e) => console.log(`err ${e.message}`)));
  },
  // 様子を見る（書類の名前は出さない）: GET / → { files, fired } の代わりに件数だけ
  async fetch(req, env) { try { const files = await listFiles(env); return Response.json({ ok: true, files: files.length }); } catch (e) { return Response.json({ ok: false, error: String(e.message).slice(0, 80) }, { status: 500 }); } },
};
