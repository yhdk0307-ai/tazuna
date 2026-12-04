// serialize.js — 書出し: JSON / 自己完結 HTML / リリースパッケージ / ダウンロードユーティリティ

import { toJSON, normalize, projectToJSON } from './model.js';

export function downloadText(filename, text, mime = 'text/plain') {
  const blob = new Blob([text], { type: mime + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// 自己完結ビューア HTML を生成する。
// - 現在の SVG（テーマ焼き込み済み）+ パン/ズーム用の小さなスクリプトを同梱
// - モデル JSON を <script type="application/json" id="diagram-model"> に埋め込む
//   → AI はこの HTML ファイルから JSON を読み取り・書き換えでき、人間はブラウザで閲覧できる
export async function exportStandaloneHTML(model, renderer) {
  const svg = renderer?.exportSVG?.() || '';
  const json = toJSON(normalize(model));
  const title = escapeHtml(model.meta.title || model.meta.id);
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  html,body{margin:0;height:100%;background:#fafafa;font-family:"Avenir Next","Helvetica Neue","Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif}
  header{padding:10px 16px;font-size:14px;font-weight:700;color:#1a1a1a;border-bottom:1px solid #ececea;background:#f4f4f3}
  header small{font-weight:400;color:#8a8a8a;margin-left:10px}
  #stage{position:fixed;inset:41px 0 0 0;overflow:hidden;cursor:grab}
  #stage.grabbing{cursor:grabbing}
  #stage svg{position:absolute;transform-origin:0 0}
</style>
</head>
<body>
<header>${title}<small>diagram-engine standalone export — JSON はページ末尾の &lt;script id="diagram-model"&gt; に埋め込み</small></header>
<div id="stage">${svg}</div>
<script type="application/json" id="diagram-model">
${json}
</script>
<script>
(function(){
  var stage=document.getElementById('stage'),svg=stage.querySelector('svg');
  if(!svg)return;
  var v={x:20,y:20,k:1},drag=null;
  function apply(){svg.style.transform='translate('+v.x+'px,'+v.y+'px) scale('+v.k+')';}
  stage.addEventListener('pointerdown',function(e){drag={x:e.clientX-v.x,y:e.clientY-v.y};stage.classList.add('grabbing');stage.setPointerCapture(e.pointerId);});
  stage.addEventListener('pointermove',function(e){if(drag){v.x=e.clientX-drag.x;v.y=e.clientY-drag.y;apply();}});
  stage.addEventListener('pointerup',function(){drag=null;stage.classList.remove('grabbing');});
  stage.addEventListener('wheel',function(e){e.preventDefault();var f=Math.exp(-e.deltaY*0.0012),k=Math.min(4,Math.max(0.15,v.k*f));var r=stage.getBoundingClientRect(),mx=e.clientX-r.left,my=e.clientY-r.top;v.x=mx-(mx-v.x)*(k/v.k);v.y=my-(my-v.y)*(k/v.k);v.k=k;apply();},{passive:false});
  apply();
})();
</script>
</body>
</html>`;
}

// 閲覧専用リリースパッケージ（単一 HTML）をブラウザ内で生成する。
// 自身のページ（dist ビルド）を fetch して、ビルド時に埋めたプレースホルダ
// <!--DE:MODE--> / <!--DE:PROJECT--> をプロジェクト JSON とモードフラグで置換する。
// file:// では fetch できないため CLI（node build.mjs --release）を使うこと。
export async function exportReleaseHTML(project) {
  let res;
  try { res = await fetch(location.href); } catch {
    throw new Error('このページを再取得できません（file:// では不可）');
  }
  if (!res.ok) throw new Error(`ページ取得に失敗: ${res.status}`);
  const src = await res.text();
  if (!src.includes('<!--DE:MODE-->') || !src.includes('<!--DE:PROJECT-->')) {
    throw new Error('リリース用プレースホルダが無いページです（dist ビルドから実行してください）');
  }
  const json = projectToJSON(project).replace(/<\//g, '<\\/');
  return src
    .replace('<!--DE:MODE-->', '<script>window.__DE_MODE__="view";</script>')
    .replace('<!--DE:PROJECT-->', `<script type="application/json" id="diagram-project">\n${json}\n</script>`);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
