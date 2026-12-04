// 計画シート・図ツールの回答を受け取り、このリポジトリの専用ブランチへ 1 ファイルで置く
// （ダウンロード→添付をやめるため。AI は GitHub から読む）。tazuna-auto のひな形: 非公開のホスト（Cloudflare Pages ＋ Access）に置く。
//
//   POST /api/reply  { sheet, kind, text }  →  { ok, path, branch }
//
// 守り:
//   - 配信先は Cloudflare Access の内側（本人のメール 1 件だけ）。さらにここで
//     ① ホスト名が本番ドメインと一致 ② Origin が同じ ③ Access が付けるメールが許可と一致
//     を確かめる（プレビュー用のサブドメインは Access の外かもしれないので拒む）。
//   - 書き込み先は REPLY_REPO の REPLY_BRANCH、REPLY_DIR（既定 replies）/ の下だけ。main には触れない。
//
// Pages の設定（Production）:
//   secret  REPLY_GITHUB_TOKEN   このリポジトリだけに Contents: Read and write の fine-grained PAT
//   var     REPLY_ALLOWED_EMAIL  Access の許可メール
//   var     REPLY_HOST           例: <名前>.pages.dev（必須）
//   var     REPLY_REPO           <持ち主>/<リポジトリ>（必須）
//   var     REPLY_BRANCH         既定 review-replies
//   var     REPLY_BELL           （任意）hub 当番の呼び鈴の PR 番号。置くと押した直後に起こす。トークンに Pull requests: Read and write が要る
//   var     REPLY_DIR            答えを置くフォルダ（既定 replies）
//   secret  REPLY_SIGN_KEY       （承認ボタン用）押した記録に付ける署名の鍵。GitHub Actions の secret
//                                APPROVAL_SIGN_KEY と同じ値。AI もブランチに書けるので、
//                                「この受け口を通った＝本人が押した」ことを CI が確かめるために付ける
//
// 承認ボタン（sheet が "approvals"）のときは、鍵が無ければ受け取らない。札を decided にするのは
// 見回り（auto.mjs decide。署名は /api/verify で確かめる。2026-11-28 から CI は起こさない）。

const MAX_BYTES = 256 * 1024;
const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export async function onRequestPost({ request, env }) {
  if (!env.REPLY_HOST || !env.REPLY_REPO) return json(500, { ok: false, error: 'REPLY_HOST と REPLY_REPO を設定する' });
  const host = env.REPLY_HOST;
  const url = new URL(request.url);
  if (url.hostname !== host) return json(403, { ok: false, error: 'host' });
  const origin = request.headers.get('origin');
  if (origin && origin !== `https://${host}`) return json(403, { ok: false, error: 'origin' });
  const email = (request.headers.get('cf-access-authenticated-user-email') || '').toLowerCase();
  if (!env.REPLY_ALLOWED_EMAIL || email !== env.REPLY_ALLOWED_EMAIL.toLowerCase()) {
    return json(403, { ok: false, error: 'access' });
  }
  if (!env.REPLY_GITHUB_TOKEN) return json(500, { ok: false, error: 'token が未設定です' });

  const raw = await request.text();
  if (raw.length > MAX_BYTES) return json(413, { ok: false, error: 'too large' });
  let body;
  try { body = JSON.parse(raw); } catch { return json(400, { ok: false, error: 'json' }); }
  const text = typeof body.text === 'string' ? body.text : '';
  if (!text.trim()) return json(400, { ok: false, error: 'empty' });
  const clean = (s, d) => (String(s || '').replace(/\.html?$/, '').replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '').slice(0, 80) || d);
  const sheet = clean(body.sheet, 'unknown');
  const kind = clean(body.kind, 'reply');
  const page = typeof body.page === 'string' ? body.page.slice(0, 500) : '';

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const base = String(env.REPLY_DIR || 'replies').replace(/^\/+|\/+$/g, '');
  const path = `${base}/${sheet}/${stamp}_${kind}.md`;
  const approval = sheet === 'approvals';
  if (approval && !env.REPLY_SIGN_KEY) return json(500, { ok: false, error: '署名の鍵が未設定です' });
  let sig = '';
  if (env.REPLY_SIGN_KEY) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(env.REPLY_SIGN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${path}\n${text}`)));
    sig = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const content = `---\nsheet: ${sheet}\nkind: ${kind}\npage: ${JSON.stringify(page)}\nreceived: ${now.toISOString()}\n${sig ? `sig: ${sig}\n` : ''}---\n\n${text}\n`;

  const repo = env.REPLY_REPO;
  const branch = env.REPLY_BRANCH || 'review-replies';
  const gh = (p, init = {}) => fetch(`https://api.github.com/repos/${repo}${p}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.REPLY_GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'review-reply',
      'x-github-api-version': '2022-11-28',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });

  // ブランチが無ければ main の先頭から作る（初回だけ）
  const ref = await gh(`/git/ref/heads/${branch}`);
  if (ref.status === 404) {
    const main = await gh('/git/ref/heads/main');
    if (!main.ok) return json(502, { ok: false, error: `main ref ${main.status}` });
    const sha = (await main.json()).object.sha;
    const made = await gh('/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }) });
    if (!made.ok && made.status !== 422) return json(502, { ok: false, error: `create branch ${made.status}` });
  } else if (!ref.ok) {
    return json(502, { ok: false, error: `ref ${ref.status}` });
  }

  const bytes = new TextEncoder().encode(content);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  const put = await gh(`/contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({ message: `reply: ${sheet} (${kind})`, content: b64, branch }),
  });
  if (!put.ok) return json(502, { ok: false, error: `put ${put.status}` });
  // 呼び鈴（任意）: 記録を置いたら hub 当番が購読する PR にコメントを 1 つ書き、その場で起こす（中身は読まれない）。
  // 失敗しても答えは置けているので ok のまま返す（次の毎時の見回りが拾う）
  let bell = false;
  if (/^\d+$/.test(String(env.REPLY_BELL || ''))) {
    try { const c = await gh(`/issues/${env.REPLY_BELL}/comments`, { method: 'POST', body: JSON.stringify({ body: `呼び鈴: ${sheet}` }) }); bell = c.ok; } catch { bell = false; }
  }
  return json(200, { ok: true, path, branch, bell });
}

export const onRequest = () => json(405, { ok: false, error: 'POST only' });
