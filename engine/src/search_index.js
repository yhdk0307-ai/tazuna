// §79 MODEL の検索（索引）。名前・英名・別名（props.aliases）・説明・タグ・ファイル名を探す。
// 揺れの吸収: 英字の大小・全角半角（NFKC）・カタカナとひらがな・長音「ー」の有無は同じものとして扱う。
// 打ち間違いは 1 字まで（置換・挿入・削除。語が 3 字以上のときだけ）。意味での検索はしない（外部の模型を使わない）。

// 揺れを畳んだ形。長音は比べるときだけ落とす（「えんたるぴ」で「エンタルピー」に当てるため）
export function normalizeText(s) {
  let t = String(s == null ? '' : s).normalize('NFKC').toLowerCase();
  t = t.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));   // カタカナ → ひらがな
  return t.replace(/ー/g, '');
}

// 索引に入れる欄（並びは当たったときの強さの順）
const FIELDS = [
  ['name', '名前'],
  ['nameEn', '英名'],
  ['alias', '別名'],
  ['tag', 'タグ'],
  ['file', 'ファイル'],
  ['description', '説明'],
];
const FIELD_WEIGHT = { name: 50, nameEn: 45, alias: 40, tag: 30, file: 25, description: 10 };

function fieldsOf(e) {
  const p = e.props || {};
  const path = typeof p.path === 'string' ? p.path : '';
  const file = path ? path.split('/').pop() : '';
  return {
    name: [e.name, e.sublabel].filter(Boolean).join(' '),
    nameEn: typeof p.nameEn === 'string' ? p.nameEn : '',
    // 言い換え語（意味検索の代わり。AI が提案し人が ✓ したものを props.aliases に入れる）
    alias: Array.isArray(p.aliases) ? p.aliases.filter(x => typeof x === 'string').join(' ') : (typeof p.aliases === 'string' ? p.aliases : ''),
    tag: Array.isArray(e.tags) ? e.tags.join(' ') : '',
    file,
    description: typeof p.description === 'string' ? p.description : '',
  };
}

// entities → 索引。項目ごとに元の文と畳んだ文を持つ（当たった所の抜き出しに元の文を使う）
export function buildSearchIndex(entities) {
  return (entities || []).map(e => {
    const f = fieldsOf(e);
    const items = [];
    for (const [key] of FIELDS) if (f[key]) items.push({ key, raw: String(f[key]), norm: normalizeText(f[key]) });
    items.push({ key: 'id', raw: e.id, norm: normalizeText(e.id) });
    return { e, items };
  });
}

// 1 字違い（置換・挿入・削除）で text のどこかに当たるか。当たった位置を返す（無ければ -1）
function fuzzyIndexOf(text, word) {
  const n = word.length;
  if (n < 3) return -1;
  for (let i = 0; i + n - 1 <= text.length; i++) {
    for (const len of [n, n - 1, n + 1]) {
      if (i + len > text.length || len < 1) continue;
      if (withinOne(text.slice(i, i + len), word)) return i;
    }
  }
  return -1;
}
function withinOne(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (la > lb) i++; else if (lb > la) j++; else { i++; j++; }
  }
  return diff + (la - i) + (lb - j) <= 1;
}

// 元の文から、当たった辺りを短く抜き出す（畳んだ文と元の文の位置はほぼ同じとみなす）
function snippetOf(raw, at, len) {
  const s = String(raw);
  if (s.length <= 40) return s;
  const from = Math.max(0, at - 12), to = Math.min(s.length, at + len + 20);
  return (from > 0 ? '…' : '') + s.slice(from, to) + (to < s.length ? '…' : '');
}

// 検索。空白で区切った語は**全部**どこかの欄に当たる箱だけを返す。強い順に並べる。
// 返り値: [{ e, score, field, fieldLabel, snippet, fuzzy }]（field は一番強く当たった欄）
export function searchIndex(index, query, limit = 200) {
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const label = Object.fromEntries(FIELDS);
  const out = [];
  for (const row of index) {
    let score = 0, best = null, allHit = true, anyFuzzy = false;
    for (const w of words) {
      let hit = null;
      for (const it of row.items) {
        let at = it.norm.indexOf(w), fuzzy = false;
        if (at < 0) { at = fuzzyIndexOf(it.norm, w); fuzzy = at >= 0; }
        if (at < 0) continue;
        const weight = (FIELD_WEIGHT[it.key] || 5) * (fuzzy ? 0.4 : 1) + (at === 0 ? 5 : 0) + (it.norm === w ? 20 : 0);
        if (!hit || weight > hit.weight) hit = { weight, it, at, fuzzy, len: w.length };
      }
      if (!hit) { allHit = false; break; }
      score += hit.weight;
      if (hit.fuzzy) anyFuzzy = true;
      if (!best || hit.weight > best.weight) best = hit;
    }
    if (!allHit) continue;
    out.push({ e: row.e, score, field: best.it.key, fieldLabel: label[best.it.key] || 'id',
      snippet: snippetOf(best.it.raw, best.at, best.len), fuzzy: anyFuzzy });
  }
  out.sort((a, b) => b.score - a.score || String(a.e.name || a.e.id).localeCompare(String(b.e.name || b.e.id)));
  return out.slice(0, limit);
}
