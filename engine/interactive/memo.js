// §162 メモの入口 — どのページにも置ける小さな部品（素の JS・外部通信なし）。
//
//   <script src="<図ツールの場所>/memo.js" data-bg="slide" data-to="page:<正本のパス>"></script>
//
// 左下に ✏ の丸いボタンを出す。押すと、図ツールのメモの表示（?memo=1）を新しいタブで開く（保存すると閉じて元のページへ戻る）。
// 開くのを速くするため、ページを読み終えたら図ツールの本体を先読みしておく。
// 図ツールの場所は、この script の src から決める（同じフォルダの index.html）。
//   data-bg   前の版の指定（今はいつもスライドの枠 16:9 で開く。書いてあっても害はない）
//   data-to   "auto" と書くと、ページの編集の部品の設定（#tz-edit の page）が deck.json のときだけ「page:<その正本>」、ほかは idea（置いてある HTML へ後から差し込むとき用）
//   data-to   保存の行き先（既定は idea）。"page:<正本のパス>" と書くと、開いていたスライドの id を後ろに付けて渡す
//   data-bottom ✏ を下から何 px に置くか（既定 14。下にページ送りの帯があるページ用）
//   data-slide 今のスライドを探す選び方（既定 "section.slide"）。画面のまん中に見えているものの data-id か id を使う
(function () {
  'use strict';
  var me = document.currentScript; if (!me || window.__tzMemo) return; window.__tzMemo = true;
  var tool = me.src.replace(/[^/]*$/, '') + (/^https?:/.test(me.src) ? '' : 'index.html');   // サーバーではフォルダの URL（index.html への転送 1 回を省く）
  var to = me.getAttribute('data-to') || 'idea', pick = me.getAttribute('data-slide') || 'section.slide';
  var autoUp = 0;
  if (to === 'auto') {   // §164 行き先をページから決める: 編集の部品の設定（#tz-edit の page）が資料の正本（deck.json）なら、そのスライドへ。無ければ IDEA
    to = 'idea';
    try { var cfg = JSON.parse((document.getElementById('tz-edit') || {}).textContent || '{}'); if (/(^|\/)deck\.json$/.test(cfg.page || '')) { to = 'page:' + cfg.page; if (/present\.html$/.test(location.pathname)) autoUp = 56; } } catch (e) { /* 設定が読めない → IDEA */ }
  }
  var css = document.createElement('style');
  css.textContent = '.tz-memo-fab{position:fixed;left:14px;bottom:14px;z-index:2147483000;width:48px;height:48px;border-radius:50%;border:1px solid #1c1c1c;background:#1c1c1c;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25);padding:0;touch-action:manipulation}'
    + '.tz-memo-fab:hover{background:#333}.tz-memo-fab svg{width:22px;height:22px}'
    + '.tz-memo-toast{position:fixed;left:72px;bottom:22px;z-index:2147483000;background:#1c1c1c;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:6px 12px;border-radius:6px}'
    + '@media print{.tz-memo-fab,.tz-memo-toast{display:none!important}}';
  document.head.appendChild(css);
  var fab = document.createElement('button');
  fab.type = 'button'; fab.className = 'tz-memo-fab tz-ui'; fab.title = '手描きメモ'; fab.setAttribute('aria-label', '手描きメモを開く');
  fab.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20 L5 15 L16 4 L20 8 L9 19 Z M14 6 L18 10"/></svg>';
  var win = null;
  function slideId() {
    var best = null, bd = Infinity, mid = window.innerHeight / 2;
    [].forEach.call(document.querySelectorAll(pick), function (el) {
      var r = el.getBoundingClientRect(); if (!r.width || !r.height) return;
      var d = Math.abs((r.top + r.bottom) / 2 - mid); if (d < bd) { bd = d; best = el; }
    });
    return best ? (best.getAttribute('data-id') || best.id || '') : '';
  }
  function say(text) { var t = document.createElement('div'); t.className = 'tz-memo-toast tz-ui'; t.textContent = text; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 4000); }
  function open() {
    var dest = to;
    if (/^page:/.test(to)) { var s = slideId(); if (s) dest = to + '#' + s; }
    var url = tool + '?memo=1#to=' + encodeURIComponent(dest);   // 行き先は # に書く（先読みした URL と同じになり、キャッシュから開ける）
    win = window.open(url, '_blank');   // 新しいタブ。止められたら同じタブで開く（戻るで帰れる）
    if (!win) location.href = url;
  }
  function close() { try { if (win && !win.closed) win.close(); } catch (e) { /* 閉じられない */ } win = null; }
  var up = parseInt(me.getAttribute('data-bottom') || '', 10) || autoUp; if (up > 0) fab.style.bottom = up + 'px';   // 下の帯（ページ送りなど）と重なるページ用
  fab.addEventListener('click', open);
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'de:memo') return;
    if (e.data.event === 'saved') say(e.data.where === 'page' ? 'メモを保存しました（資料の担当が清書してスライドに入れます）' : 'メモを保存しました（IDEA に入ります）');
  });
  // 先読み: 図ツールの本体（1 枚の HTML）を手の空いたときに取っておく。押したときはキャッシュから開く
  function warm() { try { var l = document.createElement('link'); l.rel = 'prefetch'; l.href = tool + '?memo=1'; l.as = 'document'; document.head.appendChild(l); } catch (e) { /* 先読みできない端末 */ } }
  if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 4000 }); else setTimeout(warm, 1500);
  (document.body ? Promise.resolve() : new Promise(function (ok) { document.addEventListener('DOMContentLoaded', ok); })).then(function () { document.body.appendChild(fab); });
  window.tzMemo = { open: open, close: close };
})();
