// 回答を AI へ送る（auto.mjs serve が /_reply/reply.js として配る。ダッシュボード・計画シートに差し込む）。
//   - window.lifeReply.send(text, { kind, sheet | filename }) → POST /api/reply（同じサーバーの受け口。届いたら <hub>/.local/replies/ に 1 件 1 ファイル）
//     送れたら { ok, path } で解決、送れなければ reject（呼ぶ側はコピーへ切り替える）
//   - <script src="/_reply/reply.js" data-auto> のとき: ページ内のクリップボードへのコピー
//     （html-plan の Copy response・akapen の回答コピー）を横取りせずに、同じ文を送りもする。
//     シート本体（上流スキル）は改造しない。
(function () {
  if (window.lifeReply) return;
  var me = document.currentScript;
  var sheetName = decodeURIComponent((location.pathname.split('/').pop() || 'index').replace(/\.html?$/, ''));
  var last = '';

  function toast(msg, bad) {
    var t = document.createElement('div');
    t.textContent = msg;
    t.setAttribute('role', 'status');
    t.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;'
      + 'padding:10px 16px;border-radius:8px;font:14px/1.4 system-ui,sans-serif;color:#fff;'
      + 'box-shadow:0 4px 16px rgba(0,0,0,.25);background:' + (bad ? '#b42318' : '#1f2937');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 6000 : 3500);
  }

  function send(text, opt) {
    opt = opt || {};
    if (!text || !String(text).trim()) return Promise.reject(new Error('empty'));
    var sheet = opt.sheet || (opt.filename ? String(opt.filename).replace(/\.[A-Za-z0-9]+$/, '') : sheetName);
    return fetch('/api/reply', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: String(text), kind: opt.kind || 'reply', sheet: sheet, page: location.pathname + location.search }),
    }).then(function (r) { return r.json().catch(function () { return { ok: false, error: r.status }; }); })
      .then(function (j) {
        if (j && j.ok) { toast(opt.done || 'AI へ送りました。チャットで「回答した」と伝えてください'); return j; }
        throw new Error(String(j && j.error));
      }).catch(function (e) {
        toast(opt.fail ? opt.fail + '（' + (e && e.message || '通信') + '）' : 'AI へ送れませんでした（' + (e && e.message || '通信') + '）。コピーした文を貼ってください', true);
        throw e;
      });
  }

  window.lifeReply = { send: send };

  // 上流シートのボタンは「Copy response」のままで、押すと送りもすることが読めない（2026-11-10 携帯で
  // 「送信ボタンが見当たらない」）。上流は改造せず、表示だけ書き換える。
  function relabel(root) {
    var bs = (root || document).querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) {
      var b = bs[i];
      if (b.dataset.lifeRelabel) continue;
      var t = (b.textContent || '').trim();
      if (t === 'Copy response' || t === '回答をコピー') { b.textContent = '送信する（コピーも）'; b.dataset.lifeRelabel = '1'; }
      else if (t === 'Respond') { b.textContent = '回答する'; b.dataset.lifeRelabel = '1'; }
    }
    var ps = (root || document).querySelectorAll('p.hint');
    for (var j = 0; j < ps.length; j++) {
      if (ps[j].textContent === 'Copy this and paste it to Claude.') ps[j].textContent = '「送信する」で AI へ届きます。届かなかったときは、コピーされた文を貼ってください。';
    }
  }
  if (me && me.hasAttribute('data-auto') && window.MutationObserver) {
    var start = function () { relabel(); new MutationObserver(function () { relabel(); }).observe(document.body, { childList: true, subtree: true }); };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  }
  // 回答らしい長さの文だけ送る（URL 1 行などのコピーは送らない）。同じ文の連打は 1 回
  function maybe(text) {
    var s = String(text || '');
    if (s.length >= 40 && s.indexOf('\n') >= 0 && s !== last) { last = s; send(s, { kind: 'reply' }).catch(function () { last = ''; }); }
  }
  if (me && me.hasAttribute('data-auto') && navigator.clipboard && navigator.clipboard.writeText) {
    var orig = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = function (text) { maybe(text); return orig(text); };
  }
  // http（社内のワークステーションなど）では navigator.clipboard が無く、ページは execCommand('copy') に切り替える。その copy を拾う
  if (me && me.hasAttribute('data-auto')) {
    document.addEventListener('copy', function () {
      var a = document.activeElement; var s = '';
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && typeof a.selectionStart === 'number') s = a.value.slice(a.selectionStart, a.selectionEnd);
      if (!s && window.getSelection) s = String(window.getSelection());
      maybe(s);
    }, true);
  }
})();
