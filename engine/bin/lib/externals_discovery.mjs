// externals_discovery.mjs — リポジトリ内の証拠から「外部サービスとの関係」の候補を挙げる
// （GRAPH_CONTRACT.md §36）。純粋な関数の集まりで、DOM にもネットワークにも触れない
// （検査は verification/externals_discovery.test.mjs）。
//
// ⚠ このモジュールが**やらないこと**を先に書く。境界を誤ると出力が信用できなくなる:
//   ① インターネットを見に行かない。§12.4「外部通信ゼロ」はツール全体の不変条件で、
//      ここも例外ではない。分かるのは「リポジトリに書いてあること」だけ。
//   ② 関係を**確定しない**。返すのは候補と証拠（ファイル名・行番号・原文の断片）で、
//      どれを採ってどの関係にするかは人が決める（§22 の面談が見せて選ばせる）。
//   ③ 名前を発見するのが主目的ではない。難しいのは「使っている」と「言及しただけ」の
//      区別で、そこを証拠の種類で分けるのがこのモジュールの仕事。
//
// 設計の根拠（ある実リポジトリでの実測・2026-09-21）:
//   - URL のホストを数えるだけでは**ノイズが桁で勝つ**。上位は registry.npmjs.org 506 件
//     （package-lock.json）・w3.org 105 件（SVG の xmlns）で、どちらも「外部サービスとの
//     関係」ではない。一方で本物の配信先 note.com は 22 件、booth.pm は 5 件しかない。
//     だから**出現数は信用しない**——証拠の種類で重みを付ける。
//   - URL が 1 件も無いサービスが実在する。pixiv は 6 ファイル・TikTok は 14 ファイルに
//     名前が出るが URL はゼロ。URL 抽出だけの実装ではこの 2 つが**丸ごと落ちる**。
//   - 逆に、最も確実な証拠は CI の設定だった。`secrets.QIITA_TOKEN` は「Qiita を本当に
//     叩いている」ことの機械可読な証拠で、引用とは絶対に混ざらない。

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname, basename } from 'node:path';

// 1 ファイルから読む上限。巨大な生成物で時間を食わないため（extract.mjs の readTextHead と同じ考え）。
const READ_MAX = 512 * 1024;

// 走査対象にしない拡張子（画像・バイナリ・フォント）。テキストとして開いても意味が無い。
const SKIP_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tif', '.tiff',
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.mp3', '.mp4', '.mov', '.wav', '.webm',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.so', '.dylib', '.dll', '.exe', '.pyc',
]);

// 証拠の種類 → 重み。数値そのものに意味はなく、**順序**が意味を持つ。
// ci-secret が最強なのは「引用でそんなものは書かない」から。doc-url が弱いのは
// 引用と依存が同じ見た目になるから。
export const EVIDENCE_WEIGHT = {
  'ci-secret': 100,   // .github/workflows の secrets.X — 本当に叩いている
  'ci-action': 90,    // uses: owner/action@ — CI が呼んでいる
  'manifest-dep': 70, // 依存マニフェスト／ロックファイル（登録所 1 件に畳む）
  'config-url': 50,   // 設定・スクリプト中の URL — 動作に関わる**かもしれない**
  'doc-url': 30,      // 文書の中の URL — 引用かもしれない
  'prose-name': 10,   // 名前が出てくるだけ — 人に聞くしかない
};
// 「高」の線を CI と依存マニフェストの手前に引く。ここが**機械が単独で断言してよい範囲**の境界。
//
// ⚠ 最初は config-url も 70（高）に置いていたが、実測で誤りと分かったので下げた。
//   ある利用側の `docs_kb/meta/topics.yaml` は「リサーチ元の URL の一覧」という
//   純粋なデータなのに、拡張子が .yaml なので『設定ファイル』に分類され、そこに並ぶ
//   `codezine.jp` `forbesjapan.com` `mit.edu` `technologyreview.com` が軒並み
//   「確度 高・depends」として挙がってしまった。**引用元が依存に化ける**のは、この道具が
//   一番やってはいけない間違いで、そうなると一覧そのものが信用されなくなる。
//   設定の形をしたファイルに URL があること自体は、依存の証拠としては弱い。
export const CONFIDENCE_OF = (w) => (w >= 70 ? 'high' : w >= 30 ? 'medium' : 'low');

// §36.2 の関係語彙。図の矢印の意味であり、ここを曖昧にすると図が「線が引いてあるだけ」になる。
// 矢印は必ず「このリポジトリ → 外部」の向きに引くので、語は**その向きで読んで正しい**もの
// にする。最初 hosts / sells にしていたが、図の上では『このリポジトリが Cloudflare をホストする』
// 『このリポジトリが BOOTH を売る』と読めてしまい意味が逆になる。図に出る語の向きは、図が伝わるか
// どうかそのものなので直した。
export const EXTERNAL_RELS = ['publishes', 'depends', 'hostedOn', 'sellsOn', 'cites'];

// ─── ファイルの種別 ─────────────────────────────────────────────────────
// 「どこに書いてあるか」が証拠の強さを決めるので、種別の判定は発見そのものと同じくらい重要。
export function fileKindOf(relPath, catalog) {
  const base = basename(relPath);
  if ((catalog?.lockfiles || []).includes(base)) return 'lockfile';
  if (/^\.github\/workflows\//.test(relPath)) return 'ci';
  if (/(^|\/)(Dockerfile|Makefile|\.env(\.[\w-]+)?)$/.test(relPath)) return 'config';
  const ext = extname(relPath).toLowerCase();
  if (['.md', '.markdown', '.txt', '.rst', '.adoc'].includes(ext)) return 'doc';
  if (['.yml', '.yaml', '.json', '.toml', '.ini', '.cfg', '.conf',
    '.sh', '.bash', '.zsh', '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.rb', '.go', '.rs'].includes(ext)) return 'config';
  return 'other';
}

// §36.13 このファイルは「名前を並べる依存マニフェスト」か。ファイル名だけで判定する
// （パスは見ない＝どのプロジェクトのどの階層に置かれていても効く）。同じ名前に複数の
// 登録所を宣言できるよう配列で返す。
export function matchingDepManifests(relPath, catalog) {
  const base = basename(relPath);
  return (catalog?.depManifests || []).filter(m => m && m.file === base && m.service && m.dep);
}

// ─── ホストの正規化と照合 ───────────────────────────────────────────────
export function normalizeHost(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
}
// カタログの hosts は「そのホスト自身」か「その配下のサブドメイン」に当てる。
// pages.dev のようにサービス全体を表すサフィックスがあるので、後方一致も見る。
export function serviceForHost(host, catalog) {
  const h = normalizeHost(host);
  if (!h) return null;
  for (const s of catalog.services || []) {
    for (const cand of s.hosts || []) {
      const c = normalizeHost(cand);
      if (h === c || h.endsWith('.' + c)) return s;
    }
  }
  return null;
}
// RFC 6761/2606 が「実在しないことを保証する」ために予約した TLD。テストのフィクスチャは
// ここを使うのが作法なので、個別のホスト名を列挙するのではなく TLD ごと無視する
// （実測: `example.test` だけを列挙していたら `elsewhere.test` と `pub.test` が漏れた）。
const RESERVED_TLDS = ['test', 'invalid', 'example', 'localhost', 'local'];

export function isIgnoredHost(host, catalog) {
  const h = normalizeHost(host);
  if (RESERVED_TLDS.some(t => h === t || h.endsWith('.' + t))) return true;
  return (catalog.ignoreHosts || []).some(x => {
    const c = normalizeHost(x);
    return h === c || h.endsWith('.' + c);
  });
}

// 別名（散文に出る名前）の照合。英字の別名は**語の途中に埋もれた一致を捨てる**
// ——"note" が "notebook" に当たると、note.com への言及が実体の無い数に化ける。
// 日本語の別名には語境界が無いので、その場合は素直に部分一致にする。
export function matchesAlias(text, alias) {
  const a = String(alias || '').toLowerCase();
  if (!a) return false;
  const t = String(text || '').toLowerCase();
  if (!/^[\x20-\x7e]+$/.test(a)) return t.includes(a);   // 非 ASCII（日本語など）
  let from = 0;
  for (;;) {
    const i = t.indexOf(a, from);
    if (i === -1) return false;
    const before = i === 0 ? '' : t[i - 1];
    const after = t[i + a.length] || '';
    const wordish = ch => ch !== '' && /[a-z0-9_]/.test(ch);
    if (!wordish(before) && !wordish(after)) return true;
    from = i + 1;
  }
}

// ─── 走査 ───────────────────────────────────────────────────────────────
// skip(name, rel, isDir) は bootstrap.mjs / extract.mjs と同じ規約。除外されたファイルは
// **名前すら結果に出さない**（§13/§27: 非公開リポジトリの構造を漏らさない）。
export function listFiles(root, skip, limit = 20000) {
  const out = [];
  const walk = (abs, rel) => {
    if (out.length >= limit) return;
    let entries;
    try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip && skip(e.name, r, e.isDirectory())) continue;
      if (e.isDirectory()) walk(join(abs, e.name), r);
      else if (!SKIP_EXTS.has(extname(e.name).toLowerCase())) out.push(r);
    }
  };
  walk(root, '');
  return out;
}

function readHead(abs) {
  try {
    if (statSync(abs).size > READ_MAX) return readFileSync(abs, 'utf8').slice(0, READ_MAX);
    return readFileSync(abs, 'utf8');
  } catch { return ''; }
}

// ホストらしい形だけを拾う。以前は `[A-Za-z0-9.-]+` だったため、本文中の `<https://...>`
// のような「URL の書き方の説明」から `.` を取り出して候補に立ててしまっていた（実測で
// `.` という名前の候補が 1 件できた）。ラベルが 2 つ以上あり、TLD が英字 2 文字以上、を要求する。
const URL_RE = /https?:\/\/((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,})/g;
const SECRET_RE = /secrets\.([A-Z][A-Z0-9_]*)/g;
const USES_RE = /^\s*-?\s*uses:\s*([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/;

// トークン名 → サービス。`CF_LIFE_VIEWER_API_TOKEN` のようにプロジェクト固有の語が
// 挟まるので、**前方一致**で見る（カタログの tokens は接頭辞として書く）。
function serviceForToken(token, catalog) {
  const t = String(token || '').toUpperCase();
  let best = null;
  for (const s of catalog.services || []) {
    for (const p of s.tokens || []) {
      if (t.startsWith(p) && (!best || p.length > best.prefix.length)) best = { service: s, prefix: p };
    }
  }
  return best ? best.service : null;
}
function serviceForActionOwner(owner, catalog) {
  const o = String(owner || '').toLowerCase();
  return (catalog.services || []).find(s => (s.actionOwners || []).some(x => String(x).toLowerCase() === o)) || null;
}

// 不明なホストを 1 つの候補にまとめるためのキー。登録ドメインの正確な判定には公開接尾辞
// リストが要るが、ここは「人に見せる候補をまとめる」用途なので末尾 2 ラベルで十分
// （co.jp のような 2 段 TLD だけ 3 ラベルにする）。
const TWO_LEVEL_TLDS = new Set(['co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'co.uk', 'com.au', 'com.br', 'co.kr']);
export function registrableKey(host) {
  const h = normalizeHost(host).split('.');
  if (h.length <= 2) return h.join('.');
  const last2 = h.slice(-2).join('.');
  return TWO_LEVEL_TLDS.has(last2) ? h.slice(-3).join('.') : last2;
}

/**
 * 候補を挙げる。
 * @param {object} o
 * @param {string} o.root          走査の起点（リポジトリ直下）
 * @param {function} [o.skip]      bootstrap/extract と同じ除外判定
 * @param {object} o.catalog       service_catalog.json の中身
 * @param {string[]} [o.knownOrigins] 既に rules.externals が宣言している baseUrl の一覧。
 *                                 ここに当たるホストは「もうモデル化済み」として候補から外す
 *                                 （同じ配信先が二重に箱になるのを防ぐ）。
 * @param {string[]} [o.files]     走査するファイルの相対パス（省略時は listFiles で集める）
 */
export function discoverExternals({ root, skip, catalog, knownOrigins = [], files = null }) {
  const knownHosts = new Set();
  for (const u of knownOrigins) {
    try { knownHosts.add(normalizeHost(new URL(u).hostname)); } catch { /* baseUrl でなければ無視 */ }
  }
  const fileList = files || listFiles(root, skip);

  // key -> candidate
  const cands = new Map();
  const stats = { filesScanned: 0, urlsSeen: 0, ignoredHostHits: 0, knownOriginHits: 0, lockfileUrls: 0 };

  const add = (key, { name, service, host, kind, file, line, text }) => {
    let c = cands.get(key);
    if (!c) {
      c = { key, name, service: service ? service.key : null, hosts: new Set(), evidence: [], alreadyModeled: false };
      cands.set(key, c);
    }
    if (host) c.hosts.add(normalizeHost(host));
    // 同じ種類・同じファイルの証拠は 1 件にまとめる（同一ファイルに 200 個 URL があっても
    // 人が見るのは「このファイルに出てくる」という事実なので）。
    if (!c.evidence.some(e => e.kind === kind && e.file === file)) {
      c.evidence.push({ kind, file, line, text: String(text || '').trim().slice(0, 120) });
    }
    return c;
  };

  for (const rel of fileList) {
    const abs = join(root, rel);
    const text = readHead(abs);
    if (!text) continue;
    stats.filesScanned++;
    const kindOfFile = fileKindOf(rel, catalog);
    const lines = text.split('\n');

    // ⓞ URL を 1 つも書かない依存マニフェスト（§36.13）。ファイル名で登録所を特定する。
    //
    // ⚠ 実測 2026-09-25: ある利用側の `tools/tool_x/requirements.txt` は capytaine / numpy /
    //   scipy / numba を固定しているのに、PyPI は候補にすら挙がらなかった。③ のロックファイル
    //   経路が拾うのは「ロックファイル中の**登録所の URL**」で、requirements.txt は名前の列＝
    //   URL が 1 行も無いため、URL を数える経路では**永久に**見つからない。
    //   「URL が無い＝外部との関係が無い」ではない、というのがこの経路の存在理由。
    //
    // 名前の側は一切解釈しない。依存パッケージ名は**第三者の名前の塊**なので（③④ が
    // ロックファイルを避けているのと同じ理由）、そこから別のサービスを推測してはいけない。
    // dep に当たる行を必須にするのは、依存が空の manifest（雛形だけの pyproject.toml など）で
    // 依存をでっち上げないため。
    for (const m of matchingDepManifests(rel, catalog)) {
      const svc = (catalog.services || []).find(s => s.key === m.service);
      if (!svc) continue;   // カタログに無い登録所は当て推量しない
      let re;
      try { re = new RegExp(m.dep); } catch { continue; }   // 壊れた正規表現で走査全体を落とさない
      const hitIdx = lines.findIndex(l => re.test(l));
      if (hitIdx < 0) continue;
      stats.depManifests = (stats.depManifests || 0) + 1;
      add(svc.key, {
        name: svc.name, service: svc, kind: 'manifest-dep', file: rel, line: hitIdx + 1,
        text: `${lines[hitIdx].trim()}（依存マニフェスト ${m.file}）`,
      });
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // ① CI の secrets — 最強の証拠。**CI のファイルに限る**。`secrets.X` は CI の式の
      //    書き方であって、それ以外の場所に出てきたらただの散文（実測: このモジュール自身の
      //    コメントに書いた `secrets.QIITA_TOKEN` と、検査ファイルの中の同種の記述が、
      //    Qiita と Cloudflare の「最強の証拠」として挙がってしまった。ツール自身のソースが
      //    そのプロジェクトの外部依存の証拠になる、というのは明らかに誤り）。
      if (kindOfFile === 'ci') {
        for (const m of line.matchAll(SECRET_RE)) {
          const svc = serviceForToken(m[1], catalog);
          if (!svc) continue;   // 正体の分からないトークンは候補にしない（GITHUB_TOKEN 以外の謎の名前で候補を濁らせない）
          add(svc.key, { name: svc.name, service: svc, kind: 'ci-secret', file: rel, line: i + 1, text: line });
        }
      }
      // ② CI が呼んでいる action
      if (kindOfFile === 'ci') {
        const u = USES_RE.exec(line);
        if (u) {
          const svc = serviceForActionOwner(u[1], catalog);
          if (svc) add(svc.key, { name: svc.name, service: svc, kind: 'ci-action', file: rel, line: i + 1, text: line });
        }
      }
      // ③ URL
      for (const m of line.matchAll(URL_RE)) {
        stats.urlsSeen++;
        const host = normalizeHost(m[1]);
        if (isIgnoredHost(host, catalog)) { stats.ignoredHostHits++; continue; }
        if (knownHosts.has(host) || [...knownHosts].some(k => host.endsWith('.' + k))) { stats.knownOriginHits++; continue; }
        const svc = serviceForHost(host, catalog);
        // ロックファイルの URL は「登録所 1 件への依存」に畳む。行番号は最初の 1 つだけ残す。
        //
        // ⚠ 拾うのは**登録所（registry: true）だけ**。ロックファイルには依存パッケージの
        //   funding / homepage / repository / bugs の URL も並ぶが、それらは**第三者の作者**の
        //   話であって、このプロジェクトと外部との関係ではない。実測: `package-lock.json:1502`
        //   の `https://www.patreon.com/feross` を拾って「Patreon に課金導線がある・確度 高」と
        //   挙げてしまった。他人の寄付リンクを自分の事業導線として図に描くのは、
        //   間違いの中でも特に恥ずかしい部類なので、種類ごと落とす。
        if (kindOfFile === 'lockfile') {
          stats.lockfileUrls++;
          if (svc && svc.registry) {
            add(svc.key, { name: svc.name, service: svc, host, kind: 'manifest-dep', file: rel, line: i + 1, text: `${host}（依存マニフェスト）` });
          } else {
            stats.lockfileNonRegistry = (stats.lockfileNonRegistry || 0) + 1;
          }
          continue;
        }
        const kind = kindOfFile === 'doc' ? 'doc-url' : kindOfFile === 'config' ? 'config-url' : 'doc-url';
        const key = svc ? svc.key : registrableKey(host);
        add(key, { name: svc ? svc.name : registrableKey(host), service: svc, host, kind, file: rel, line: i + 1, text: line });
      }
    }

    // ④ 散文だけに出てくる名前。ここだけはカタログの網羅性に依存する＝面談が
    //    「他にありますか」と必ず聞く理由。
    //
    // ⚠ ロックファイルは対象外。③ で「登録所の URL だけ拾う」と決めても、ここが同じ
    //    ファイルを別経路で読んでいては意味がない——実測（この検査で発覚）: 依存の
    //    `"type": "patreon"` と `homepage: "https://stripe.com/docs"` を散文として拾い、
    //    ③ で落としたはずの他人の funding が候補に復活していた。ロックファイルは
    //    **第三者の名前の塊**なので、名前による推測を当ててはいけない。
    if (kindOfFile === 'lockfile') continue;
    for (const s of catalog.services || []) {
      if (!(s.aliases || []).length) continue;
      const hit = (s.aliases || []).find(a => matchesAlias(text, a));
      if (!hit) continue;
      const lineIdx = lines.findIndex(l => matchesAlias(l, hit));
      add(s.key, {
        name: s.name, service: s, kind: 'prose-name', file: rel,
        line: lineIdx >= 0 ? lineIdx + 1 : 1, text: lineIdx >= 0 ? lines[lineIdx] : hit,
      });
    }
  }

  // 仕上げ: 重み・確度・提案する関係を決める
  const byKey = new Map((catalog.services || []).map(s => [s.key, s]));
  const candidates = [...cands.values()].map(c => {
    const weights = c.evidence.map(e => EVIDENCE_WEIGHT[e.kind] || 0);
    const weight = Math.max(0, ...weights);
    const strongest = c.evidence.reduce((a, b) =>
      (EVIDENCE_WEIGHT[b.kind] || 0) > (EVIDENCE_WEIGHT[a?.kind] || -1) ? b : a, null);
    const svc = byKey.get(c.service);
    let suggestedRel = svc?.defaultRel || (weight >= EVIDENCE_WEIGHT['config-url'] ? 'depends' : 'cites');
    // CI に出てくる相手を「引用」と提案するのは明らかにおかしい。証拠の側を優先する。
    if (suggestedRel === 'cites' && (strongest?.kind === 'ci-secret' || strongest?.kind === 'ci-action')) suggestedRel = 'depends';
    return {
      key: c.key,
      name: c.name,
      hosts: [...c.hosts].sort(),
      suggestedRel,
      confidence: CONFIDENCE_OF(weight),
      weight,
      strongestKind: strongest?.kind || null,
      evidence: c.evidence.sort((a, b) => (EVIDENCE_WEIGHT[b.kind] || 0) - (EVIDENCE_WEIGHT[a.kind] || 0)).slice(0, 5),
      evidenceCount: c.evidence.length,
      inCatalog: !!svc,
      // カテゴリ（汎用の帯分け・アイコン用。GRAPH_CONTRACT.md §36 とは別軸——ここは「相手の種類」で、
      // defaultRel/suggestedRel の「矢印の意味」とは独立している）。カタログの service にしか
      // 無い情報なので、カタログに無い相手（svc が null）は素直に null にする——ここで当て推量しない。
      category: svc?.category ?? null,
    };
  }).sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key));

  return { candidates, stats };
}
