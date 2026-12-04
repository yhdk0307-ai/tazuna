// 承認ボタンの記録の署名を、受け口の中で確かめる（2026-11-28 計画シート tazuna_v12_20261128「見回りが decided にする」）。
//
//   POST /api/verify  { path }  →  { ok, valid }
//
// 見回り（auto.mjs decide --verify-url）が呼ぶ。鍵（REPLY_SIGN_KEY）は受け口の外へ出さないので、
// 見回りの環境に鍵を置かずに済む。答えは「その記録の署名が合うか」だけで、署名を作る機能は無い。
// 守りは本番ドメイン・Origin・Access を通った印（下）。読むのは受け口のブランチの
// REPLY_DIR（既定 replies）/approvals/ の記録だけ。

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export async function onRequestPost({ request, env }) {
  if (!env.REPLY_HOST || !env.REPLY_REPO) return json(500, { ok: false, error: 'REPLY_HOST と REPLY_REPO を設定する' });
  const host = env.REPLY_HOST;
  if (new URL(request.url).hostname !== host) return json(403, { ok: false, error: 'host' });
  const origin = request.headers.get('origin');
  if (origin && origin !== `https://${host}`) return json(403, { ok: false, error: 'origin' });
  // 見回りは本人のログインではなく、Access のサービストークンで入ってくる（メールの見出しが付かない）。
  // ここは「記録の署名が合うか」を答えるだけで、署名を作る機能も鍵を返す機能も無いので、Access を通った印
  // （cf-access-jwt-assertion。本人のログインにもサービストークンにも付く）があればよい。答えを置く /api/reply は今までどおり本人のメールだけ
  const email = (request.headers.get('cf-access-authenticated-user-email') || '').toLowerCase();
  const person = !!env.REPLY_ALLOWED_EMAIL && email === env.REPLY_ALLOWED_EMAIL.toLowerCase();
  if (!person && !request.headers.get('cf-access-jwt-assertion')) return json(403, { ok: false, error: 'access' });
  if (!env.REPLY_GITHUB_TOKEN || !env.REPLY_SIGN_KEY) return json(500, { ok: false, error: '未設定' });
  let body; try { body = JSON.parse(await request.text()); } catch { return json(400, { ok: false, error: 'json' }); }
  const path = String((body && body.path) || '');
  const base = String(env.REPLY_DIR || 'replies').replace(/^\/+|\/+$/g, '');
  if (!path.startsWith(`${base}/approvals/`) || !/^[0-9]{8}T[0-9]{6}Z_[A-Za-z0-9][A-Za-z0-9_.-]*\.md$/.test(path.slice(base.length + 11))) return json(400, { ok: false, error: 'path' });
  const repo = env.REPLY_REPO;
  const branch = env.REPLY_BRANCH || 'review-replies';
  const got = await fetch(`https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`, {
    headers: { authorization: `Bearer ${env.REPLY_GITHUB_TOKEN}`, accept: 'application/vnd.github.raw', 'user-agent': 'review-reply', 'x-github-api-version': '2022-11-28' },
  });
  if (got.status === 404) return json(404, { ok: false, error: 'not found' });
  if (!got.ok) return json(502, { ok: false, error: `get ${got.status}` });
  const m = /^---\n([\s\S]*?)\n---\n\n([\s\S]*?)\n?$/.exec(await got.text());
  const sig = m && (/^sig: ([0-9a-f]{64})$/m.exec(m[1]) || [])[1];
  if (!sig) return json(200, { ok: true, valid: false });
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.REPLY_SIGN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const mac = new Uint8Array(sig.match(/../g).map((h) => parseInt(h, 16)));
  const valid = await crypto.subtle.verify('HMAC', key, mac, enc.encode(`${path}\n${m[2]}`));
  return json(200, { ok: true, valid });
}

export const onRequest = () => json(405, { ok: false, error: 'POST only' });
