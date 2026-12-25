// setup.mjs — 立ち上げ（状態遷移のインタビュー）・配置（どの役がどこで動くか）・手元のサーバー（serve）。
//   auto.mjs から呼ぶ。単独では動かさない。依存ゼロ（Node 標準のみ）。
//
//   setup.json（<hub>/setup.json・立ち上げの答えと配置。人が答え、AI と setup が書く）
//     { answers: { use, leads, schedule, dashboard, receiver, secretary },
//       server: { host, port, allow: [IP…], sheets: <計画シートのフォルダ> },
//       places: [{ id, node, role, where, store, seen, max_gap_h?, keep?, account? }] }（account: 置き場所のアカウント。外部のドライブなど、どの人のものかを人が書く。How It Works の Where の表に出る）
//   seen（最後に書いた人と時刻の取り方）: git:<パス> / patrol / thread:<役割名> / file:<パス>（{ by, at } の JSON） / dir:<パス>（中の一番新しいファイル） / manual
//   keep: true の行は、答えを選び直しても setup が書き換えない（人や別の役が中身を決めた行）

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TPL = join(HERE, '../templates');
const HOUR = 3600 * 1000;
const ms = (t) => Date.parse(t);
const isList = Array.isArray;
// 英語の名前（v1.3.0・計画シート english_names_20261129）: 前の版の日本語の役名 → 英語名。人が書いた registry は書き換えず、同じ役とみなすだけ（足し直さない・最後の記録を拾う）
export const EN_NAMES = { '統括': 'lead', '資料作成': 'docs', '図ツール': 'diagram-tool', 'コード解読': 'code-map', '自律研究': 'auto-research', '説明者': 'explainer', 'hub 当番': 'hub-duty', 'RA 週次': 'ra-weekly', '運用の点検': 'ops-check', '統括の受け取り箱': 'inbox', '品質担当': 'qa' };
export const enOf = (role) => EN_NAMES[role] || ((/^(P\d+) 統括$/.exec(String(role || '')) || [])[1] ? `${/^(P\d+)/.exec(role)[1]} lead` : '');

export const LOCAL = '.local'; // <hub>/.local/ は手元だけのもの（受け取った答え・サーバーの印）。git に入れない
export const DEFAULT_SERVER = { host: '127.0.0.1', port: 8765, allow: [], sheets: '' };

export function loadFlow(file = join(TPL, 'setup_flow.json')) {
  const v = JSON.parse(readFileSync(file, 'utf8'));
  return { version: v.version || '', states: (v.states || []).map((s) => ({ ...s, options: s.options || [] })) };
}

export function loadSetup(dir) {
  const f = join(dir, 'setup.json'); const out = { exists: existsSync(f), answers: {}, server: { ...DEFAULT_SERVER }, places: [], errors: [] };
  if (!out.exists) return out;
  let v; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch { out.errors.push('setup.json: JSON として読めない'); return out; }
  out.answers = v && typeof v.answers === 'object' && v.answers ? { ...v.answers } : {};
  if (out.answers.wake === 'resume') out.answers.wake = 'send'; // v1.31 の「resume」は名前で送る形に作り替えた（v1.32.0）。上げた先の答えをそのまま引き継ぐ
  out.server = { ...DEFAULT_SERVER, ...(v.server || {}) };
  if (isList(v.explain_paths)) out.explain_paths = v.explain_paths.map(String); // 説明者の置き場（auto.mjs init が brief の聞かずにマージへ書く）。人が書く値で、setup は書き換えない
  if (isList(v.features_off)) out.features_off = v.features_off.map(String); // 「今は使わない」と人が選んだ機能（auto.mjs features --off）
  for (const p of isList(v.places) ? v.places : []) {
    if (!p || !/^[\w.-]+$/.test(String(p.id || ''))) { out.errors.push(`setup.json: places は { id, node, role, where, store, seen }: ${JSON.stringify(p).slice(0, 60)}`); continue; }
    if (p.seen && !/^(patrol|manual|(git|thread|file|dir):.+)$/.test(String(p.seen))) { out.errors.push(`setup.json: ${p.id} の seen は git:/patrol/thread:/file:/dir:/manual`); continue; }
    out.places.push({ ...p });
  }
  return out;
}

// 状態の when を満たすか（{ 状態: [選択肢…] } のすべて）
const holds = (s, a) => Object.entries(s.when || {}).every(([k, vs]) => vs.includes(a[k]));
export function activeStates(flow, answers) { return flow.states.filter((s) => holds(s, answers || {})); }
export function nextState(flow, answers) { return activeStates(flow, answers).find((s) => !(s.id in (answers || {}))) || null; }
// 答えを 1 つ入れる。誤りは文字列で返す。選び直すと、when を満たさなくなった状態の答えは消す
export function answer(flow, answers, key, value) {
  const s = flow.states.find((x) => x.id === key); if (!s) return { error: `状態「${key}」は無い（${flow.states.map((x) => x.id).join(' / ')}）` };
  if (s.type === 'text') { const t = String(value || '').trim(); if (!t || t.length > 60 || /[\r\n]/.test(t)) return { error: `${key} は 1 行（60 字まで）の文字` }; value = t; }
  else if (!s.options.some((o) => o.id === value)) return { error: `${key} の選択肢は ${s.options.map((o) => o.id).join(' / ')}` };
  const a = { ...answers, [key]: value };
  for (const x of flow.states) if (x.id in a && !holds(x, a)) delete a[x.id];
  return { answers: a };
}
// その場所で出す選択肢（only_if のファイルが無ければ出さない）
export function optionsFor(s, dir) { return (s.options || []).filter((o) => !o.only_if || (dir && existsSync(join(dir, o.only_if)))); }

// 0 いまを調べる: 既にある設定（v1.0 の operations.json・room.json・registry・delegation）から答えを先に埋める。
// 埋めるのは、まだ答えの無い状態だけ。返り値 { answers, notes: [引き継いだこと] }
export function detectAnswers(dir, flow, answers) {
  const a = { ...(answers || {}) }; const notes = []; const has = (f) => existsSync(join(dir, f));
  const put = (k, v, why) => { if (k in a || !flow.states.some((x) => x.id === k)) return; a[k] = v; notes.push(`${k} = ${v}（${why}）`); };
  if (has('operations.json') || has('registry.json')) put('use', 'auto', 'operations.json・registry.json がある');
  let room = {}; try { room = JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')); } catch { /* 無い */ }
  const pb = String(room.page_base || '');
  if (/^http:\/\/(127\.0\.0\.1|localhost)/.test(pb)) put('dashboard', 'local', `room.json の page_base が ${pb}`);
  else if (/^http:\/\//.test(pb)) put('dashboard', 'workstation', `room.json の page_base が ${pb}`);
  else if (/^https:\/\//.test(pb)) put('dashboard', 'cloud', 'room.json の page_base が https');
  if (room.reply_script) put('receiver', 'server', 'room.json に reply_script がある');
  if (has('registry.json')) {
    put('roles', 'keep', 'registry.json がある');
    try { const r = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')); const n = r.projects?.find((x) => x.code !== 'P0')?.name || r.projects?.[0]?.name; if (n) put('project', String(n).slice(0, 60), 'registry.json の最初のプロジェクト'); } catch { /* 読めない */ }
  }
  if (has('delegation.json')) put('preset', 'keep', 'delegation.json がある');
  return { answers: a, notes };
}
export function withDefaults(flow, answers) { let a = { ...answers }; for (let s = nextState(flow, a); s; s = nextState(flow, a)) a = { ...a, [s.id]: s.default }; return a; }

const WHERE = {
  leads: { 'claude-ai': 'claude.ai プロジェクト', local: 'この PC の Claude Code' },
  schedule: { 'claude-ai': 'claude.ai 定期実行', local: 'この PC の cron', manual: '手で回す' },
  secretary: { chat: 'Claude チャット', duet: 'Claude duet', file: '作業場所のファイル', none: '使わない' },
};
export function dashUrl(answers, server) {
  const s = { ...DEFAULT_SERVER, ...(server || {}) };
  if (answers.dashboard === 'local') return `http://127.0.0.1:${s.port}/room/`;
  if (answers.dashboard === 'workstation') return `http://${s.name || '<ワークステーション>'}:${s.port}/room/`;
  return '';
}
// 人が書いた URL は残す（2026-12-08 ワークステーション: 受け口の前に別の入口を置いていたのに、立ち上げが書き換えて外から開けない URL になった）。
//   書き換えてよいのは、空か、立ち上げが作る形（http://<この PC・ワークステーションの名前・仮の名前>:<port>/room/）だけ
export function setupLikeUrl(url, server) {
  const u = String(url || '').trim(); if (!u) return true;
  const s = { ...DEFAULT_SERVER, ...(server || {}) }; const hosts = ['127.0.0.1', 'localhost', '<ワークステーション>', s.name].filter(Boolean).map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^http://(?:${hosts.join('|')}):\\d+/room/?$`, 'i').test(u);
}
// 答えから配置の行を作る。keep の行と、答えから作らない id の行は、そのまま残す
export function placesFor(answers, server, dir, prev = []) {
  const a = answers || {}; if (a.use !== 'auto') return prev.filter((p) => p.keep);
  const L = `${dir}/${LOCAL}`; const rows = [];
  rows.push({ id: 'lead', node: 'lead', role: '各統括', where: WHERE.leads[a.leads] || '', store: 'このリポジトリ', seen: `git:${dir}/threads` });
  rows.push({ id: 'duty', node: 'duty', role: 'hub 当番', where: WHERE.schedule[a.schedule] || '', store: `${dir}/patrol.json`, seen: 'patrol', max_gap_h: a.schedule === 'manual' ? 0 : 3 });
  rows.push({ id: 'hub', node: 'hub', role: '台帳（カード・ステータス・mail）', where: 'このリポジトリ', store: `${dir}/`, seen: `git:${dir}` });
  const dash = { local: `この PC :${({ ...DEFAULT_SERVER, ...(server || {}) }).port}`, workstation: `WS ${({ ...DEFAULT_SERVER, ...(server || {}) }).name || ''}:${({ ...DEFAULT_SERVER, ...(server || {}) }).port}`, cloud: '非公開のホスト', file: 'HTML ファイル' }[a.dashboard] || '';
  const served = a.dashboard === 'local' || a.dashboard === 'workstation';
  rows.push({ id: 'dash', node: 'dash', role: 'ダッシュボード', where: dash, store: served ? 'auto.mjs serve が作る' : `${dir}/room.html`, seen: served ? `file:${L}/serve.json` : 'manual', max_gap_h: served ? 24 : 0 });
  const rep = a.receiver === 'server' ? (served ? { where: '同じサーバー', store: `${L}/replies/`, seen: `dir:${L}/replies` } : { where: 'ホストの関数', store: '受け口のブランチ', seen: 'manual' }) : { where: 'チャットに貼る', store: '—', seen: 'manual' };
  rows.push({ id: 'rep', node: 'rep', role: '回答の受け口', ...rep });
  if (a.secretary && a.secretary !== 'none') {
    rows.push({ id: 'sec', node: 'sec', role: '秘書', where: WHERE.secretary[a.secretary], store: '—（読むだけ）', seen: 'manual' });
    rows.push({ id: 'secb', node: 'secb', role: '台帳（秘書が読む）', where: 'hub 当番が書く', store: a.secretary === 'duet' ? 'Drive／secretary ブランチ' : a.secretary === 'file' ? `${dir}/secretary/台帳.md` : 'secretary ブランチ', seen: 'patrol' });
    if (a.secretary === 'file') rows.push({ id: 'secr', node: 'secr', role: '秘書から統括へ', where: '秘書がファイルを置き hub 当番が写す', store: `${dir}/secretary/to-hub/`, seen: 'manual' });
    if (a.secretary === 'duet') rows.push({ id: 'secr', node: 'secr', role: '秘書から統括へ', where: 'duet が書き写しの定期実行が拾う', store: 'Drive の to-hub', seen: 'manual' });
  } else rows.push({ id: 'sec', node: 'sec', role: '秘書', where: '使わない', store: '—', seen: 'manual' });
  const made = new Set(rows.map((r) => r.id));
  const keep = new Map(prev.filter((p) => p.keep || !made.has(p.id)).map((p) => [p.id, p]));
  return [...rows.map((r) => keep.get(r.id) || r), ...[...keep.values()].filter((p) => !made.has(p.id))];
}

// 最後に書いた人と時刻。ctx = { root, patrol, threads, now }
const git = (root, args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
function newest(d) {
  let best = 0; if (!existsSync(d)) return 0;
  for (const n of readdirSync(d)) { const p = join(d, n); const st = statSync(p); best = Math.max(best, st.isDirectory() ? newest(p) : st.mtimeMs); }
  return best;
}
export function placeStatus(rows, ctx) {
  const now = ctx.now || new Date().toISOString(); const root = ctx.root || git(ctx.dir || '.', ['rev-parse', '--show-toplevel']) || '.';
  return rows.map((p) => {
    let at = ''; let by = ''; const s = String(p.seen || 'manual');
    if (s === 'patrol') { at = ctx.patrol?.last_run || ''; by = 'hub 当番'; }
    else if (s.startsWith('git:')) { const [n, t] = git(root, ['log', '-1', '--format=%an%x09%cI', '--', s.slice(4)]).split('\t'); by = n || ''; at = t ? new Date(ms(t)).toISOString() : ''; }
    else if (s.startsWith('thread:')) { const k = s.slice(7); const t = (ctx.threads?.list || []).find((x) => x.role === k || enOf(x.role) === k); at = t?.updated || ''; by = t ? s.slice(7) : ''; }
    else if (s.startsWith('file:')) { try { const v = JSON.parse(readFileSync(join(root, s.slice(5)), 'utf8')); at = v.at || ''; by = v.by || ''; } catch { /* まだ無い */ } }
    else if (s.startsWith('dir:')) { const m = newest(join(root, s.slice(4))); at = m ? new Date(m).toISOString() : ''; }
    const gap = at && Number.isFinite(ms(at)) ? Math.floor((ms(now) - ms(at)) / HOUR) : null;
    let lapse = '';
    if (s !== 'manual' && !s.startsWith('dir:') && !at) lapse = 'まだ動いた記録が無い';
    else if (p.max_gap_h && gap !== null && gap > p.max_gap_h) lapse = `最後から ${gap} 時間（${p.max_gap_h} 時間の約束）`;
    if (p.id === 'dash' && /ワークステーション/.test(p.where || '') && !(ctx.server?.allow || []).length) lapse = lapse || 'server.allow が空（ほかの PC から開けない）';
    if (!p.where) lapse = lapse || 'どこで動くかが決まっていない（setup で答える）';
    return { ...p, at, by, gap, lapse };
  });
}
const short = (t) => (t ? String(t).slice(5, 16).replace('T', ' ').replace('-', '/') : '');
// Operation 図の箱に配置を書き込む（箱の 2 行目 = どこで・置き場所・最後に書いた人と時刻。止まりは ✗）
export function placeGraph(g, st) {
  const by = new Map((st || []).map((p) => [p.node, p]));
  const drop = new Set((g.nodes || []).filter((n) => n.props?.place_only && !by.has(n.id)).map((n) => n.id)); // 配置で使うときだけ出す箱（秘書から統括へ など）
  const end = (e) => String(e || '').split(':')[0];
  // 配置を書き込むときは、2 行目（どこで · 時刻）が入るよう図を横 1.5 倍・縦 1.2 倍に広げる（座標を書いた図なので、箱だけ大きくすると重なる）
  const grow = (n) => (by.size && Number.isFinite(n.x) ? { ...n, x: Math.round(n.x * 1.5), y: Math.round(n.y * 1.2), w: Math.round((n.w || 240) * 1.6), h: Math.round((n.h || 100) * 1.2) } : n);
  const meta = by.size && g.meta?.size ? { ...g.meta, size: { w: Math.round(g.meta.size.w * 1.5 + 40), h: Math.round(g.meta.size.h * 1.2 + 60) } } : g.meta;
  return { ...g, meta, edges: (g.edges || []).filter((e) => !drop.has(end(e.from)) && !drop.has(end(e.to))), nodes: (g.nodes || []).filter((n) => !drop.has(n.id)).map(grow).map((n) => {
    const p = by.get(n.id); if (!p) return n;
    const when = p.at ? `${p.by ? `${p.by} ` : ''}${short(p.at)}` : '';
    const sub = `${p.where}${p.at ? ` · ${short(p.at)}` : ''}`; // 図の 2 行目は 1 行だけ: どこで · 最後の時刻。置き場所・書いた人は右の説明（description）へ
    return { ...n, label: `${p.lapse ? '✗ ' : ''}${n.label}`, sublabel: p.where ? sub : n.sublabel, description: [p.role, `どこで: ${p.where}`, `置き場所: ${p.store}${p.account ? `（${p.account}）` : ''}`, when ? `最後: ${when}` : '', p.lapse ? `止まり: ${p.lapse}` : ''].filter(Boolean).join('\n') };
  }) };
}
export function placeText(st) {
  return `${st.map((p) => `${p.lapse ? '✗' : p.at ? '✓' : '・'} ${p.role}　${p.where}${p.store ? `　[${p.store}]` : ''}${p.at ? `　最後 ${p.by ? `${p.by} ` : ''}${short(p.at)}` : ''}${p.lapse ? `　${p.lapse}` : ''}`).join('\n')}\n`;
}

// 人がすること（答えごと）。ops = loadOps の結果（use=auto のとき）
export function todoText(answers, server, dir, ops, cronText) {
  const a = answers || {}; const s = { ...DEFAULT_SERVER, ...(server || {}) }; const L = ['## 人がすること'];
  const A = 'node .claude/skills/tazuna-auto/bin/auto.mjs';
  if (a.use !== 'auto') { L.push('- なし（道具は話しかけるだけで動く）'); return `${L.join('\n')}\n`; }
  if (a.leads === 'claude-ai') L.push(`- claude.ai でプロジェクトを作り、このリポジトリをつなぐ。貼る文は \`${A} bootstrap --dir ${dir}\` が出す`);
  else L.push(`- このリポジトリを Claude の**デスクトップアプリ**で開き「運用を立ち上げて」と言う（統括・子は役ごとにセッションを分ける。貼る文は \`${A} bootstrap --dir ${dir}\`）。**統括は端末（claude コマンド）で立てない**: 端末のセッションは子のスレッドを持てず、子の報告が統括に届かない。各セッションは最初に自分のセッションの名前をステータスの session_name に書く（宛先は名前。重ならない名前に・\`${A} names --dir ${dir}\` で点検）`, `- 止まったセッションの戻し方（スマホのリモートが切れたとき）: アプリでそのセッションを開き直し、リモート操作を入れ直す（\`claude --resume <id> --bg\` は動いている相手だと写しを作るだけなので使わない。手順は roles/project-lead.md「止まったセッションを戻す」）`);
  if (a.schedule === 'local') {
    L.push('- この PC（またはワークステーション）の定期実行に次を入れる（Windows はタスク スケジューラに同じコマンド）:', '```');
    for (const d of ops?.duties || []) L.push(`${String(d.cron).replace(/^CRON_TZ=\S+\s+/, '')} cd <このリポジトリ> && claude -p "${dir}/${d.prompt} を読んで、そのとおりに 1 回行う"   # ${d.role}（${cronText(d.cron)}）`);
    L.push('```');
  } else if (a.schedule === 'manual') L.push(`- 当番を回すとき: \`${A} duty --dir ${dir}\` → \`${A} room --dir ${dir}\`（止まりは ${A} ops で見る）`);
  else L.push('- 定期実行は bootstrap の貼る文で AI が作る');
  if (a.use === 'auto' && a.schedule === 'claude-ai') L.push('- 定期実行は**その役のスレッドに結び付けた続くセッション**で動かし、モデルは人がそのスレッドで 1 回切り替える（「モデルは Sonnet にして」）: hub 当番は Sonnet・毎時に起こし、重い仕事は偶数時だけ（奇数時は休みの回）、秘書の写しと token-collect は Haiku、運用の点検・週のリサーチ・週の見直しは Sonnet。受け取り箱（inbox）も Haiku。回のたびに新しいセッション（create_new_session_on_fire）は指定に関係なくプロジェクトのモデル（Opus）で動くので使わない。続くセッションは 1 時間より間をあけると読み直しの割引が切れるので、間引くときも毎時に起こして軽い回で終える（2026-12-16 トークン効率の研究: 毎回新しいセッションの定期実行は指定に関係なくプロジェクトのモデル（Opus）で動く。続くセッションは、起きる間隔が 1 時間を超えると読み直しの割引が切れて文脈の全部を書き直す）',
    `- トークンの集計: 毎日 1 回の定期実行「[Scheduled] P0 token-collect」（Haiku・新しいセッション・\`${dir}/ops/token-collect.md\`）が各セッションの料金と文脈を usage ブランチの claude.json に足し、ダッシュボードの Token に出す。週の見込みが brake_pct（既定 80%）を超えると全案件が「つかうな」になる。既定のトークン設定はだいじに（案件ごとにボタンで変える）。しきい値は room.json の usage（fat_tokens 200000・brake_pct 80・token_mode careful）`);
  if (a.dashboard === 'local') L.push(`- \`${A} serve --dir ${dir}\` を立てて ${dashUrl(a, s)} を開く（この PC だけ）`);
  if (a.dashboard === 'workstation') L.push(`- ワークステーションで \`${A} serve --dir ${dir} --host 0.0.0.0 --port ${s.port}\` を立てる`, `- ${dir}/setup.json の server.allow に開いてよい PC の IP を書く（空なら自分だけ）。server.name にワークステーションの名前を書くと URL が出る`, '- 社内の決まりで、その port を開けてよいかを先に確かめる（受け口に本人確認は無い。allow の IP だけが入れる）');
  if (['local', 'workstation'].includes(a.dashboard)) L.push(`- **サーバーはセッションの裏で立てない**（セッションが止まると落ちる）。\`${A} serve-autostart --dir ${dir}${a.receiver === 'server' ? '' : ''}\` がログオン時に起こすスクリプトを書き、登録の 1 行（Windows は schtasks、ほかは crontab の @reboot）を出す。人がその 1 行を 1 回回す。自前の受け口（serve/receiver.ps1 など）なら \`--replies\` で受け口の見張りも一緒に起こす。operations.json には時刻の無い常駐の役（\`"resident": true\`）として載せる`);
  if (a.dashboard === 'cloud') L.push(`- 配信のたびに \`${A} room --dir ${dir} --out <配る場所>/room/index.html\` を回し、ホストの入口を本人だけのログインで絞る`);
  if (a.dashboard === 'file') L.push(`- \`${A} room --dir ${dir}\` が書く ${dir}/room.html をブラウザで開く`);
  if (a.receiver === 'server' && a.dashboard === 'cloud') L.push('- ホストに受け口の関数（POST /api/reply → 受け口のブランチへ 1 件 1 ファイル）を置く');
  if (a.use === 'auto' && a.leads === 'claude-ai') L.push('- hub 当番と秘書の写しの定期実行は P0（運用のプロジェクト）に置く（定期実行も伝言も別のプロジェクトからは届かない）');
  if (a.use === 'auto' && ['send', 'resume'].includes(a.wake)) L.push(`- 起こし方は同じ PC のアプリのセッションへ名前で送る（呼び鈴の起動用 URL はクラウドだけ）: 各スレッドのステータス（\`${dir}/threads/<code>.json\`）の session_name にアプリのセッションの名前を書く。mail を置いた側が \`${A} ring open --dir ${dir}\` を回すと、使い捨ての \`claude --bg --model haiku "--allowedTools=SendMessage"\` が宛先の統括へ名前で送る（起動用 URL・鍵は要らない。\`--resume --bg\` は写しを作るだけで使わない）。ダッシュボードのボタンは手元のサーバーが押した時に担当へ名前で送る。自前の受け口なら AI ではない見張り \`${A} watch-replies --dir ${dir}\` を一緒に立てる。名前の重なりは \`${A} names --dir ${dir}\`、指示文は \`${A} e2e check --triggers <アプリの定期実行の指示文.json>\` で確かめる`);
  if (a.use === 'auto' && !['interval', 'resume', 'send'].includes(a.wake)) L.push(`- 起こし方は起動用 URL: 各プロジェクトに受け取り箱の定期実行「[Scheduled] <P> inbox」を 1 つ置き（リポジトリを付ける）、その API トークンを Default 環境の \`TAZUNA_FIRE_<P>\` に入れ、定期実行の id を \`<hub>/fire.json\` に書く。mail を置いた側が \`${A} ring open --dir ${dir}\` で起こす（鍵の無い所は朝夕の定期の回だけで拾う）。足したら \`${A} e2e check\` で確かめる`);
  if (a.use === 'auto' && a.wake === 'interval') L.push(`- 起こし方は定期の回だけ: 各プロジェクトの受け取り箱の定期実行が決まった間隔で \`${A} inbox <P> --dir ${dir}\` を読む（遅れは間隔ぶん）`);
  if (a.use === 'auto') L.push('- 確かめ: 試しのダッシュボードのカード（id が test- で始まる）をボタンで押して数分で担当スレッドに届くか、カードで答えてカードが「チャットで答えた」に畳まれるかを見る（ダッシュボードの How It Works → Operation の点検表）');
  if (a.receiver === 'server' && (a.dashboard === 'local' || a.dashboard === 'workstation')) L.push(`- 答えは ${dir}/${LOCAL}/replies/ に届く（当番は ${A} duty --dir ${dir} で拾う）。計画シートを同じサーバーで開くなら server.sheets にシートのフォルダを書く`);
  if (a.receiver === 'paste') L.push('- 計画シートは「回答をコピー」→ チャットに貼る');
  if (a.secretary === 'chat') L.push(`- Claude のチャットで秘書用のプロジェクトを作り GitHub をつなぐ。指示は templates/secretary/chat.md を貼る（読むのは secretary ブランチの最新コミットの説明文。${A} secretary が作る）`);
  if (a.secretary === 'file') L.push(`- 秘書の場所 \`${dir}/secretary/\`（to-hub/ と 台帳.md）を作る。hub 当番が \`${A} secretary --dir ${dir} --out ${dir}/secretary/台帳.md\` で台帳を書き、\`${A} tohub-copy --dir ${dir}\` で to-hub/ の伝言を mail へ写す。秘書には「台帳.md を読み、伝言は to-hub/ に 1 件 1 ファイル（1 行目に「宛先: P<番号>」）」と伝える。別の場所なら TAZUNA_SECRETARY_DIR`);
  if (a.secretary === 'duet') L.push('- Google ドライブに秘書用のフォルダと to-hub を作り、templates/secretary/copy.md の定期実行を足し、duet に templates/secretary/duet.md を貼る（duet の定期の確認は GitHub を読めない。Enterprise など duet が使えない環境では setup --answer secretary=chat）');
  return `${L.join('\n')}\n`;
}

// ---- 役・承認条件・常駐説明者（v1.2.0） ----
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// 登録の一覧: roles の答えから。cur（今の registry）があれば、無い役だけを最初のプロジェクトに足す（消さない）
export function registryFor(answers, cur) {
  const t = readJson(join(TPL, 'registry.json')); const pick0 = (t.choose[answers.roles] || []).flatMap((k) => t.sets[k]);
  const withP = (P) => pick0.map((x) => ({ ...x, role: x.role.replace('<P>', P), label: String(x.label || '').replace('<P>', P), code: x.code.replace('<P>', P) })); // 統括の名前に番号を入れる（2026-12-09: どの統括も「統括」で、名前の重なりとして検査が誤りにした）
  const name = answers.project || 'tazuna';
  if (cur && isList(cur.projects) && cur.projects.length) {
    const pr = cur.projects.find((x) => x.code !== 'P0') || cur.projects[0]; const P = pr.code || 'P1'; const pick = withP(P);
    const have = new Set((pr.threads || []).flatMap((x) => [x.role, x.label, enOf(x.role), x.code].filter(Boolean)));
    const all = new Set(cur.projects.flatMap((x) => (x.threads || []).map((y) => y.role))); // single: 全プロジェクトで 1 つの役（品質担当）。どこかにあれば足さない
    const add = pick.filter((x) => !(x.single && all.has(x.role))).map(({ single, ...x }) => x).filter((x) => !have.has(x.role) && !have.has(x.label) && !have.has(x.code) && !(/-00$/.test(x.code) && (have.has('lead') || have.has('統括'))));
    return { registry: add.length ? { ...cur, projects: cur.projects.map((x) => (x === pr ? { ...pr, threads: [...(pr.threads || []), ...add] } : x)) } : cur, added: add.map((x) => x.role) };
  }
  const threads = withP('P1').map(({ single, ...x }) => x);
  return { registry: { projects: [{ id: 'p1', code: 'P1', name, threads }] }, added: threads.map((x) => x.role) };
}
// 権限移譲の表: preset の答えから（秘書の件は秘書の答えで絞る）。<hub>・<sheets> を置き場所に
export function delegationFor(answers, dir, sheets, today) {
  const t = readJson(join(TPL, 'delegation.json')); const ids = t.presets[answers.preset] || [];
  const ok = (id) => Object.entries(t.only[id] || {}).every(([k, vs]) => vs.includes(answers[k]));
  const fill = (x) => String(x).replace(/<hub>/g, dir).replace(/<sheets>/g, sheets || 'docs/reviews');
  const items = t.items.filter((x) => ids.includes(x.id) && ok(x.id)).map((x) => ({ ...x, what: fill(x.what), check: fill(x.check), since: today, by: '人（立ち上げ）', ...(x.paths ? { paths: x.paths.map(fill) } : {}) }));
  const rules = [...new Set(items.map((x) => x.rule))].map((h) => ({ h, body: fill(t.rules[h] || '') }));
  return { delegation: { note: '人が AI に任せたこと（権限移譲）の正本。auto.mjs setup の承認条件の答えから作った。足す・止めるは人（この表を変える PR は人が承認）。rule は CLAUDE.md の見出し', items }, rules };
}
export const AUTO_START = '<!-- tazuna:auto:start（auto.mjs setup が書く。印の間は選び直しで置き換わる。変えたいことは印の外に書く） -->';
export const AUTO_END = '<!-- tazuna:auto:end -->';
const AUTO_RE = /<!-- tazuna:auto:start[^>]*-->\n?([\s\S]*?)<!-- tazuna:auto:end -->\n?/;
// どの立ち上げでも入れる、スレッドの書き方の決まり（任せごとではない。ダッシュボードに答え済みのカードが残らないため。2026-11-28）
export const THREAD_RULES = (dir) => [
  '### スレッドのステータスとカード',
  '',
  '- 承認条件の内（`delegation.json`・registry の `rules`・brief の `merge_without_asking`）は人に聞かない。説明者のレポートで後から確かめ、要れば手戻りで直す',
  `- それ以外は、判断カードとダッシュボードのカードの両方に出す。カードを出す回にカードを 1 件 \`${dir}/approvals/<id>.json\` へ足し、そのカードのファイルの \`card\` にチャットの判断カードの id を書く（ステータスには \`card\` を書かない。ステータスの人待ちは \`waiting\` にカードの id）。人はどちらで答えてもよい`,
  '- カードで答えたら、同じ回に `answered` と `answers`（`{ "ダッシュボードのカードの id": "選んだ答え" }`）を書き、hub 当番を起こす。ダッシュボードで答えた件が受け取り箱から届いたら、カードの `card` のカードを閉じ（選んだ答えで）、`answered` を書いて続ける。違う答えが 2 つ届いたら先に届いた方で進め、後の方に 1 行返す',
  `- 人がスレッドのカードや文字でダッシュボードのカードに答えたら、同じ回に自分のステータス \`${dir}/threads/<id>.json\` の \`answered\` へ**カードの id をそのまま**足し（別名・略称にしない）、\`updated\` を今日にする`,
  '- 今の人待ちを `waiting` に書くときはカードの id を入れる（例: 「継ぎ目をどう直すか（カード p1-c02-seam）」）。同じスレッドの古いカードは自動で畳まれる。待つものが無ければ `waiting` は空にする（3 日書き直さない人待ちは System Issues に出る）。**`waiting` に書いたカードが決まった・その PR がマージされたら、同じ回に `waiting` を空にする**（消し忘れても、ダッシュボードは決まった・マージ済みのカードを書いた人待ちを出さない）',
  '- カードは `node .claude/skills/tazuna-auto/bin/auto.mjs card-put <カード.json> --dir ' + dir + '` で出す（別のブランチの「カードだけの PR」を作ってマージまで。作業中のブランチに触らない）。カードだけ・mail だけ・ステータスだけの PR は、スレッドの決められたブランチとは別のブランチで出してよい。',
  '- **人に答えを求めない返事は問いで終わらせない**（スレッドの一覧が「入力待ち」になり、人が開いても何も無い）。聞くときは判断カード。返事の後に人を何も待っていないなら、ステータスの `waiting` を空にして `clear_at`（その時刻・ISO）を書く（ダッシュボードはそれより前の入力待ちを出さない）',
  '- 人を待つスレッドの一覧は hub 当番が毎時 `get_session` で読んで写す（`auto.mjs live-targets` → `live-session`）。各スレッドはステータスに `session`（自分のセッションの id）を書く。判断・許可で止まったスレッドと 20 分動きの無いスレッドが「何を押すか」つきで Action Required に出る。カードで聞く件はカードを足したスレッドがその場で配信する。許可で止まったスレッドは、統括が知らせを受けて受け取り箱へ 1 行送り、受け取り箱が `auto.mjs live-mark` で印を付けて配信する。12 時間止まると System Issues に出る',
  '- カードを足したら、マージの後にその場で配信する（hub 当番の配信を待たない）。カードの無いマージ待ち PR も Action Required に「PR のマージ待ち」として出るが、出し忘れない',
  '- 答えを受けて出す PR の題にはカードの id を書く',
  '- 役ごとの決まりは、プロジェクトの統括 `.claude/skills/tazuna-auto/roles/project-lead.md`・hub 当番と運用の点検 `' + dir + '/ops/*.md`・秘書 `.claude/skills/tazuna-auto/templates/secretary/duet.md` に書いてある。自分の役のファイルを最初に読む（ダッシュボードの ROLES に一覧）',
  `- 起動したら最初に \`node .claude/skills/tazuna-auto/bin/auto.mjs token-mode <自分の案件かスレッドの code> --dir ${dir}\` で今のトークン設定（ガンガン・だいじに・つかうな）を読み、そのとおりに動く（モデル・定期実行の間隔・まとめ方）。自分のセッション id（get_session）を自分のステータスの \`session\` に 1 回書く。文脈が 20 万トークンを超えたら、要点をステータスに書いて統括に新しいスレッドを頼む`,
  '- スレッドの作り直し: 役で固定のスレッド（統括・受け取り箱・hub 当番）は同じ名前で定期的に作り直し、引き継ぎは記憶と hub の書類だけにする（受け取り箱は Haiku・hub 当番は Sonnet）。案件ごとのスレッドは PR が 1 つ済んだら閉じ、次の作業は新しいスレッドで。続くセッションを起こす間隔は 55 分以内（読み直しの割引が 1 時間で切れる）。それより空くなら起きる回数を減らし、1 回に呼ぶ道具をまとめる。モデルは必ず指定する（空だと Opus）',
  '- 定期実行の名前は「[Scheduled] <プロジェクトの番号> <役の英語名>」にする（例「[Scheduled] P0 hub-duty」「[Scheduled] P0 secretary-copy」）。定期実行が立てたスレッドが、一覧でぱっと見で分かるように',
  '- 定期実行の続くスレッドの題名も同じ印「[Scheduled] <P> <役の英語名>」で始め、ステータスに `scheduled`（いつ起きるかの 1 行。例「7:40・18:40 JST」）を書く。ダッシュボードは「定期待ち」と出し、人の対応待ち（Action Required）に数えない',
  '',
];
export function claudeBlock(rules, dir) {
  return [`## tazuna の任せごと`, '', `人が AI に任せたことの正本は \`${dir}/delegation.json\`（ダッシュボードの Delegated に一覧が出る）。表に無いことは任せていない（人に聞く）。下の節は表の rule が指す決まりの中身。`, '', ...rules.flatMap((r) => [`### ${r.h}`, '', r.body, '']), ...THREAD_RULES(dir)].join('\n');
}
// 同じ節が 2 つ並ぶのを片づける（2026-12-08 ワークステーション: 名前の変わった前の版の節が消えずに残った）。
//   level の見出し（### など）で区切り、①同じ見出しが 2 つ ②本文がほぼ同じ（行の 6 割以上が共通）節が 2 つ、なら前の方を消す。
//   keep（今の版の見出し）に入る方を必ず残す。返り値 { text, removed: [見出し] }
export function dedupeSections(text, { level = 3, keep = [] } = {}) {
  const mark = '#'.repeat(level) + ' '; const lines = String(text || '').split('\n'); const parts = [{ head: '', body: [] }];
  for (const l of lines) { if (l.startsWith(mark)) parts.push({ head: l.slice(mark.length).trim(), body: [l] }); else if (/^#{1,6} /.test(l) && l.indexOf(' ') <= level) parts.push({ head: '', body: [l] }); else parts[parts.length - 1].body.push(l); }
  const sig = (p) => new Set(p.body.slice(1).map((x) => x.trim()).filter((x) => x.length > 8));
  const same = (a, b) => { const A = sig(a); const B = sig(b); if (!A.size || !B.size) return false; let n = 0; for (const x of A) if (B.has(x)) n++; return n / Math.min(A.size, B.size) >= 0.6; };
  const keepSet = new Set(keep); const drop = new Set();
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i].head || drop.has(i)) continue;
    for (let j = i + 1; j < parts.length; j++) {
      if (!parts[j].head || drop.has(j)) continue;
      if (parts[i].head === parts[j].head || same(parts[i], parts[j])) { const old = keepSet.has(parts[i].head) && !keepSet.has(parts[j].head) ? j : i; drop.add(old); if (old === i) break; }
    }
  }
  return { text: parts.filter((_, i) => !drop.has(i)).map((p) => p.body.join('\n')).join('\n'), removed: [...drop].map((i) => parts[i].head) };
}
export function withClaudeBlock(md, block) {
  const body = `${AUTO_START}\n${block}\n${AUTO_END}\n`;
  return AUTO_RE.test(md || '') ? md.replace(AUTO_RE, body) : `${md ? `${md.replace(/\n*$/, '\n\n')}` : ''}${body}`;
}

// 立ち上げの書き出し: setup.json（答え・配置）・room.json（受け口と URL）・.local/ の印・registry・delegation・CLAUDE.md の印の間
//   o = { dry: true なら書かずに変わるものだけ返す, prev: 前の答え, root: リポジトリの根, today }
//   返り値 { places, changes: [{ file, what }] }
export function writeSetup(dir, flow, cur, o = {}) {
  const answers = cur.answers; const server = cur.server; const prev = o.prev || {}; const changes = []; const dry = !!o.dry;
  const root = o.root || git(dir, ['rev-parse', '--show-toplevel']) || process.cwd(); const today = o.today || new Date().toISOString().slice(0, 10);
  const put = (f, text, what) => { let old = null; try { old = readFileSync(f, 'utf8'); } catch { /* 無い */ } if (old === text) return; changes.push({ file: relative(root, f) || f, what: old === null ? `作る（${what}）` : `書き直す（${what}）` }); if (!dry) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); } };
  const places = placesFor(answers, server, dir, cur.places);
  const body = { _comment: '立ち上げの答えと配置（auto.mjs setup が書く）。選び直しは auto.mjs setup --answer <状態>=<選択肢>。keep: true の行は setup が書き換えない', version: flow.version || '', answers, server, places, ...(cur.explain_paths ? { explain_paths: cur.explain_paths } : {}), ...(cur.features_off ? { features_off: cur.features_off } : {}) };
  put(join(dir, 'setup.json'), `${JSON.stringify(body, null, 2)}\n`, '答えと配置');
  if (answers.use === 'auto') {
    put(join(dir, LOCAL, '.gitignore'), '*\n', '手元だけのもの');
    const rf = join(dir, 'room.json'); let room = readJson(rf) || {};
    const served = answers.dashboard === 'local' || answers.dashboard === 'workstation';
    if (served || !room.title) { // 非公開のホスト・ファイルのときは、人が書いた room.json に触らない
      const was = JSON.stringify(room);
      if (served) { room.reply_script = answers.receiver === 'server' ? '/_reply/reply.js' : undefined; room.approve = answers.receiver === 'server'; if (setupLikeUrl(room.page_base, server)) room.page_base = dashUrl(answers, server); }
      if (!room.title) room.title = 'TAZUNA ダッシュボード';
      room.usage = { fat_tokens: 200000, brake_pct: 80, token_mode: 'careful', ...(room.usage || {}) }; // トークン設定の既定（計画シート token_budget_20261204）
      if (JSON.stringify(room) !== was) put(rf, `${JSON.stringify(room, null, 2)}\n`, `ダッシュボードの設定: ${['reply_script', 'approve', 'page_base', 'title', 'usage'].filter((k) => room[k] !== undefined).map((k) => `${k}=${room[k]}`).join('・')}`);
    }
    // 役: 無ければ作る。選び直したときだけ、無い役を足す（消さない）
    const regF = join(dir, 'registry.json'); const reg = readJson(regF);
    if (answers.roles && answers.roles !== 'keep' && (!reg || prev.roles !== answers.roles)) {
      const r = registryFor(answers, reg); if (r.added.length) put(regF, `${JSON.stringify(r.registry, null, 2)}\n`, `役 ${r.added.join('・')}`);
    }
    // 承認条件: 無ければ作る。選び直したときだけ作り直す
    const delF = join(dir, 'delegation.json');
    if (answers.preset && answers.preset !== 'keep' && (!existsSync(delF) || prev.preset !== answers.preset)) {
      const d = delegationFor(answers, dir, server.sheets, today);
      put(delF, `${JSON.stringify(d.delegation, null, 2)}\n`, `任せること ${d.delegation.items.length} 件（${answers.preset}）`);
      const cf = join(root, 'CLAUDE.md'); let md = ''; try { md = readFileSync(cf, 'utf8'); } catch { /* 無い */ }
      put(cf, withClaudeBlock(md, claudeBlock(d.rules, dir)), `印 tazuna:auto の間に決まり ${d.rules.length} 節`);
    }
    // スレッドの書き方: 承認条件を「今のまま」にした場所や、前の版で書いた印の間にも足す（無いときだけ。人が書いた印の外は触らない）
    const cf = join(root, 'CLAUDE.md'); let md = ''; try { md = readFileSync(cf, 'utf8'); } catch { /* 無い */ }
    if (!dry || !changes.some((c) => c.file.endsWith('CLAUDE.md'))) {
      const head = THREAD_RULES(dir)[0]; const want = THREAD_RULES(dir).join('\n');
      if (!md.includes(want)) {
        const m = AUTO_RE.exec(md);
        // 前の版の節があれば差し替える（印の間だけ）。無ければ印の間の終わりに足す。印が無ければ印ごと足す
        const fix = (blk) => (blk.includes(head) ? blk.replace(new RegExp(`${head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n[\\s\\S]*?(?=\n### |${AUTO_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`), `${want.replace(/\n+$/, '')}\n`) : blk.replace(AUTO_END, `${want}\n${AUTO_END}`));
        const next = m ? md.replace(AUTO_RE, fix) : withClaudeBlock(md, ['## tazuna の決まり', '', ...THREAD_RULES(dir)].join('\n'));
        put(cf, next, '印 tazuna:auto の間にスレッドの書き方');
      }
      // 印の間で同じ節が 2 つ並んでいたら前の版の方を消す（印の外は触らない）
      let now = md; try { now = dry ? md : readFileSync(cf, 'utf8'); } catch { /* 無い */ }
      const m2 = AUTO_RE.exec(now);
      if (m2) {
        let heads = []; try { const d = readJson(join(dir, 'delegation.json')); heads = (d?.items || []).map((x) => x.rule).filter(Boolean); } catch { /* 無い */ }
        const dd = dedupeSections(m2[1], { keep: [THREAD_RULES(dir)[0].replace(/^### /, ''), ...heads] });
        if (dd.removed.length) put(cf, now.replace(m2[1], () => dd.text), `印 tazuna:auto の間の前の版の節 ${dd.removed.length} 件を消す（${dd.removed.join('・')}）`);
      }
    }
  }
  return { places, changes };
}

// 立ち上げの画面（文字）: 進み具合と、次の問い
export function setupText(flow, cur, env, dir, notes = []) {
  const a = cur.answers || {}; const nx = nextState(flow, a); const L = [];
  L.push(`# tazuna の立ち上げ（${env || ''}）`, '');
  if (notes.length) L.push('## 0 いまを調べる（既にある設定から引き継いだ答え。選び直しは --answer）', ...notes.map((x) => `  ・${x}`), '');
  for (const s of flow.states) {
    const on = holds(s, a); const v = a[s.id]; const o = s.type === 'text' ? (v ? { label: v } : null) : s.options.find((x) => x.id === v);
    L.push(`${!on ? '・' : v ? '✓' : s === nx ? '→' : '○'} ${s.no} ${s.title}${on && o ? `: ${o.label}` : !on ? '（この使い方では聞かない）' : ''}`);
  }
  L.push('');
  if (!nx) { L.push('全部答えた。書き出す → 確かめる は setup --write（答えると自動で回る。--preview で変わるものだけを見る）'); return `${L.join('\n')}\n`; }
  L.push(`## ${nx.no} ${nx.title}: ${nx.ask}${nx.since ? `（${nx.since} で足した問い）` : ''}`);
  if (nx.type === 'text') L.push(`  文字で答える。Enter は「${nx.default}」　（--answer ${nx.id}=<文字>）`);
  else optionsFor(nx, dir).forEach((o, i) => L.push(`  ${i + 1}. ${o.label}${o.id === nx.default ? ' ★推奨' : ''}　— ${o.note || ''}　（--answer ${nx.id}=${o.id}）`));
  return `${L.join('\n')}\n`;
}

// ---- 手元のサーバー: ダッシュボード・計画シート・受け口 ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.md': 'text/plain; charset=utf-8', '.stl': 'model/stl' };
const localIp = (ip) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
export function allowed(ip, allow) { const v = String(ip || '').replace(/^::ffff:/, ''); return localIp(ip) || (allow || []).some((a) => a === v || a === ip); }
// 受け取った答えの置き場所の名前（<sheet>/<YYYYMMDDTHHMMSSZ>_<kind>.md）。sheet・kind は安全な文字だけ
export function replyPath(sheet, kind, now = new Date()) {
  const s = String(sheet || '').replace(/[^\w.-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'reply';
  const k = String(kind || 'reply').replace(/[^\w-]/g, '').slice(0, 20) || 'reply';
  const t = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${s}/${t}_${k}.md`;
}
const inside = (base, p) => { const r = relative(base, p); return r && !r.startsWith('..') && !r.includes(`..${sep}`); };
// o = { dir, root, host, port, build(outFile) → 作り直す関数, log }
export function serve(o) {
  const dir = resolve(o.dir); const cur = loadSetup(o.dir); const server = { ...cur.server, ...(o.server || {}) };
  const local = join(dir, LOCAL); const site = join(local, 'site'); const replies = join(local, 'replies');
  mkdirSync(site, { recursive: true }); mkdirSync(replies, { recursive: true });
  if (!existsSync(join(local, '.gitignore'))) writeFileSync(join(local, '.gitignore'), '*\n');
  const sheets = server.sheets ? resolve(o.root || '.', server.sheets) : '';
  const replyJs = readFileSync(join(TPL, 'reply.js'));
  let built = 0;
  const rebuild = () => { if (Date.now() - built < 60 * 1000) return; built = Date.now(); try { o.build(join(site, 'room', 'index.html')); let was = {}; try { was = JSON.parse(readFileSync(join(local, 'serve.json'), 'utf8')); } catch { /* 初回 */ } writeFileSync(join(local, 'serve.json'), `${JSON.stringify({ ...was, by: 'serve', at: new Date().toISOString(), url: dashUrl(cur.answers, server) || `http://${server.host}:${server.port}/room/` })}\n`); } catch (e) { (o.log || console.error)(`ダッシュボードを作れなかった: ${e.message}`); } };
  // auto: 計画シート・ダッシュボードはページのコピーも送る形（data-auto）。説明ページ・資料・レポートは部品が自分で送るので素の形
  const inject = (html, auto = true) => (cur.answers.receiver === 'server' && !/\/_reply\/reply\.js/.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `<script src="/_reply/reply.js"${auto ? ' data-auto' : ''}></script></body>`) : html);
  const pages = servePages(o.root || '.', cur, server);
  const send = (res, code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body); };
  const file = (res, base, rel, html, auto = true) => {
    const p = normalize(join(base, decodeURIComponent(rel || '') || 'index.html'));
    const f = existsSync(p) && statSync(p).isDirectory() ? join(p, 'index.html') : p;
    if (!(f === base || inside(base, f)) || !existsSync(f)) return send(res, 404, 'text/plain; charset=utf-8', '無い');
    const t = TYPES[extname(f).toLowerCase()] || 'application/octet-stream';
    return send(res, 200, t, t.startsWith('text/html') && html ? inject(readFileSync(f, 'utf8'), auto) : readFileSync(f));
  };
  const srv = createServer((req, res) => {
    if (!allowed(req.socket.remoteAddress, server.allow)) return send(res, 403, 'text/plain; charset=utf-8', 'この PC からは開けない（setup.json の server.allow）');
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    if (req.method === 'POST' && p === '/api/reply') {
      if (cur.answers.receiver !== 'server') return send(res, 404, 'application/json', '{"ok":false,"error":"受け口は切ってある"}');
      let buf = ''; let big = false;
      req.on('data', (c) => { buf += c; if (buf.length > 512 * 1024) { big = true; req.destroy(); } });
      req.on('end', () => {
        if (big) return;
        let v; try { v = JSON.parse(buf); } catch { return send(res, 400, 'application/json', '{"ok":false,"error":"json"}'); }
        if (!v || !String(v.text || '').trim()) return send(res, 400, 'application/json', '{"ok":false,"error":"empty"}');
        const rel = replyPath(v.sheet, v.kind); const f = join(replies, rel); mkdirSync(dirname(f), { recursive: true });
        const fm = ['---', `sheet: ${rel.split('/')[0]}`, `kind: ${rel.split('_').pop().replace(/\.md$/, '')}`, `page: ${JSON.stringify(String(v.page || '').slice(0, 300))}`, `received: ${new Date().toISOString()}`, `from: ${String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')}`, '---', ''].join('\n');
        writeFileSync(f, `${fm}${String(v.text)}\n`);
        // 承認ボタン: この PC（と server.allow の PC）からの押下はその場でカードを decided にする（受け口が本人の PC だけなので署名は要らない）
        if (!rel.startsWith('approvals/') && o.onRecord) { try { o.onRecord(`${LOCAL}/replies/${rel}`); } catch { /* 見張り（watch-replies）が拾い直す */ } }
        let decided; if (rel.startsWith('approvals/') && o.onApproval) { try { decided = o.onApproval(String(v.text), `${LOCAL}/replies/${rel}`); } catch (e) { decided = { ok: false, error: e.message }; } }
        return send(res, 200, 'application/json', JSON.stringify({ ok: true, path: `${LOCAL}/replies/${rel}`, ...(decided ? { decided } : {}) }));
      });
      return undefined;
    }
    if (req.method === 'POST' && p === '/api/env' && o.onEnv) { // 「この環境」のボタン。この PC の画面からだけ（ほかのサイトのページから押させない）: JSON だけ・Origin が同じホスト
      let from = ''; try { from = new URL(String(req.headers.origin || '')).host; } catch { /* 無い */ }
      if (from !== req.headers.host || !/^application\/json/.test(String(req.headers['content-type'] || ''))) return send(res, 403, 'application/json', '{"ok":false,"error":"この画面からだけ押せる"}');
      let buf = ''; req.on('data', (c) => { buf += c; if (buf.length > 4096) req.destroy(); });
      req.on('end', () => { let v; try { v = JSON.parse(buf); } catch { return send(res, 400, 'application/json', '{"ok":false,"error":"json"}'); } return o.onEnv(v).then((r) => { built = 0; Object.assign(cur, loadSetup(o.dir)); send(res, 200, 'application/json', JSON.stringify(r)); }); });
      return undefined;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'GET か POST /api/reply だけ');
    if (p === '/' || p === '') { res.writeHead(302, { location: '/room/' }); return res.end(); }
    if (p === '/_reply/reply.js') return send(res, 200, TYPES['.js'], replyJs);
    if (p.startsWith('/room/')) { rebuild(); return file(res, join(site, 'room'), p.slice(6), true); }
    if (p.startsWith('/sheets/') && sheets) return file(res, sheets, p.slice(8), true);
    for (const g of pages) if (p.startsWith(g.url)) { let rest = p.slice(g.url.length); if (g.sub) { const [id, ...r] = rest.split('/'); rest = [id, g.sub, ...r].join('/'); } return file(res, g.dir, rest, true, false); }
    return send(res, 404, 'text/plain; charset=utf-8', '無い');
  });
  srv.listen(Number(o.port === undefined || o.port === '' || o.port === null ? server.port : o.port), o.host || server.host);
  return srv;
}

// 手元のサーバーが配る説明ページ・資料・レポート（2026-12-12 別 PC の報告: 手元の受け口はダッシュボードと計画シートにしか送り先を入れず、説明ページ・資料の「AI に送る」がコピーになっていた）
//   server.pages があればそれ（[{ url: "/pub/explain/", dir: "<フォルダ>", sub: "<id の下の層>" }]）。無ければ説明者の置き場（explain_paths の 1 つ目）の親から決める:
//   <親>/explain/interactive → /pub/explain/ ・ <親>/talks/<id>/interactive → /pub/talks/<id>/ ・ <親>/reports/<id>/interactive → /pub/reports/<id>/
export function servePages(root, cur, server = {}) {
  if (isList(server.pages)) return server.pages.filter((g) => g && g.url && g.dir).map((g) => ({ url: String(g.url).replace(/\/*$/, '/'), dir: resolve(root, String(g.dir)), ...(g.sub ? { sub: String(g.sub) } : {}) }));
  const first = String(((cur && cur.explain_paths) || [])[0] || 'docs/explain/**');
  const base = first.replace(/\/?explain\/.*$/, '').replace(/\/\*\*$/, '') || '.';
  return [{ url: '/pub/explain/', dir: resolve(root, base, 'explain', 'interactive') }, { url: '/pub/talks/', dir: resolve(root, base, 'talks'), sub: 'interactive' }, { url: '/pub/reports/', dir: resolve(root, base, 'reports'), sub: 'interactive' }]
    .filter((g) => existsSync(g.dir));
}

// 受け取った答え（<hub>/.local/replies/）を、受け口のブランチと同じ形の一覧にする（duty が読む）
export function localReplies(dir, base0) {
  const base = base0 || join(dir, LOCAL, 'replies'); const out = [];
  const walk = (d) => { if (!existsSync(d)) return; for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else out.push({ path: relative(base, p).split(sep).join('/') }); } };
  walk(base);
  return out.filter((x) => /\/\d{8}T\d{6}Z_[^/]+$/.test(x.path));
}
