/* 共通の殻: 畳むボタンでペインを畳む・開く（畳むと目次・ビューはアイコンだけ残る）。
   tz-float の画面（発表など）は畳んで始まり、開くと中身の上に重なり、中身を押すと閉じる。
   ほかの画面は、畳んだかどうかを覚えて次に開いた画面にも当てる（localStorage の tz-fold。発表は覚えた値を使わない）。
   ペインは共通の殻の .tz-side でも、ダッシュボード・常駐レポートの .shell > .side でもよい。 */
(function(){
  var body=document.body, KEY='tz-fold';
  var b=document.querySelector('.tz-side .tz-fold-btn, .shell > .side .tz-fold-btn'); if(!b) return;
  var float=body.classList.contains('tz-float');
  function mark(){ b.setAttribute('aria-expanded', body.classList.contains('tz-fold') && !body.classList.contains('tz-open') ? 'false' : 'true'); }
  if(!float){ try{ if(localStorage.getItem(KEY)==='1') body.classList.add('tz-fold'); }catch(e){} }
  mark();
  b.addEventListener('click',function(e){
    e.stopPropagation();
    if(float) body.classList.toggle('tz-open');                 // 発表など: 中身の上に重ねて開く
    else{ body.classList.toggle('tz-fold');                      // ほかの画面: 畳む・戻す（覚える）
      try{ localStorage.setItem(KEY, body.classList.contains('tz-fold')?'1':'0'); }catch(e2){} }
    mark();
  });
  document.addEventListener('pointerdown',function(e){
    if(body.classList.contains('tz-open') && !e.target.closest('.tz-side')) body.classList.remove('tz-open');
  }, true);
})();
