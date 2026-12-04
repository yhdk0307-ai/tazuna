# LESSONS — diagram_engine 検証知見（追記型・削除禁止）

検証エージェント（`.claude/agents/diagram-engine-verifier.md`）の記憶。
**新しいバグを見つけたら必ず ① `verify.mjs` に回帰チェックを追加し ② ここに1エントリ追記する。**
エントリは「症状 → 根本原因 → 恒久対策 → 検証方法」の4点で書く。過去エントリは編集・削除しない（追記のみ）。

---

## 2026-07-14 ブロッキングダイアログでモバイル起動不能
- **症状**: 携帯/サンドボックス iframe でページが白画面のまま開けない
- **根本原因**: 起動パスの `confirm()`/`prompt()` が sandbox iframe でブロックされ例外/停止
- **恒久対策**: ブロッキングダイアログ全廃（非モーダルバナー + 自動連番）。起動全体を try/catch し失敗時はリセットボタン付きエラー表示
- **検証方法**: verify.mjs「boot: editor mounts」+ page error 監視

## 2026-07-14 インライン `</script>` でページ破壊
- **症状**: ビルド後の単一 HTML が途中で切れて動かない
- **根本原因**: JS 文字列内の `</script>` が HTML パーサにタグ終端と解釈される
- **恒久対策**: build.mjs の escapeInline（`<\/script` へエスケープ、JSON は `<\/`）
- **検証方法**: boot チェックが兼ねる（破壊されれば mount 失敗）

## 2026-07-18 Artifact URL の 404 は内容と無関係
- **症状**: 公開済み Artifact URL が Page not found
- **根本原因**: claude.ai 側のホスティング/URL 問題（226KB の軽量版でも 404 → サイズ・3D は無関係と確定）
- **恒久対策**: 恒久公開は viewer サイト（GitHub Pages）へ移行。Artifact は暫定プレビュー用途のみ
- **検証方法**: （対象外。viewer 公開はデプロイ後 curl で 200 確認）

## 2026-07-18 サブパス配下サイトで `?src=/...` が 404 → 無言フォールバック
- **症状**: viewer で ?src= 指定したのにサンプル図が表示され「図が見つからない」と誤認させた
- **根本原因**: GitHub Pages プロジェクトサイトは `/viewer/` サブパス配下。`/` 始まりの絶対パスはドメイン直下を指す。さらに読込失敗が無言フォールバックだった
- **恒久対策**: ① 失敗時は失敗 URL と相対パス推奨を示す黒バナーを表示（無言フォールバック禁止） ② 案内 URL は `../` 始まりの相対形式に統一
- **検証方法**: verify.mjs「src: bad url shows visible error banner」「src: relative ?src= loads」

## 2026-07-18 OS ダーク設定に追従して初見がダーク + 3D にテーマが反映されない
- **症状**: 初回表示がダーク。Theme でライトに直しても 3D はオブジェクト以外黒いまま（2D↔3D 切替で直る）
- **根本原因**: ① theme.css が `prefers-color-scheme: dark` で自動ダーク ② webgl レンダラは初期化時に CSS 変数の色を Three の Color へ焼き込むため、`update()` では色が更新されない
- **恒久対策**: ① 自動ダーク廃止＝既定は常にライト（`mono-dark` 宣言時のみダーク）。mountRenderer が `meta.theme` を毎回反映 ② Theme トグルは `renderer.update` ではなく**再マウント**して全投影で色を作り直す
- **検証方法**: verify.mjs「theme: default is LIGHT even under OS dark」（colorScheme:'dark' を emulate）「theme: 3D scene re-renders with new colors」

## 2026-07-18 iso/3D 向け積層図が flat 2D で箱重なり
- **症状**: 多層（同一 x,y 空間に標高で積層）の図を 2D にするとボックスが重なって読めない
- **根本原因**: flat 投影は標高を持たないため全レイヤが同一平面に落ちる。ツールに多層 flat の表示戦略が無かった
- **恒久対策**: flat にレイヤチップ（全レイヤ/各レイヤ絞り込み）を実装。座標は不変（編集・保存に無影響）。レイヤ間で箱の重なりを検出したら既定で最下層に絞る。非表示要素は hitTest からも除外。片端だけ見えるエッジは薄く表示
- **検証方法**: verify.mjs「flat: layer chips appear」「defaults to lowest layer」「only active layer nodes rendered」「no chips on single-layer diagram」

## 2026-07-18 3D エッジラベル（緑長丸）がオブジェクトに被る
- **症状**: 3D でエッジラベルが常時最前面に描かれ、ピクトグラムに被って見にくい
- **根本原因**: SpriteMaterial の `depthTest:false` + `renderOrder:10`（常時最前面）で大きめサイズだった
- **恒久対策**: エッジラベルは `occlude:true`（depthTest 有効＝物陰に隠れる）+ サイズ 18→13
- **検証方法**: verify.mjs「3D: edge labels are depth-tested」

## 2026-07-18 3D プレート名ビルボードが常に画面中心に見えて邪魔
- **症状**: PUBLISH/DEVELOPMENT/GOVERNANCE の文字が回転してもずっと正面を向いて視界に残る
- **根本原因**: プレートラベルをビルボード Sprite（常時正対・depthTest 無効）で描いていた
- **恒久対策**: `surfaceText()` 新設＝プレート天面手前縁に寝かせた平面メッシュ（`userData.kind='plate-label'`）。回転と共に自然に隠れる
- **検証方法**: verify.mjs「3D: plate labels are surface meshes, not billboards」「lie flat on plate top」

## 2026-07-19 flat「全レイヤ」が箱を重ねて読めない（段積み化）
- **症状**: 多層図を flat にして「全レイヤ」チップを押すと、全レイヤが同一平面に落ちて箱が重なり読めない（最下層絞り込みは効くが全体俯瞰ができない）
- **根本原因**: 全レイヤ表示が単に全ノードを描画するだけで、標高差を Y に反映していなかった
- **恒久対策**: `computeLayerDy`/`dyOf`/`edgeDyPoints`/`stackedBounds` を新設。全レイヤ表示時は標高(z)順に `band = contentBounds.h + 70` ずつ上下へバンド化して段積み（renderNode/renderGroup/renderEdge の translate と fit/exportSVG に反映）。モデル座標は不変（編集・保存に無影響）。段積みするのは「レイヤ間で箱が重なる図」だけ（重ならない図は素直に全表示）。単層図は早期 return で影響なし
- **検証方法**: verify.mjs「flat: 全レイヤ stacks layers into non-overlapping bands」（layerDy が標高順の昇順・レイヤ間 crossOverlap=0 を数値で検証）。目視は flat_all_light.png（GOVERNANCE/DEVELOPMENT/PUBLISH の3バンド）

## 2026-07-19 段積み時にクリック当たり判定がズレる恐れ
- **症状**: flat 全レイヤ段積みで、描画は下へずれたのに hitTest が元座標のままだとクリックが外れる（潜在バグ、実装で対策済み）
- **根本原因**: hitTest は論理座標で判定するため、描画時 translate の dy を判定式へ加算しないとレイヤ分ずれる
- **恒久対策**: hitTest の node/port/edge/group 判定すべてに `this.dyOf(layer)` を加算（`p.y >= n.y + dy` 等）。edge は `edgeDyPoints` で端点レイヤに応じ上下補間
- **検証方法**: verify.mjs「flat: stacked hitTest maps client point to correct top-layer node」（最上位 pub レイヤ viewer の描画中心 client 座標を hitTest へ渡し、dy>0 かつ viewer が返ることを検証）

## 2026-07-19 3D エッジラベル（ピル）が線・オブジェクトに近すぎて被る
- **症状**: depthTest 化しても線とほぼ同じ高さにピルがあり、線やピクトグラムに被って見にくい
- **根本原因**: ラベル位置を線の中点そのまま（three-y 補間値）に置いていた
- **恒久対策**: `mid.y += WG_BOX_H*S*0.7`（=0.476）でノード高の約0.7倍だけ持ち上げ、線から離す
- **検証方法**: verify.mjs「3D: edge label pills lifted above their line midpoint」（各ピルを x,z 最近傍の線中点にマッチさせ y 差がちょうど 0.476 であることを検証）

## 2026-07-19 3D プレートラベルが読みにくい／位置が中央寄りでオブジェクトに被る
- **症状**: プレート名の平面ラベルが天面中央付近にあり立体に被る、かつ小さくボケて読みにくい
- **根本原因**: surfaceText がプレート天面手前縁中央に素の文字を寝かせるだけで、地色チップも高解像度化も無かった
- **恒久対策**: surfaceText を反転色角丸チップ（地=--de-ink/字=--de-paper）に改修、dpr=4＋異方性フィルタでボケ低減。`userData.logicalW/H` を持たせ、プレート矩形の**左上角**（rect.x/y+inset+サイズ/2）へ配置。ビルボードでなく寝かせた平面なので回転で自然に隠れる
- **検証方法**: verify.mjs「3D: plate label chips sit at top-left corner of plate top」（各プレートラベルがプレート中心より three-x/z とも小さい=左上側にあることを検証）＋既存「surface meshes, not billboards」「lie flat」。目視は webgl_light.png / webgl_darktheme.png（ダークで地色反転を確認）

## 2026-07-19 検証ノウハウ（3D 幾何の突き合わせ）
- three シーンのラベルは edge/plate の id を持たない → **幾何で突き合わせる**。ピルは x,z 最近傍の線中点にマッチさせ y 差を、プレートラベルは model からプレート矩形中心を再計算し `renderer.P()` 変換して左上判定する
- `renderer.cx/cy/P/model/layerDy/dyOf` は検証で使える公開状態。P は論理(x,y,elev)→three(x,z=平面 / y=標高)。段積み flat の当たり判定検証は `svg.getBoundingClientRect + view.{x,y,k}` で論理→client を逆算する
- OS ダーク emulate だけでは JSON が `mono-light` 宣言だとライトのまま（前回修正の正しい挙動）。真のダーク描画確認は `◐ Theme` トグルが必要

## 2026-07-19 (V5) flat 多層ナビをチップ→プレートクリック方式へ変更（挙動記録）
- **症状（改善対象）**: V4 のレイヤチップ（全レイヤ/各レイヤの絞り込みボタン）は場所を取り、かつ全レイヤ段積みの間隔が広く俯瞰しづらかった
- **根本原因**: チップ UI と `band = contentBounds.h + 70` の広い段間隔
- **恒久対策（V5）**: ① チップ廃止。既定は常に「全レイヤ」（update で `layerFilter=null`）。ナビは全体 `data-role="layer-nav"`、全レイヤ時は `data-role="layer-hint"`（「プレートをクリックでそのレイヤだけ表示」）のみ。単層表示中は `data-role="layer-back"`（「← 全レイヤ」）で戻る ② 段積み間隔をタイト化＝`layerExtentY` で各レイヤの実占有高を測り `GAP=46` だけ空けて `computeLayerDy` で積む（`stackedBounds` も offset 実座標で再計算）③ プレート(platform グループ)クリックで単層ページへ＝`flat_svg.enterLayer` + editor `onPointerUp` の group クリック分岐 ④ 段積みエッジは端点にレイヤ dy を適用し `polylinePath(pts,'orthogonal')` の角丸カギ線で結ぶ（サンプル構造図 overview の edge kind も straight→orthogonal）
- **※V4 との関係**: 「flat 全レイヤ段積み（2026-07-19）」「段積み hitTest ズレ」エントリの土台は不変。**チップ UI だけ V5 で廃止**しプレートクリックに置換した。混同しないこと（旧「layer chips appear」系アサーションは新挙動へ更新済み）
- **検証方法**: verify.mjs「flat: defaults to 全レイヤ (null filter)」「shows plate-click hint, not chips」「plate click enters single-layer page」「single-layer page shows back button」「back returns to 全レイヤ」「stacked edges are rounded-elbow (orthogonal Q corners)」。目視は flat_all_light/dark（3バンドがタイト・角丸カギ線）／flat_single_dev（← 全レイヤ で戻れる）

## 2026-07-19 (V5・未解決バグ) 3D プレートラベルがダークテーマで判読不能
- **症状**: webgl(3D) のプレート名ラベル（PUBLISH/DEVELOPMENT/GOVERNANCE）が**ダークテーマで文字がほぼ見えない**。ライトテーマは白字＝良好。V5 で surfaceText を「地色=固定 #4d4d4d のピン角箱／文字=紙(--de-paper)」に変更したことで発生
- **根本原因**: 文字色に `--de-paper` を使うが、これはテーマ変数でダークでは `#191919`（ほぼ黒）になる。一方で地色は**テーマ非依存の固定 #4d4d4d(=77,77,77)**。ダークではダークグレー地に近黒文字が乗り、実測コントラスト **2.08:1**（WCAG 大文字下限 3:1 未満）。V4 は「地=--de-ink / 字=--de-paper」で ink↔paper が常に反転していたため両テーマで可読だった（V5 の固定地色化がこの不変条件を壊した）
- **恒久対策（提案・未実装＝報告のみ）**: 地色をテーマ非依存にするなら文字も固定明色（例 --de-paper ではなく常時 #fafafa）にする、または V4 同様に地=--de-ink・字=--de-paper のテーマ反転チップへ戻す。いずれもプロダクトコード側の対応。**検証エージェントは修正せず回帰チェックを先行追加**
- **検証方法**: verify.mjs「3D: plate labels stay readable in dark theme (contrast >= 3:1)」＝ダークへトグル後、plate-label mesh の CanvasTexture 画素から地色(角画素)と最遠画素(文字色)を採取し WCAG コントラスト比を計算。**現状 FAIL（2.08）**。修正されれば PASS になる回帰ガード。目視は shot_webgl_dark.png

## 2026-07-19 (V6) 編集モードで flat プレートクリックが無反応（単層遷移しない）
- **症状**: 公開 viewer（diagram_drawer）で flat 全レイヤのプレートをクリックしても select 止まりで、そのレイヤの単層ページへ遷移しなかった
- **根本原因**: **公開 app は編集モード（editable=true）で動く**。V5 の単層遷移は editor `onPointerUp` の `pan`(=無選択ドラッグ)経路の group クリック分岐にしか無く、編集モードで platform グループを押すと `onPointerDown` が `select`（＝drag=null相当）で確定し、pan 経路に到達しなかった。閲覧専用モードだけで検証していると露見しない
- **恒久対策**: editor `onPointerDown` に platenav 分岐を新設＝flat・`layerFilter==null`・グループ kind==='platform' のとき `drag={mode:'platenav'}` にして select し、`onPointerUp` で移動 5px 未満なら `renderer.enterLayer(groupId)`。編集モードでもプレート→単層、「← 全レイヤ」で復帰
- **検証方法**: verify.mjs「flat(V6): real mouse click on plate enters single-layer in EDIT mode」＝サンプル構造図 を ?src で開き（＝editable=true）、プレート余白（最上ノード行より上）の client 座標を `page.mouse.click` で**実クリック**し hitTest が group、filter が dev、5ノード、back ボタン出現を検証。従来 5 は `r.enterLayer()` 直呼びで実マウス経路（pointerdown→up）を通していなかった死角

## 2026-07-19 (V6) flat 段積みエッジが対象に水平入りする（矢印が横向き）
- **症状（改善）**: V5 の orthogonal カギ線は対象へ**下向き**に入ることがあり、矢印(marker-end)が真下を向いて指す先が曖昧だった
- **根本原因**: `edgePolyline` の端点順で最終セグメントの向きが縦になり得た
- **恒久対策**: `edgePoints` の別レイヤ分岐を「縦→横」の L 字に固定＝相手中心 x へ縦に降り、from が左なら相手の**左辺**、右なら**右辺**へ**水平に**入る（`[{fcx,ay},{fcx,bcy},{bx,bcy}]`、bcy=相手中心 y）。最終セグメントが常に水平＝marker-end が横向き
- **検証方法**: verify.mjs「flat(V6): stacked cross-layer edges enter target horizontally at its side」＝各別レイヤエッジの edgePoints 最終2点で y 一致（水平）・終点 x が相手ノードの左辺 or 右辺・終点 y が相手中心 y（段積み dy 込み）を検証

## 2026-07-19 (V6) 3D エッジ配線をピクトグラム頂点接続へ刷新
- **症状（改善）**: 従来のエッジはノード中心/プレート面付近を通り、ピクトグラムやプレートに被って読みにくかった
- **根本原因**: 端点標高がノード頭頂に揃っておらず、上下レイヤ間の線がどこに接続するか曖昧だった
- **恒久対策**: 各ノード描画時に `nodeTop`(=elevation+頭頂高)/`nodeCenter` を記録。エッジは両端の**頭頂中心**を結ぶ。別レイヤ（上下差）は `hi=max(a.y,b.y)+WG_BOX_H*S*0.6` の中間頂点でいったん立ち上げてから相手頂点へ落とす（上から来る線が対象の上側へ接続＝4頂点）。同一レイヤは頂点間直結（2頂点）でプレート面より上を通り隠れない。ラベルは `polylineMidpoint3D`（弧長中点）へ、`userData.kind='edge-label'` タグ
- **検証方法**: verify.mjs「3D(V6): edge endpoints sit on pictogram tops」＝各エッジ線を端点の(x,z)最近傍でモデルのノード対に突き合わせ、端点 three-y が `P(0,0,nodeTop).y` に一致することを検証。「3D(V6): cross-layer edges peak above both ends」＝別レイヤ線は頂点数>=3 かつ最高 y が両端より上、同一レイヤ線は頂点数==2 を検証

## 2026-07-19 (V6) 3D プレートラベルを通常グレー・小型へ（V5 の目立ちすぎ/固定色化の続き）
- **症状（改善）**: V5 は地色を固定 #4d4d4d（暗め）にして目立ちすぎ、かつダークで判読不能だった（前エントリ参照）
- **根本原因**: 地/字ともテーマ変数由来だと反転して破綻し、固定 #4d4d4d 地は暗すぎ＆近黒文字で低コントラスト
- **恒久対策**: 地=固定 #9a9a9a（明るめグレー）／字=固定 #242424（濃色）・ピン角・サイズ 20（縮小）。**地/字とも固定色でテーマ非依存**＝両テーマで同じ見た目・可読（実測コントラスト 5.52:1）。ビルボードでなく寝かせた平面なので回転で自然に隠れる
- **検証方法**: 既存「3D: plate labels stay readable in dark theme (contrast >= 3:1)」が地[154,154,154]/字[36,36,36]でコントラスト 5.52 を確認（V5 の 2.08 FAIL → PASS へ転換）。既存「surface meshes, not billboards」「lie flat」「top-left corner」も継続。目視は webgl_light/dark・iso_light で PUBLISH/DEVELOPMENT/GOVERNANCE が両テーマ可読

## 2026-07-19 (MBSE Stage 1) エディタ3ペイン→4ペイン再構成（図ツリー/右パネルタブ/関係パネル）
- **変更点（バグではなく新面。回帰ガードを先行敷設）**: ① 左サイドバー上部に「図一覧ツリー」`[data-role=nav-tree]`（`.de-navrow[data-diagram]`・entry★・現在図 `.current`・クリックで `goToDiagram`）。② 右パネルをタブ化 `.de-tabs`/`.de-tab[data-tab]`＝props(インスペクタ+関係)/json。③ インスペクタを左から右 props ペインへ**移設**。④ 関係パネル `.de-relations[data-role=relations]`＝選択ノードの入出力エッジ一覧・行クリックで相手ノードを select（図内相互トレース）。スキーマ/保存形式は不変・後方互換。
- **落とし穴と検証観点**:
  - **タブ collapse 機構**: `setRightTab(which)` は**非アクティブ pane** に `.de-collapsed`(=`display:none`) を付ける方式。`.de-collapsed` はモバイルの右パネル全体折りたたみ(`this.jsonPanel` に付与)と**同じクラスだが別要素**（jsonPanel=容器 / propPane・jsonPane=中身）なので競合しない。回帰は「JSON タブ実クリックで props↔json の collapse が反転し textarea が可視」を DOM で確認する。
  - **図ツリーのサイクル防止**: `buildDiagramForest` は link 親子でフォレスト化。`visited` セットで**再帰の無限ループを防止**し、被リンクだが未到達（サイクル内）の図も末尾に1回だけ追加する。逆リンクを注入しても navRows==diagrams・unique==diagrams・例外なしであること。
  - **関係パネルの導出**: `this.model.edges` を選択ノード id（`from/to` の `:` 前）でフィルタ。入出力の向き（→/←）・相手ラベル・preset/label/「関連」を出す。相手 id が同図内に無い場合の select は要注意面（今回は同図エッジのみ対象なので問題なし）。
  - **後方互換（最重要の見張り）**: MBSE の UI 状態（`rightTab`/`navStack`/`currentId`/`panelState` 等）は**エディタインスタンス上**にあり `this.project`(={project,diagrams}) には載らない。`projectToJSON` は project をそのまま clone するだけ＝UI 状態が保存形式へ漏れない。タブ切替・図遷移・ノード選択を実行後も `Object.keys(project)===['diagrams','project']` かつ UI キー混入ゼロを確認する。
  - **選択→インスペクタ描画先**: インスペクタ移設後も `renderInspector` の描画先 `this.inspector` は props ペイン内。JSON タブ表示中にノードを選ぶとインスペクタは更新されるが隠れたまま（UX 上の papercut。今回は仕様範囲内としてバグ扱いせず）。
- **検証方法**: verify.mjs「mbse: nav-tree lists every diagram with entry ★」「right panel = 2 tabs, default props visible/json collapsed」「tab click reverses .de-collapsed」「nav-row click navigates diagram; .current moves」「relations panel lists every in/out edge」「relation-row click jumps to connected node」「nav-tree indents link-children」「buildDiagramForest is cycle-safe」「MBSE UI state does not leak into saved project form」。目視は mbse_4pane_light/dark・mbse_jsontab_light・mbse_relations_light・mbse_mobile_sidebar（☰ でツリー overlay・{ } で右パネル開閉が従来通り）

## 2026-07-19 (MBSE Stage 2) node.props プロパティDB + 来歴バッジ（新面・回帰ガードを先行敷設）
- **変更点（バグではなく後方互換のスキーマ拡張）**: ① schema に node.props（全 optional＝status/priority/description/rationale/verification/tags[]/provenance('human'|'ai-assign'|'ai-draft'|'doc')/refPath。Stage 4 entity.props と同一）。② editor `renderNodeProps(box,obj,field)`＝インスペクタ「プロパティ（MBSE）」見出し以下の編集UI（provenance=select・description/rationale=textarea・tags=カンマ区切り→配列・他=input）。③ flat_svg `appendProvenanceBadge(g,node,h)`＝provenance が doc/ai-assign/ai-draft のとき左下隅に小円＋グリフ（✓/▲/✎）。human・未設定はバッジなし。iso/webgl はスコープ外（props 無視）。
- **落とし穴と検証観点（今回すべて PASS。将来のリグレッション監視点として記録）**:
  - **props 素通しの前提＝DEFAULT_NODE に props を足さないこと**: normalize は `Object.assign({}, DEFAULT_NODE, {ports:[]}, n)`。もし DEFAULT_NODE に props を追加すると**全ノードに props が注入され後方互換が壊れる**（保存形式に空 props が湧く）。DEFAULT_NODE は `{type,w,h,layer,ports,collapsed}` のみに保つ。回帰は「props 非保有の既存図(Foundry)の保存形式に "props" が一切現れない」で監視。
  - **空 props の刈り取りは renderNodeProps の `set()` が担う（model 層ではない）**: `set(k,v)` は空値でキー削除し、`if(!Object.keys(obj.props).length) delete obj.props`。model.js の toJSON/projectToJSON は**空 ports しか刈らない**ので、空 props が編集UIから漏れると保存形式に `"props":{}` が残る。回帰は「全フィールド空→'props' in node === false かつ JSON に空 props 正規表現ヒットなし」。
  - **バッジ描画パスは2箇所**: flat_svg renderNode の (a) pictogram/actor 分岐（枠なし・early return 直前）と (b) 通常ノード末尾。**どちらか一方に append し忘れると特定 type だけバッジが出ない**死角。回帰は pictogram/actor と block/server/db を混在させ glyph 総数（✓2/▲1/✎2）で両パスを一度に検証。
  - **バッジ可読性**: 円 fill=--de-paper・stroke/glyph=--de-soft。ダークでも paper(暗)地に soft(中間グレー)グリフでコントラスト確保（目視 badges_zoom_dark で ✓ 明瞭）。V5 プレートラベルのような固定色化はしていない。
  - **インスペクタ field クロージャの textarea 対応**: `field(label,value,apply,tag,opts)` は tag='textarea' でも `document.createElement(tag)` + `i.value` で動く。change ごとに `renderInspector()` で DOM 再構築されるため、**プログラム操作時は各 setField 前に必ず select し直す**（実ユーザは選択維持で問題なし）。
- **検証方法**: verify.mjs「mbse2: provenance badges render for doc/ai-assign/ai-draft only (incl pictogram/actor)」「props edit round-trips via inspector (tags comma->array, textarea/select UIs)」「clearing all fields removes props entirely (no empty props in saved form)」「props NOT injected into props-less existing diagrams (backward compat)」「iso/webgl unaffected by props」。目視は badges_light/dark（Human・No props にバッジ無し）・badges_zoom_light/dark（✓ グリフ明瞭）。

## 2026-07-19 (MBSE Stage 3) 型付き意味関係 edge.rel（新面・回帰ガードを先行敷設。今回すべて PASS）
- **変更点（バグではなく後方互換のスキーマ拡張）**: ① model.js に `REL_PRESETS`（rel→既存 EDGE_PRESETS 名の写像）/`REL_NAMES` を export。語彙=flow/realizes/generalizes/composes/aggregates/associates/depends/satisfies/verifies/refines/allocates/traces/signal/bus/itemFlow。② normalize のエッジ展開を `EDGE_PRESETS[e.preset || (e.rel ? REL_PRESETS[e.rel] : undefined)]` に変更。③ validate に「未知 rel は warning（見た目既定）」追加。④ schema/diagram.schema.json の edge に任意 `rel` enum 追加。⑤ editor.js インスペクタ先頭に `rel（型付き関係）` select（選択で `Object.assign(obj,{arrowStart:'none',arrowEnd:'none',line:'solid'},EDGE_PRESETS[REL_PRESETS[rel]])` を即適用し `delete obj.preset`）、関係パネル表示を `e.rel||e.preset||…` に更新。
- **導出順の要（後方互換の生命線）**: rel を持たないエッジでは `e.preset || (e.rel?…: undefined)` が `e.preset || undefined` = `e.preset` に畳まれ、**変更前の `EDGE_PRESETS[e.preset]` とバイト等価**。だから既存図（rel/preset 無しは default arrow end、preset 有りはその見た目）は一切変わらない。回帰は「rel-less 既存図(Foundry)の保存形式に "rel" が現れない」で監視。
- **rel→見た目は preset 経由で一元化**: `EDGE_PRESETS[REL_PRESETS[rel]]` は対応 preset を明示した場合と**同一オブジェクト**を引く＝両者の arrowStart/arrowEnd/line は必ず一致。realization は preset に arrowStart が無い→normalize/editor とも後段で 'none' 補完され一致（editor 側は `{arrowStart:'none',…}` を先に置くので同結果）。
- **意味データと見た目の分離**: normalize は rel を**削除しない**（structuredClone で保持）。見た目だけ preset 経由で導出。だから rel は SysML 的意味（satisfy/verify/trace の区別）を保持しつつ、見た目は共有できる。**satisfies/verifies/refines/allocates/traces は 5 つとも dependency（破線＋開矢 arrow-open）を共有**し、区別は rel 名（関係パネル/JSON）が担う。
- **明示 preset 優先の順序**: 同一エッジに rel と preset を両指定すると `e.preset` が truthy で勝つ（見た目は preset、rel データは残る）。エディタ操作では rel select が `delete obj.preset`、preset/arrow select が `delete obj.preset` 等で相互に上書き＝最後の操作が見た目を決める（rel は明示消去しない限り残る）。
- **未知 rel の安全弁**: 語彙外 rel は `REL_PRESETS[rel]===undefined`→`EDGE_PRESETS[undefined]===undefined`→preset 展開スキップ→旧 arrow 後方互換で default arrow end。validate が warning を1件出すが errors=0 で描画は壊れない。
- **3投影とも rel 由来の線種が効く**: 見た目は model 層（arrowStart/arrowEnd/line）に落ちるので flat/iso/webgl すべてで realizes=破線三角/composes=菱形/satisfies=破線開矢/associates=無矢印が描かれる（目視: s3_flat_light/dark・s3_iso_light・s3_webgl_light）。ライト/ダーク両テーマ可読。
- **検証方法**: verify.mjs「mbse3: rel maps to same arrow/line as its explicit preset (all vocab) + rel preserved」「satisfies/verifies/refines/allocates/traces share dependency look」「explicit preset overrides rel-derived look (rel data still kept)」「unknown rel does not crash, falls back to default look」「rel NOT injected into rel-less existing diagrams」「inspector rel select changes look immediately + clears preset」「relations panel shows rel name + rel survives JSON round-trip」。

## 2026-07-19 (MBSE Stage 4.0) グローバル台帳のデータ面（UIなし・後方互換）— no-op 不変条件の作り方
- **変更点（バグではなくデータ面のスキーマ拡張。UI はまだ無い。回帰ガードを先行敷設）**: project に `entities[]`(id/type/name/sublabel/icon/shape3d/parent/props)・`relations[]`(id/rel/from/to/props)、node に任意 `entityId`・edge に任意 `relationId`。`normalizeProject` が台帳を取り込み `resolveLedger()` で表示フィールドを台帳から**実体化**（override 未指定キーのみ）、`buildIndex()` で派生 Map インデックスを `proj.index` に構築。`projectToJSON`/`toJSON` が実体化と `__*` を剥がす。
- **最重要ハードゲート＝台帳を持たない既存図のラウンドトリップが S4.0 前と完全一致（no-op）**。この不変条件を成立させている実装上の勘所（＝将来ここを壊すと後方互換が壊れる見張り点）:
  - **台帳が空ならキー自体を出さない**: `projectToJSON` は `if(out.entities && !out.entities.length) delete out.entities`（relations も同様）。空配列を書き出すと既存 JSON に `"entities":[]` が湧いてバイト不一致になる。**normalizeProject は常に `proj.entities=[]` を載せる**（in-memory は必ず持つ）が、シリアライズで空なら消す。この非対称が no-op の要。
  - **派生インデックスはクローン前に除外**: `const {index, ...rest}=proj; structuredClone(rest)`。index は Map 群なので structuredClone は通るが、**分割代入で外さないと保存 JSON に `"index":{...}` が出る**。さらに index の各キー(entities/occurrences/…)は Map→`{}` にシリアライズされるので、`JSON.stringify(proj)` は `"occurrences"` 等を含む（in-memory を生 stringify してはいけない＝**保存は必ず projectToJSON 経由**。editor の save/autosave/history は全て projectToJSON を通す。JSON タブは `toJSON(model)` で単図を剥がす）。
  - **実体化フィールドは `__inherited`/`__inheritedProps`/`__inheritedRel` マーカーで剥がす**: resolveLedger が「台帳から埋めたキー名」を配列で記録し、stripLedgerArtifacts がそのキーだけ削除して素の JSON へ戻す。**override（node に明示済み）のキーは inh に入らない＝剥がされず残る**。だから entityId/relationId は残り実体化ラベルは消える。
  - **dangling は warning（error にしない）**: entityId/relationId が台帳に無くても validateProject は errors=0・warnings のみ。resolveLedger は `if(!ent) continue`（node の素の値で graceful 描画）。重複 entity.id/relation.id だけ error。AI 編集途中の不完全 JSON もロード可能に保つ設計。
  - **二重往復でバイト安定を必ず確認**: `projectToJSON(normalizeProject(JSON.parse(json1)))===json1`。実体化→剥がし→再実体化→再剥がしが安定することの唯一の証明。
- **検証で確認した事実**: 既存 example 4種＋サンプル構造図 すべてで、S4.0 model.js と HEAD(pre-S4.0) model.js の projectToJSON 出力が**バイト完全一致**（scratchpad/s40_byteid.mjs で確認）。entity-backed モデルは flat/iso/webgl×ライト/ダークで実描画・page error 0（materialize=label←name/type/icon/sublabel/props、override 優先、dangling は素値、relationId→realizes=破線 triangle-open、doc provenance バッジ継承）。占有 2 図の occurrencesOf=2。
- **検証方法**: verify.mjs「s40: ledger-less diagrams serialize with NO entities/relations/index/__ (no-op hard gate)」「byte-stable across double pass」「derived index is Maps in-memory but never serialized」「entity-backed nodes materialize … override wins; dangling graceful; relationId derives look」「projectToJSON strips materialized fields + __ but keeps entityId/relationId + ledger; byte-stable」「trace helpers … resolve via derived index」「validateProject flags duplicate ids as error, dangling refs as warning」「s40(browser): entity-backed project renders … iso/webgl no crash; JSON tab clean」。目視は ent_flat/iso/webgl_light・ent_webgl_dark（server ピクトグラム+core sublabel+doc ✓ バッジ・realization 破線・override 名・3D 無クラッシュ）。
- **既存テストの更新（バグではなく仕様追従）**: Stage1 の「MBSE UI state does not leak」は in-memory `ed.project` のキーが `['diagrams','project']` である前提だったが、S4.0 で `['diagrams','entities','index','project','relations']` が正となった（entities/relations は台帳なし図では空・index は Map＝保存されない）。アサーションを新シェイプへ更新し、加えて台帳なし図で `entLen===0 && relLen===0`（データ注入なし）を確認するよう強化。**保存形式(projectToJSON)の no-op は上記 s40 node 検証が本丸**。

## 2026-07-19 (MBSE Stage 4.1) 読取専用トレースUI（renderEntityTrace / jumpToOccurrence）（新面・回帰ガードを先行敷設。今回すべて PASS）
- **変更点（バグではなく S4.0 台帳データ面の上に載せた UI のみ。保存形式は不変）**: editor.js の import に `entityById/occurrencesOf/relationsOf/entitiesOf` を追加。`renderInspector` のノード分岐末尾に `renderEntityTrace(box,obj)`。entityId を持つノード選択時、右 props ペインへ「エンティティ・トレース」見出し＋entity id/name、**出現（Used in）**=`occurrencesOf` の全 {diagramId,nodeId}（`.de-relations[data-role="trace-occurrences"]`、現ノードは `◉`＋`.current`・他は `↗`、クリックで `jumpToOccurrence`）、**関係台帳**=`relationsOf` の型付き関係（`[data-role="trace-relations"]`、`→/←` 相手entity名 rel名、クリックで相手出現図へ）。
- **導出と後方互換の要（将来ここを壊すと露見しにくい死角）**:
  - **entityId なしは即 return＝非表示が後方互換の生命線**: `renderEntityTrace` 先頭 `if(!node.entityId) return`。既存 example(acc_sab/foundry/uml/drilldown)・サンプル構造図 は entityId を持たない → 見出しも `[data-role="trace-occurrences"]` も一切出ない。S1-3 の props/関係パネル(`.de-relations[data-role="relations"]`)は継続する。回帰は「entityId-less 図でノード選択 → trace 見出し無し・trace-occurrences 無し・relations パネルは在る」で監視。**trace-occurrences と relations は別 data-role**（前者=台帳横断・後者=図内エッジ）なので混同しないこと。
  - **jumpToOccurrence は「図切替 → 選択」の順序が不可分**: `if(diagramId!==this.currentId) this.goToDiagram(diagramId); if(nodeById(this.model,nodeId)) this.select({kind:'node',id})`。goToDiagram が `this.model` を対象図へ差し替えた**後で** nodeById を引く（先に select すると旧 model のノードを見て外す）。回帰は「↗ 出現行クリックで currentId が別図へ・selection がその図のノード id」で検証。
  - **グレースフル2種**: ① dangling entityId（台帳に無い）は `entityById→null` で「未配置」ミュート表示し return（見出しは出るが出現リストは作らない・例外なし）。② 関係台帳の相手エンティティが**どの図にも未配置**なら `occurrencesOf(other).length===0` で行を `disabled`＝クリック不能（クラッシュ無し）。回帰は「GHOST ノードで未配置表示・trace-occurrences 無し・相手未配置(E3)の関係行 disabled でクリックしても currentId 不変」。
  - **同一 entity を2図に配置すると occurrencesOf=2**: これが「Used in」の意味。現在ノードだけ `.current`＋`◉`、他図は `↗`。関係行の相手ジャンプは**現在図優先**（`oOcc.find(o=>o.diagramId===currentId)||oOcc[0]`）。
- **検証で確認した事実**: 同一 entity(E1) を d1/d2 に配置＋関係 R1(realizes E1→E2)/R2(depends E1→E3, E3 未配置) の editable プロジェクトで、n1(E1) 選択→見出し・`entity: E1（Foundation）`・出現2行(◉ Diagram One/↗ Diagram Two)・関係台帳2行(realizes Ledger 有効/depends Orphan disabled)。↗ 行→d2/m1 選択、realizes 行→d1/n2 選択。GHOST ノードは未配置表示のみ。page error 0（light/dark 両テーマ）。目視 s41_tracepanel_light/dark/darktheme.png で ◉ 現在行ハイライト・disabled 行ミュートを確認。サンプル構造図(?src http) は trace 見出し無し・relations パネル継続。
- **検証方法**: verify.mjs「mbse41: entity-backed node shows trace heading + id/name + 2 occurrences (◉ current / ↗ other) + typed relations」「occurrence ↗ row jumps across diagrams (goToDiagram then select node)」「relation-row click jumps to counterpart entity occurrence」「dangling entityId shows 未配置 gracefully + unplaced relation row disabled/no-op」「NO trace UI on entityId-less existing diagrams; S1-3 relations panel still present」。

## 2026-07-19 (MBSE Stage 4.2) エンティティ階層ツリー＋検索ブラウザ（editor.js + theme.css のみ・保存形式不変。今回すべて PASS）
- **変更点（バグではなく S4.0/4.1 台帳の上に載せた閲覧 UI のみ。保存形式は不変）**: buildUI が左サイドバー最上部に「エンティティ台帳」`.de-entsec`（既定 `.de-collapsed`）を新設＝検索 input `[data-role="entity-search"]` ＋階層ツリー `.de-enttree[data-role="entity-tree"]`。`renderEntityTree()` が台帳空なら collapsed（非表示）、ありなら `rootEntities`→`childEntities` を **visited 付き再帰**で描画（字下げ `8+depth*14`px）。各行 `.de-entrow[data-entity]` = name `.de-entname` ＋出現数バッジ `.de-entcount`(`·N`)。クリックで `jumpToEntity`（`occurrencesOf` 初出・現在図優先へ `jumpToOccurrence`／未配置は `setStatus`）。検索文字ありは name/id 部分一致のフラット絞り込み（先頭200件）。`refreshChrome` から呼ばれる。
- **落とし穴と検証観点（将来のリグレッション監視点）**:
  - **cycle 安全の要＝visited セット＋取り残しフラット追加**: `walk(e,depth)` は `visited.has(e.id)` で即 return し `childEntities` を再帰。相互 parent（A.parent=B, B.parent=A）では `rootEntities` が両方を除外し（両者とも有効 parent 持ち＝root でない）walk が一切走らないが、末尾の `for(const e of ents) if(!visited.has(e.id))` フォールバックが**各エンティティを1回だけフラット(depth0)追加**する。結果ハングせず 7 entity が unique 7・各1回。**このフォールバックを消すと cycle 内 entity がツリーから消える**（見張り点）。
  - **root 判定は `rootEntities` = parent 無し **または** dangling parent**（`!e.parent || !entityById(proj,e.parent)`）。dangling parent（存在しない親 ID）は root 扱いで depth0 に出る＝AI 編集途中の不完全台帳でも取り残されない。回帰は E-dp(parent='NOPE') が pl=8 で root、E-sub/E-leaf が字下げ(22/36)であることを確認。
  - **出現数バッジは `occurrencesOf(proj,id).length`**＝同一 entity を2図に配置すると `·2`。派生 index 由来なので `buildIndex` が occurrences を張っていることが前提。回帰は E-sub を d1/d2 両方に置き `·2`、未配置 E-leaf が `·0`。
  - **jumpToEntity の現在図優先**: `occ.find(o=>o.diagramId===this.currentId)||occ[0]`。現在 d2 で E-sub をクリックすると d1 ではなく d2/m1 に着地。未配置クリックは `setStatus` のみで**遷移しない・例外なし**（currentId 不変）。
  - **【後方互換・最重要】台帳空は `.de-collapsed`（display:none / offsetParent null）で非表示**: 既存 example（acc_sab/foundry/uml/drilldown）・サンプル構造図(?src) は `entities` を持たない → セクションが**表示されない**。S1–S4.1・保存形式は不変。回帰は Foundry と サンプル構造図 ?src で collapsed かつ offsetParent null を確認。
  - **（latent smell・現状ユーザ非可視）`renderEntityTree` は台帳空のとき `if(!ents.length) return` で **entTree を clear せず**早期 return する**。ゆえに台帳あり図→台帳なし図へ切替えると**旧エンティティ行が hidden(.de-collapsed) な DOM に残留**（Foundry ロード後も rows>0）。`.de-collapsed` が display:none なので**ユーザには見えず**後方互換は保たれる（実測 disp='none'/offsetParent null）。ただし将来 `.de-collapsed` の隠蔽が外れたり別経路で entSec を可視化すると**古い entity 行が露出する**死角。恒久対策案（プロダクト側・未実装）: 空でも `this.entTree.textContent=''` してから return。**回帰は「collapsed かつ非表示(offsetParent null)」を契約として断言**し、rows==0 は現状 FAIL になるため断言しない（スイートを割らない選択）。
- **検証で確認した事実**: 3階層(E-root→E-sub→E-leaf)＋別 root(E-alt)＋dangling parent(E-dp)＋相互 cycle(E-cycA/B) の editable プロジェクトで、ツリー7行 unique7・字下げ(8/22/36)・出現数バッジ(E-sub ·2 / 他 ·1,·0)・cycle ハングなし。検索 'sub'→E-sub 1件フラット(pl8)・クリアで7行復帰。E-sub クリック(現在 d2)→d2/m1、E-root クリック→d1/n1、未配置 E-leaf クリック→無遷移。Foundry/サンプル構造図 ?src で entSec 非表示。ライト/ダーク・モバイル(390x844 hasTouch ☰ overlay)で崩れなし・page error 0。目視 s42_tree_light/dark・s42_search_light・s42_mobile・s42_sample_darkOS。
- **検証方法**: verify.mjs「mbse42: entity ledger tree renders hierarchy with indentation + occurrence badges (multi-placed = ·2)」「cycle-safe (mutual parent) + root detection」「search flattens to name/id substring matches; clear returns to full hierarchy」「placed entity click jumps to occurrence (current-diagram-first); unplaced entity click = no navigation + status only」「ledger-less diagrams (Foundry + サンプル構造図 ?src) keep .de-entsec collapsed AND not visible」。

## 2026-07-19 (MBSE Stage 4.3) Promote（node→entity / edge→relation ＋ de-dup 統合）（新面・回帰ガードを先行敷設。今回すべて PASS）
- **変更点（バグではなく S4.0–4.2 台帳の上に載せた「昇格」書込み UI。保存形式は不変）**: editor.js import に `entityFreshId/relationFreshId`。① `rebuildLedger()`＝`normalizeProject(JSON.parse(projectToJSON(this.project)))` でプロジェクト全体を再構築（`proj.index`・実体化を張り直す）→現在図(`openDiagram(cur)`)と選択(`select(sel)` が残存すれば)を復元→`pushHistory`。② `promoteNodeToEntity`＝`entityFreshId`採番→entity{id,type:node.type,name:node.label||node.id,+sublabel/icon/shape3d/props}を`proj.entities`へ push・`node.entityId`設定・**実体化フィールド(label/type/sublabel/icon/shape3d/props)を node から delete**→rebuildLedger。③ de-dup＝`findSimilarNodes`(同名 label=name・同型 type・entityId 無し・全図)を「統合候補」に列挙、`mergeNodeIntoEntity`＝候補に entityId 付与・照合キー label/type だけ剥がす(sublabel/icon 等は override 保持)→rebuildLedger。④ `promoteEdgeToRelation`＝両端ノードが entityId を持つときのみ有効(無ければ button disabled+title)・`relationFreshId`→relation{id,from,to,rel?}を push・`edge.relationId`設定・rel 継承なら`edge.rel`剥がし→rebuildLedger。
- **昇格＝「剥がし」でバイト安定（最重要の勘所）**: promote/merge は実体化される値を node/edge から delete してから rebuildLedger する。だから保存 JSON(projectToJSON)は**昇格ノード=entityId のみ**(label/type/sublabel/icon/props 無し)・**entity 側が name 等を1件保持**＝二重化ゼロ。`projectToJSON(normalizeProject(json))===json` が二重往復で安定(S4.0 の materialize→strip 冪等の上に乗る)。**回帰の落とし穴**: 統合直後の **live モデル**ノードは rebuildLedger の再実体化で label/type が**戻る**(＝描画は名前のまま)。「剥がれた」ことを検証するなら **live モデルでなく保存 JSON(`ed.hist[histIdx].json`)を見る**こと。live で `'label' in node` を見ると常に true で誤 FAIL する(実際に踏んだ)。
- **de-dup の照合キーと誤マージ防止**: 候補は `(n.label||'')===(ent.name||'')` かつ `(n.type||'block')===(ent.type||'block')` かつ entityId 無しのみ。**異名/異型は候補に出ない**(誤マージ防止)。opt-in＝「統合」ボタン押下でのみ実行(自動統合しない)。統合後 occurrencesOf=2、sublabel/icon の個別差は override として残る。
- **edge 昇格は両端 entityId が前提**: `nodeById(this.model, edge.from.split(':')[0])` の entityId を両端で要求。未昇格なら button disabled＋理由 title(押しても no-op)。昇格済みは「台帳関係: <id>」表示。rel は relation へ移し edge からは剥がすが、見た目(arrow/line)は元々常時シリアライズ＝realizes の破線 triangle-open は不変。
- **undo は全体スナップショットで自動可逆**: rebuildLedger 末尾の `pushHistory` が projectToJSON 全体を積むので、昇格/統合/edge 昇格いずれも直後の `undo` で直前スナップショットへ **byte 完全復帰**(entities/relations と entityId/relationId が消え node/edge が図ローカルへ)。特別な逆操作は不要。
- **rebuildLedger は openDiagram 経由で mountRenderer を通す→テーマ保持を確認済み**: `meta.theme`(=◐ Theme トグルが `mono-dark` を書く先)は projectToJSON に載るので再構築で生存。ダークで昇格してもライトに戻らない(過去の「loadProject でテーマがリセットされる」型の死角を promote 経路でも塞いだ確認)。ただし **redo/undo で theme トグル**より前のスナップショットへ戻ると当時のテーマ(＝light)になるのは正しい挙動(混同しないこと)。
- **後方互換(最重要の見張り)**: ledger-less(サンプル構造図 ?src・既存 example)は node/edge 選択で昇格ボタンが**出る**が、押さない限り entities/relations は空＝保存形式に変化なし・二重往復 byte 安定。rebuildLedger は promote/merge が entity を1件追加した後にしか呼ばれない設計なので「台帳空で rebuildLedger」は実際には起きないが、その no-op 不変条件は ledger-less の `projectToJSON(normalizeProject(json))===json`(S4.0 ハードゲート)が担保する。
- **（documented・非バグ）label 無しノードの昇格は entity.name=node.id フォールバック**: `name: node.label || node.id`。ラベル未設定ノード(flat は `if(node.label)` guard で無表示)を昇格すると entity 名に id が入り、実体化で `node.label=id` になって**blank→id が可視化**する。エンティティは名前必須なので許容(opt-in の意図的挙動)。回帰は `entName===node.id` を断言して将来のフォールバック変更を検知する(FAIL させない)。
- **検証で確認した事実**: 2 図・同名同型 m1/異型 m2/異名 m3 の editable プロジェクトで、n1 昇格→entities+1・entityId=E-1・保存ノードは entityId のみ(materialized 全剥がし)・描画 texts 不変(Alpha/core/✓/Beta)・trace 見出し出現・byte 安定(double pass)。de-dup 候補は m1 のみ(m2/m3 除外)・統合で occ=2・保存で label/type 剥がれ variant override 残存・live は Alpha 復元。edge は n2 未昇格で disabled→n2 昇格で有効→relations+1・R-1(from E-1 to E-2 rel realizes)・見た目 dashed/triangle-open 不変・「台帳関係」表示。undo で台帳空・node 図ローカルへ完全復帰。ダーク昇格でダーク保持。ledger-less(サンプル構造図 ?src)は昇格ボタン有・entities/relations 空・byte 安定。page error 0(light/dark)。目視 s43_pre/promoted/edgepromoted_light・s43_darktheme_real(ダークで entity 台帳ツリー Alpha ·1・ノード描画不変・台帳関係 R-1)。
- **検証方法**: verify.mjs「mbse43: node promote creates entity (+1)…strips materialized fields…render unchanged, trace appears」「promoted project serializes byte-stable across double pass」「de-dup lists ONLY same-name+type…merge → occurrencesOf=2, saved node strips match-keys…live render restored」「edge promote disabled until both ends are entities; then relations+1…look unchanged, 台帳関係 label」「undo fully reverts promote/merge/edge」「dark theme survives promote (rebuildLedger preserves meta.theme)」「label-less node promote falls back to entity.name = node.id」「ledger-less (サンプル構造図 ?src) shows promote button but injects NO entities/relations until pressed; ledger-less round-trip byte-stable (rebuildLedger no-op invariant)」。

## 2026-07-19 (MBSE Stage 4.4) 台帳の編集（ledgerField → rebuildLedger で全出現伝播）＋ 未修正バグ1件（赤ガード）
- **変更点（バグではなく S4.0–4.3 台帳の上に載せた編集 UI。保存形式は不変・後方互換）**: editor.js のみ。① `ledgerField(box,label,value,apply,tag,opts)`＝change で `apply(v)` 後に `rebuildLedger()`（projectToJSON→normalizeProject 再構築）。② `renderEntityEditor(box,node)`（node.entityId 時）＝「台帳エンティティ（全図に反映）」h3 以下で entity の name/type/parent(他entity select)/props(provenance/status/description) を編集→全図の出現へ一斉反映。③ `renderRelationEditor(box,edge)`（edge.relationId 時、renderEdgePromote から呼ぶ）＝「台帳関係（全図に反映）」h3 ＋ `.de-help` の `R-id: from名→to名` ＋ rel select。
- **検証で確認した事実（PASS）**: 同一 entity E-1 を d1(n1)/d2(m1) に配置＋relation R-1(realizes)。名称編集 Alpha→AlphaRenamed で**両図の出現ノード label が一斉更新**・保存は entity.name のみ更新＝node は entityId のみ（label 二重化なし）・二重往復 byte 安定。type 編集(server→db)は両図の materialized type 更新。provenance=doc 編集で**両図に ✓ 来歴バッジ**。parent(E-1→E-2 子) で台帳ツリー字下げが 8→22。編集後も選択保持（node:n1 / edge:e1）。ledger-less(Foundry) は node/edge 選択で台帳エディタ見出しが出ず保存に entities/relations 無し。page error 0。目視 s44_d1_enteditor_light（Alpha★・core・✓ バッジ・台帳ツリー ·2）／s44_d2_propagated_light（別図の出現も Alpha★・✓ 反映）／s44_releditor_light（台帳関係 h3・R-1: Alpha★→Beta・rel select）。
- **【未修正バグ・赤ガード】relation の rel を編集しても edge の見た目(arrow/line)が新 rel に再導出されない**:
  - **症状**: relationId 付き edge を選び「台帳関係」の rel を realizes→composes に変更すると、relation.rel と関係名表示・保存 JSON は composes に更新される（データは正しい）が、**edge の arrow/line は realizes のまま（triangle-open/dashed）**で composition(diamond/none/solid)にならない。task claim「rel を変更→見た目が更新」が半分しか満たされない（データ○・見た目×）。
  - **根本原因**: `stripLedgerArtifacts`(model.js:342-345) は `__inheritedRel` の `edge.rel` は剥がすが、resolveLedger が rel から導出した `arrowStart/arrowEnd/line` は**剥がさない**。初回 normalize で導出された旧 look が保存 edge に焼き付き、次の rebuildLedger→再 normalize で resolveLedger(model.js:230) が「raw edge に arrow 明示あり」と判断して composes look の導出をスキップ→旧 look が固着。コメント「arrow/line は元々常時シリアライズされる」は非台帳 edge の契約だが、relationId-backed edge では rel 由来 look は**過渡的（strip 対象）にすべき**という不変条件が欠けている。S4.4 以前は relation の rel を後から編集する UI が無く到達不能だった潜在バグを、S4.4 の renderRelationEditor が露見させた。
  - **恒久対策（プロダクト側・未実装＝報告のみ）**: resolveLedger が rel から look を導出したとき `edge.__inheritedRelLook=true` を立て、stripLedgerArtifacts で `__inheritedRelLook` 時に arrowStart/arrowEnd/line も削除する（明示 override は line 230 のガードで元々導出対象外＝影響なし）。**注意**: これは relationId-backed edge の保存バイト形（arrow 3 フィールドが消える）を変えるので S4.0/S4.3 の byte golden 期待も追随更新が要る。**検証エージェントは修正せず赤ガードを先行敷設**。
  - **検証方法**: verify.mjs「mbse44: relation rel edit re-derives edge look to match new rel (composes=diamond/none/solid)」。データ側は別テスト「mbse44: relation rel edit updates ledger data …」で PASS を担保（見た目と分離）。
  - **✅ 適用済み（FIXED 2026-07-19）**: 上記「恒久対策」をプロダクトに適用。resolveLedger で rel 由来 look 導出時に `edge.__inheritedRelLook=true`、stripLedgerArtifacts で同フラグ時に arrowStart/arrowEnd/line を削除（model.js）。単体検証 6/6（realizes 導出→strip→composes 編集で diamond/none/solid 再導出・明示 override は非剥がしで保持・二重往復バイト安定）、スイート 84/84 PASS（赤ガードがグリーン化）。relationId-backed edge の保存形から arrow3フィールドが消えるが、committed example に relationId は無く実バイト影響なし（合成テストの golden のみ追随）。
- **検証ノウハウ（重複ラベルの罠）**: node インスペクタには **同じラベル文字列のフィールドが2組**ある＝node override の `type`/`provenance`/`rel（型付き関係）`（line 1090/renderNodeProps/1126）と、台帳の `type`/`provenance`/`rel`（renderEntityEditor/renderRelationEditor）。`querySelectorAll('label').find(text)` は先頭の node/edge 側を掴むため、台帳フィールドを叩くには**見出し h3（'台帳エンティティ'/'台帳関係'）以降・次 h3 まで**に scope した `ledgerFieldEl(box,heading,label)` を使う（verify.mjs に LEDGER_FIELD_FN として注入）。これを怠ると node override を編集して「entity 側が更新されない」と誤 FAIL する（実際に一度踏んだ）。
- **既存テストの更新（バグではなく仕様追従）**: S4.3「edge promote … 台帳関係 label shown」は S4.3 で `.de-help` に `台帳関係:<id>` を出していたが、S4.4 で `renderRelationEditor` が「台帳関係（全図に反映）」を**h3 見出し**へ移し `.de-help` は `R-id: from→to` に変わった。アサーションを「h3 に '台帳関係' ∧ .de-help に 'R-1'」へ更新（S4.0 の Stage1 テスト更新と同型の追従）。
- **（latent・非バグ）editor.js が `relationById` を import していない**: renderRelationEditor(line 1300) が `relationById` を使うが import 文（line 7-13）に無い。build.mjs は全 src を**単一スコープへ連結**し import/export を除去するため bundle 上は relationById(定義 line 446) がスコープ内＝**shipped artifact では ReferenceError にならず正常動作**。ただし editor.js を native ESM として単体 import すると壊れる潜在欠陥（プロダクト側で import 追加が望ましい・未修正）。

## 2026-07-18 検証ノウハウ（環境）
- Playwright は `playwright-core` + `executablePath:'/opt/pw-browsers/chromium'` + `--no-sandbox`
- `?src=` の fetch は **file:// では動かない** → verify.mjs 内蔵の静的 HTTP サーバ経由で検証する
- OS ダーク再現は `newPage({ colorScheme: 'dark' })`
- ビルド生成物の検証は必ず `node build.mjs` **後に** `interactive/index.html` に対して行う（src を直しても build 前の生成物は旧コード）
- E2E スクリプトを scratchpad に書き捨てない。恒久チェックはこのディレクトリの verify.mjs に集約する

## 2026-07-19 (サンプル構造図 に台帳投入 → スイート追従)

- **症状**: origin/main へのリベース後、サンプル構造図 に MBSE デモ台帳（entities 6/relations 3）を入れたことで、`sample` を「台帳なし example」と仮定していた 5 チェックが FAIL。
- **根本原因**: バックアップ互換系チェックが ledger-less fixture として `sample` をハードコードしていた／図ツリー行カウントが `.de-navrow` を全数集計していたが、entity 行 `entityRow` も `.de-navrow`(+`.de-entrow`) を共有するため サンプル構造図の entity 6 行が混入。
- **恒久対策（テスト側の仕様追従・プロダクト無改変）**: ① ledger-less no-op 系の断言対象を `foundry`/`acc_sab` へ振り替え（サンプル構造図は台帳ありへ）。② 図ツリー行カウントを `.de-navtree[data-role="nav-tree"] .de-navrow`（entity 行除外）へ scope。③ サンプル構造図の肯定回帰を追加＝entsec 可視・階層ツリー描画・E-tools/E-dg の出現2＋関係台帳・entityId ノードの label 不変・二重往復バイト安定。→ 88/88 PASS。
- **教訓**: **`.de-navrow` は図ツリーとエンティティツリーが共有**する。行数・存在断言は必ず `[data-role]` で親ツリーへ scope すること。fixture（example/共通認識図）に台帳を足すと ledger-less 前提のテストが動くので、ledger-less 断言は台帳を持たない example に固定する。

## 2026-07-19 (UI 整理) メニュー重複解消＋左上フォルダツリー化

- **変更**: ① ツールバーの図ドロップダウン(data-role=diagrams)/＋図/★entry を廃止し、図ナビを左サイドバーの図ツリーへ集約（+/★ はセクションヘッダ .de-sechead-acts の .de-btn-mini）。② 左上「エンティティ台帳」を「フォルダ」ツリーへ刷新＝各行にフォルダアイコン(.de-folder-ic svg=folder)、親行に展開折りたたみシェブロン(.de-chev[data-role=ent-toggle])、字下げ式を 8+d*14 → 6+d*15。③ サンプル構造図 に 複数のトップフォルダを folder entity として追加（overview の各ノードに entityId 紐付け）。
- **発見したバグ（折りたたみで子が消えない）→ 恒久修正**: renderEntityTree の walk が折りたたみ時に子を「walk しない」実装だったため、子が visited に付かず末尾の「取り残し（cycle 孤児回収）」ループが子を depth0 で再出現させていた。**修正＝walk に render 引数を追加し、render=false でも再帰して visited を必ず付ける**（折りたたみ子孫は visited 済＝取り残しで拾わない・描画のみ抑制）。取り残しは真の cycle 孤児のみに戻った。
- **教訓**: ツリーで「visited による重複防止」と「折りたたみによる描画抑制」を同じ再帰で扱うときは、**描画抑制しても visited は必ず付ける**（visited=到達済み、render=表示するか、を分離する）。分離しないと折りたたみ子が孤児回収で復活する。
- **検証**: verify.mjs「menu: toolbar diagram dropdown removed; 図 nav consolidated…」「folder-tree: rows show folder icon; parent chevron collapses children…」を追加。既存 mbse42/sample-ledger の字下げ pl(6/21/36)・0出現バッジ空文字・サンプル構造図の台帳 6→11 へ追従。90/90 PASS。

## 2026-07-19 (UI 刷新2) メニューバー＋アイコンバー＋左タブ＋右トグル＋リサイズ

- **変更**: ① フォルダ前シェブロン拡大(9→13px)。② 左上「フォルダ」→「Entity」・下部「図」→「Diagram」に改称、Entity と下部の上下比率を `.de-vsplit` ドラッグでリサイズ可(entSec の height を可変)。③ 最上部に `.de-menubar`(File/Edit/View/Help ドロップダウン)、Help→Manual は `.de-modal-overlay` のボックス表示。④ メニューバー下段に `.de-iconbar`(正方形 `.de-iconbtn`)＝旧ツールバー相当のクイックアクセス。⑤ 左下を `.de-lowarea` のタブ [Diagram|Palette](Palette=ADD NODE)。⑥ 右インスペクタは `makeInspectorCollapsible` で各 h3 見出し以下を `.de-inspsec`(head/ body)へ再構成しサブタイトル毎にトグル折りたたみ(開閉状態は inspSecClosed で再描画後も保持)。レイアウトを `.de-app` flex-row → flex-column[header, body] に再編。
- **検証で踏んだ落とし穴（テスト側の追従・大量）**: `.de-toolbar`→`.de-iconbar` 改称で projection ボタン等の全セレクタが失効→一括置換。テーマボタン名 `◐ Theme`→`◐`。**インスペクタの h3 が `.de-inspsec-head`(先頭にキャレット▾/▸ 付き)へ変わり、`querySelectorAll('h3')`＋完全一致が全滅**→`.de-inspsec-head`＋`includes` へ。台帳フィールド取得 `ledgerFieldEl` は「直下 children の H3 走査」→「`.de-inspsec` を head テキストで特定し body 内 label 探索」へ書換。`.de-tab` は左右2箇所に増えたのでカウントは `.de-jsonpanel .de-tab` へ scope。
- **教訓**: **大きな DOM 構造変更（見出しのラッピング・クラス改称・タブ増設）は既存セレクタを広範に壊す**。ヘッダは role/クラスで安定化し、テストは「直下 children 前提の走査」より「祖先クラス→子孫探索」で書くと再構成に強い。改称時は grep で旧クラス名（.de-toolbar 等）を洗い出してから一括置換する。
- **検証**: verify.mjs に `ui: menubar…+ icon toolbar + Diagram/Palette tabs + collapsible inspector + Manual modal` を追加。既存セレクタを新構造へ追従。91/91 PASS。

## 2026-07-19 (UI 微調整) Diagram ツリー化・3D プレートラベル正立/白文字・3D エッジ中心直線

- **Diagram 一覧**: 現在図ハイライトの黒背景を廃止（`.de-navrow.current` を accent-soft 背景＋太字へ）。図は link 親子で階層＝Entity と同形のツリー化（`renderDiagramTree`：ダイアグラムアイコン sitemap＋展開折りたたみ▾/▸＋字下げ、`diagCollapsed` で開閉保持）。entry マークは ★→ドア🚪（`.de-entrydoor`）。図タイトルは英語化（サンプル構造図 の meta.title）。
- **ヒント削除**: 「クリックで図へ移動」（Diagram タブ見出し）と flat の layer-hint「プレートをクリックでそのレイヤだけ表示」を撤去（全レイヤ view は nav バー無し＝back ボタンは単層 view のみ）。
- **3D プレートラベル**: グレー地/黒字→濃色チップ(#2e2e2e)/白字。**既定カメラ(θ=-45°)で逆さに見えた**のを面内 180°(`mesh.rotation.z=Math.PI`)で正立化。配置を論理(minX,minY)→**(maxX,maxY)＝画面視覚的左上**へ。
- **3D エッジ**: 頭頂接続＋カギ線/クロスレイヤ peak を廃止し、**オブジェクト中心どうしを直線(2点)で接続**（`nodeMid`＝標高中心を新設）。LineBasicMaterial の depthTest 既定 true で**オブジェクトが線に優先＝内側は自然に隠れる**。
- **検証の教訓**: レンダラの見た目仕様を変えると幾何アサーションが失効する。3D エッジ検証は「端点=nodeTop・cross peak・n>=3」→「端点=nodeMid・straight n===2・depthTest!==false」へ、プレートラベルは three(x,z)<center→>center へ、★検出は `.de-entrydoor` へ、layer-hint 存在チェックは非存在へ追従。**幾何アサーションは r.nodeMid/nodeTop/P など公開状態を使い、仕様変更に合わせて期待方向を反転**する。
- **検証**: 91/91 PASS。目視は r_3d.png（PUBLISH が左上・白字正立／中心直線エッジ）。

## 2026-07-20 (UI 微調整2) 3D プレートラベルを面から引き出しビルボード化・ドアアイコン白黒化

- **背景**: ①「Diagram のドアマーク🚪がカラーで雰囲気とマッチしない」→ 白黒 SVG アイコン化。②「3D プレート名を面に載せるのをやめ、引き出し線で邪魔しない空中へ引き出し 3D で読める様に」。
- **ドアアイコン白黒化**: icons.js に `door`(プリミティブ配列 line icon＝框の p パス＋敷居の l＋ノブの c)を追加。Diagram ツリーの entry マークと上部「表示中の図を入口に設定」ボタンを同一 `iconSVG(document,'door',N)` で描画（currentColor 追従＝テーマ両対応）。★/🚪 を全廃。
- **3D プレートラベルを引き出しビルボードへ**: 面に寝かせた `surfaceText`(平面メッシュ)を全廃（**未使用デッドコードとして削除**）。代わりにプレート角の内側(w,h の 15%)を起点に真上(elev+180)へ `plate-leader`(T.Line)を引き、終点に常時正対する `plate-label`(textSprite ピル=--de-paper 地/--de-ink 字)を置く。**面に載せない＝オブジェクトを邪魔しない・常に読める・逆さにならない**。textSprite ピルは ink↔paper が両テーマで反転する既存配色なのでダークでも可読(実測 contrast 14.33)。
- **検証の落とし穴（テスト側追従）**: プレートラベルが**平面メッシュ→スプライト**に変わったため、(a) `plate-label` 判定の `!o.isSprite`(メッシュ前提)→`o.isSprite` へ反転、ダーク contrast の bg 標本は**ピルの角が透明**なので `d[0]`(左上角＝透明黒)ではなく**左パディング内(width*6%, height/2)の地色**を採る。(b) 「on-plate メッシュでない・引き出し線がラベル数と一致」を新規断言(plateLabelMeshes===0 && plateLeaders===plateLabelSprites>0)。(c) 幾何は topLeft(x,z)判定→**pulledUp(ラベル three-y > プレート中心 y)** へ＝空中へ浮いた事を検証。
- **教訓**: **描画プリミティブの種別変更(Mesh↔Sprite)は `isSprite`/`isMesh` 分岐のテストを黙って失効させる**。種別で走査・断言している箇所は変更時に必ず洗う。透明角を持つピル型テクスチャからコントラストを測るときは**角ピクセルでなく塗りの内側**を bg 標本にする。
- **検証**: 91/91 PASS。目視は r_3d.png（PUBLISH/DEVELOPMENT/GOVERNANCE が引き出し線で空中に浮き、オブジェクトを隠さず読める）。

## 2026-07-20 (UI 微調整3) 3D プレートラベルを引き出しビルボード→天面「太字テキスト」へ差し戻し

- **背景**: 前段（微調整2）の引き出し線＋長丸ビルボードが「思ったよりダサい」との判断。要望＝**引き出し線と長丸（ピル地色）を廃止し、プレート天面の左上に太字・少し大きめの 3D 文字だけを描く**。
- **変更（`webgl_three.js`）**: `plate-leader`(引き出し線)＋`textSprite` ピルを廃止。`surfaceText` を「地色チップなし・`--de-ink` の太字(weight 800)・size 30・字間空け」の平面メッシュとして再定義し、天面に寝かせて(rotation.x=-π/2)既定カメラで正立(rotation.z=π)、論理(maxX,maxY)角=画面左上へ inset 配置。地色は付けない＝プレート天面 `--de-fill` に直接。ink↔fill は両テーマで反転するのでダークでも可読(実測 contrast 13.74)。
- **検証追従**: プレートラベルが**スプライト→メッシュ**へ戻ったので (a) 判定を `o.isSprite`→`o.isMesh`。(b) 引き出し線が無くなったので `plateLeaders===0` を断言(旧「引き出し線がラベル数と一致」を反転)。(c) 幾何は pulledUp(three-y>中心)→**topLeft(three x>中心.x かつ z>中心.z かつ y≈プレート標高=浮かせない)**。(d) ダーク contrast は地色チップが無いので「透明キャンバスの角」でなく **実際の文字画素(最も不透明な画素)を文字色**とし、地は `getComputedStyle` の `--de-fill` を canvas で RGB 解決して測る（テクスチャ内の擬似地色でなく「文字が実際に乗る面」で測る）。
- **教訓**: **同じ論点で仕様が二転三転する時こそ、幾何/種別アサーションを「新仕様の本質（種別・位置象限・浮上有無・実接地色との contrast）」で書き直す**。特にコントラスト検証は「テクスチャ内の地色」ではなく「実際に文字が乗る面の色」を標本にすると、地色チップの有無に依存せず正しく可読性を測れる。`isSprite`/`isMesh` で走査・断言している箇所は描画プリミティブ変更のたびに必ず洗う（微調整2 の教訓の再確認）。
- **検証**: 91/91 PASS。目視は r_3d_light.png / r_3d_dark.png（PUBLISH 等が天面左上に太字で正立・地色なし・両テーマ可読）。

## 2026-09-13 (G1) graph 主体のデータ層 — 旧 entities/relations を graph.nodes/edges へ反転（GRAPH_CONTRACT §1/§2/§6）

- **変更（バグではなくデータ層の反転。レンダラ 3 種・エディタ UI は無改修）**: `model.js` の正本を
  `proj.graph.nodes` / `proj.graph.edges` に移し、旧 `entities`/`relations` は**ロード時に受理して graph へ畳む別名**へ降格。
  保存（`projectToJSON`/`toJSON`）は**常に `graph.*`**（旧キーは書かない＝一度開いて保存すれば自動移行）。
  さらに view 側へ `select{roots,depth,types,rels,neighborsOf,hops}`（graph からノード/エッジを合成）と
  `layout{algorithm,…}`（x/y 未指定ノードだけ自動配置）を追加。schema/project.schema.json と MIGRATION.md Part 4 に追記。
- **後方互換を成立させている勘所（＝将来ここを壊すと互換が壊れる見張り点）**:
  - **`proj.entities` / `proj.relations` は `proj.graph.nodes/edges` への「同一配列参照」エイリアス**。
    editor の `proj.entities.push(...)`（promote）も verify の `ed.project.entities.length` も**無改修で graph に届く**。
    `structuredClone` は**参照の共有を保つ**ので、`projectToJSON` 内で clone してから `delete out.entities` しても
    `out.graph.nodes` は生き残る。ここをコピーに変えると promote が graph に入らなくなる。
  - **空 graph はキーごと出さない**（S4.0 の「空台帳なら entities キーを出さない」と同型の非対称）。
    これが無いと台帳を持たない既存 JSON に `"graph":{"nodes":[],"edges":[]}` が湧いてバイト不一致になる。
  - **派生は 3 種のマーカーで剥がす**: `__derived`（select 由来のノード/エッジ＝保存時に**行ごと除去**）・
    `__autoPos`（layout/格子が入れた x/y＝**値だけ除去**）・`__derivedEntityId`（手置きノードへ補った entityId）。
    S4.0 の `__inherited*` と同じ「埋めたものを覚えて剥がす」設計。これで派生物が保存 JSON に二重化しない。
  - **派生 → 台帳実体化 → レイアウト、の順**（契約は「台帳実体化の後」と読めるが、逆順だと派生ノードが
    graph の name/type/icon/props を実体化できずラベル無しで描かれる）。派生ノードは `rawDiagrams` に居ないので
    `resolveLedger` が「明示指定ゼロ」と判定し全フィールドを継承扱いにする＝既存の strip 経路にそのまま乗る。
- **落とし穴**:
  - **`validate()` の x/y 必須が select/layout と衝突する**。x/y を layout に任せる図は raw に x/y が無いので
    従来のままだと error になりロード不能。**`select` か `layout` を持つ図に限り warning へ降格**した（他は据え置き）。
  - **`validateProject` では graph.nodes と旧 entities を「畳まずに」連結**する。normalizeProject 側の
    `mergeById`（先勝ちで重複 id を落とす）をそのまま使うと**「ID重複」error を検出できなくなる**（一度踏んだ）。
  - **レイアウト・エンジンの解決は同期でなければならない**（`normalizeProject` が同期）。`import()` は非同期なので
    ① バンドル同一スコープの `layoutGraph`（`typeof` は未宣言識別子でも例外にならない）② `globalThis` ③ 1 回だけの
    動的 import プローブ、の 3 段。**どれも取れなければ決定的な格子詰め**へ落として NaN 座標を作らない
    （G2 の `layout_algos.js` 未着でも 3 レンダラが壊れない＝分割納品の接合点）。
  - **「エンジン不在」のテストは失敗エンジンの注入で書く**。`src/layout_algos.js` は G2 が同ツリーへ置くので、
    「モジュールが無いこと」を前提にしたテストは相手の納品で勝手に落ちる。`setLayoutEngine(()=>{throw})` と
    `setLayoutEngine(()=>new Map())` を注入してフォールバック経路を**明示的に**踏ませる。
- **既存テストの追従（仕様変更＝保存形式が graph.* になったため・プロダクトのバグではない）**:
  in-memory キーは `['diagrams','entities','graph','index','project','relations']`、保存 JSON の断言は
  `saved.entities[0]` → `saved.graph.nodes[0]`、`saved.relations.find()` → `saved.graph.edges.find()`、
  ledger-less の clean 断言に `!('graph' in parsed)` を追加。
- **【別件・fixture ドリフト 4 件を同時修正】**: サンプル構造図 の台帳が 11 ent/3 rel → **13/5**
  （E-ra・E-x2 追加、commit 823029e 2026-09-13）に増えていたのに、2026-08-10 が最後の verify.mjs が
  旧カウントを断言していて 4 件 FAIL していた（G1 とは無関係の先行赤）。**E-x2 は親を持たない 2 つ目のルート**なので
  `rootEntities` の断言も `['E-repo','E-x2']` へ、E-top の子は 3 つになったので折りたたみ差分も `-2` → `-3` へ追従。
  → **教訓（再掲・2026-07-19 と同じ轍）**: 共通認識図 サンプル構造図 は他ワークストリームが日常的に増やす。
  ここを fixture にする断言は**件数ではなく性質**（「E-dg が 2 図に出現する」等）で書くのが望ましい。
- **検証**: verify.mjs に G1 セクション（11 チェック）を追加し **102/102 PASS**（従来 91＋新規 11）。
  内訳: ①旧 entities/relations JSON が読めて同一参照エイリアスが立ち graph.* で保存される ②examples/* ＋
  サンプル構造図 全 5 件が**三重パスまでバイト安定**・`"__` 漏れなし ③台帳ありは graph へ移行・台帳なしは graph キー無し
  ④`select{roots,depth}` の派生（id=graph id・entityId/relationId・既定 w/h・自動 x/y・name/type 実体化）
  ⑤`neighborsOf/hops`（無向 BFS・hops 2 まで）と `types`/`rels` フィルタ ⑥同 id の手置きノードが派生に勝つ（x/y 保持・
  不足分だけ graph から補完） ⑦保存に派生ノード/エッジ・`__autoPos` の x/y・補填 entityId が出ない／select/layout 宣言と
  graph は残る ⑧layout フックの呼び出し契約 `layoutGraph(nodes,edges,opts)→Map<id,{x,y}>`（nodes は {id,w,h,parent}、
  opts は既定 direction=TB/nodeSep=40/rankSep=90/seed=1/hierarchyRel=contains で合流）・手置き x/y は不動・保存で剥がれる
  ⑨エンジン不在/失敗/空 Map は決定的格子へフォールバック ⑩select の参照切れは warning・never error
  ⑪派生ノードが **flat/iso/webgl の 3 投影で通常ノードとして描画**され page error 0・JSON タブにも保存にも出ない。
  併せて G2 `src/layout_algos.js`（tree/layered/force/grid/radial 全アルゴリズム）と G3 `bin/extract.mjs` 出力
  （868 nodes / 1321 edges・3 view）を実際に流して統合を確認（errors 0・バイト安定）。

## 2026-09-14 (G4) select.connectedOnly・View▸Layout メニュー・抽出器 id の ':' 衝突を修正（G1/G2/G3 統合）

- **症状（統合して初めて可視化した実データバグ）**: `実データの大きい構造図` を
  実際に描画すると `Imports` が **849 nodes / 114 edges**、`Publishes` が **868 nodes / 8 edges** と、
  孤立ノードが画面を埋め尽くす。rel だけで絞る `select`（roots/neighborsOf 無し）は「その rel を1本も
  持たない graph 全ノード」まで丸ごと derive してしまうため（`selectNodeIds` は roots/neighborsOf が
  無ければ **graph 全ノードが母集合**になる仕様＝そこへ rel フィルタは掛かるが「エッジを持つか」は
  見ない）。`Directory (depth 2)` は TB 木で横幅が爆発する問題もあった。
- **`select.connectedOnly`（`model.js` `deriveViews`）**: rels 選定・エッジ合成の**あと**に、
  「`__derived` なノードのうち、その view のどの edge の端点にもなっていないもの」だけを落とす
  （`String(e.from).split(':')[0]` で port 付き参照も node id に正規化してから照合）。**手置きノードは
  対象外**＝孤立していても意図的に置いたものとして常に残す。抽出器（`bin/extract.mjs`）の `Imports` と
  `rules.relations` 由来の各 view に既定で付けた（`Directory` は roots/depth 選定なので対象外）。
  実測: 実データの大きい構造図 の Imports が **849→87 nodes**（distinct edge endpoints と一致）、
  Publishes が **868→16 nodes** に減り、孤立ノードのフラッディングが消えた。`Directory (depth 2)` は
  `tree/TB` → `tree/LR`（`nodeSep:24, rankSep:120`）にして横幅爆発を解消。
- **【本筋の作業中に見つけた別バグ・id の ':' 衝突（GRAPH_CONTRACT §1/§4 を先に改訂して直した）】**:
  `bin/extract.mjs` の旧 id 方式 `'F:' + relPath`（例 `F:tools/x.js`）が、エッジ端点の
  `'nodeId:portId'` 構文（`resolveEndpoint`/各レンダラの `ref.split(':')[0]`）と衝突していた。
  `F:tools/x.js` を `split(':')` すると `nodeId='F'`（存在しない）・`portId='tools/x.js'` に化けて
  **参照が静かに解決不能になる**——エラーにも warning にもならず、ただ「線が描画されない」。実測:
  Directory view で **9 derived edges が生成されるのに描画は 0 本**。connectedOnly の統合テストで
  初めて「node 数は減ったのに edge が描かれない」形で表面化し、原因調査で発見した。
  - **直し方**: id を `'F:' + path` → **`path` そのもの**（root だけ `'.'`）へ変更。外部ノードは
    `'X:' + raw` → **`~ext/<namespace>/<name>`**、エッジ id は `'imports:from->to'` 等の `:`/`->` 混在
    → **`<rel>~<from>~<to>`**（`~` 区切り）に統一。`resolveTemplateValue` は正規表現キャプチャに `:` が
    紛れ込む可能性があるので念のため `.replace(/:/g, '_')` で二重に防御。
  - **副作用の直し**: `rules.roles` の glob（例 `"src/**"`）は**ディレクトリ自身にもマッチする**
    （`segmentsMatch` は `**` が 0 セグメントにもマッチするため）。旧コードは role が有れば
    `icon: role.icon` を無条件適用していたので、`src/` フォルダ自身が「コードファイルのアイコン」に
    化けていた。**フォルダは常に `icon:'folder'`**（`type`/`props.role` は従来通り role を適用）に修正。
  - **legacy-guard**: `validateProject` に「graph ノード id に `:` を含む」warning（error にはしない＝
    AI 編集途中でも読み込み続行できる既存方針を踏襲）を追加。将来また `:` を含む id を生成するコードが
    紛れ込んでも、レンダリングが静かに壊れる前に検出できる。
- **layout_algos.js 動的 import の 404（当初「Imports で 404 が出る」と報告されたが再現せず）**:
  実機で Playwright の `console`/`response`/`requestfailed` を全部フックして再現テストしたところ、
  バンドル済み `interactive/index.html` では `resolveLayoutEngine()` の①（`typeof layoutGraph ===
  'function'`、単一 HTML バンドルは build.mjs が `layout_algos.js` を同一 `<script type="module">`
  スコープへ連結するので**関数宣言のホイスティングにより常に成立**）が必ず成功し、③のネイティブ ESM
  `import('./layout_algos.js')` には**そもそも到達しない**。実際に観測できた唯一の 404 は
  `/favicon.ico`（ブラウザの既定リクエスト・本件と無関係）。**教訓: 「console に 404 が出た」という
  観測は、devtools のネットワークタブで実際にどの URL が失敗したかを見るまで原因を決めつけない**
  （`page.on('console')` のメッセージ本文は URL を含まないことが多いが、`message.location().url` には
  入っている＝再現テストは `location()` まで見る）。とはいえ①②が両方失敗したときだけ③へ進む、という
  意図はコード上あいまいだった（早期 return の連鎖で結果的に正しいだけだった）ので、`bundleOrGlobalFound`
  という明示フラグへ書き直し、③の Promise は `.catch(()=>{})` を二重に掛けて rejection を確実に握り
  つぶすよう防御を固めた。検証は「`location().url` が `layout_algos` を含む console error が 0 件」
  という条件で書く（favicon 等の無関係な 404 を誤検出しないよう URL で絞る）。
- **View ▸ Layout メニュー（`editor.js`）**: `buildMenu` を拡張し、項目に「動的アイテム
  `() => [text, fn]`」と「非活性見出し `{header}`」を追加でサポート（開く直前に `refresh()` して
  チェックマークを再計算＝メニュー DOM は起動時に1回しか作られないため、状態表示は open 時遅延評価が
  必須）。`Layout ▸` グループに Tree/Layered/Force/Grid/Radial/None（現在の `algorithm` に `✓`）と
  Direction: TB/LR（現在の `direction` に `✓`）、`Freeze layout`・`Re-layout` を追加。
  - **`select` の無い純粋手置き図でアルゴリズムを選んだときの挙動**: `applyLayouts` は「x/y の無い
    ノードだけ」を対象にする契約なので、既に x/y を持つ手置きノードしか無い図でアルゴリズムを選んでも
    何も起きない。個別ノードを選んで「このノードだけ自動化」という UI は作らず、**選んだ瞬間に全ノード
    の x/y を捨てて `__autoPos` を立てる**簡易挙動に倒した（コード内コメントで明記）。
  - **`Freeze layout` は `__autoPos` を外すだけでは `select` 由来の派生ノードに対して無意味**:
    `stripDerived` は `__derived` なノードを**無条件に**保存から落とす（`__autoPos` の有無を見ない）ので、
    `__autoPos` だけ外して `rebuildLedger()`（= `projectToJSON→normalizeProject` の往復）すると、
    同じ呼び出しの中で派生ノードごと消えて再導出され、フリーズした座標が**その場で失われる**。
    GRAPH_CONTRACT の文言（「`__autoPos` を外して x/y を本物にする」）は元々 select の無い図を想定した
    記述だったため、select 派生ノードにも意味を持たせるには **`__derived`／`__derivedEntityId` も同時に
    外して「派生→手置きへ昇格」させる**必要があると判断し、そう実装した（`entityId` は正規フィールドと
    して残るので、以後の再導出でも `deriveViews` の「手置きが勝つ」経路に乗り、graph 側の変化で上書き
    されなくなる）。
- **検証**: verify.mjs に G4 セクション（8 チェック）を追加し **110/110 PASS**（従来 102＋新規 8）。
  内訳: ① `connectedOnly` が孤立派生ノードだけを落とし手置きノードは落とさない ② graph ノード id の
  `:` が warning になる（legacy-guard） ③ 実データの大きい構造図 の Imports が node 数=distinct edge endpoints
  ④ 実データの大きい構造図 の Directory view の derived contains edges が実際に SVG へ描画される（id 衝突の
  回帰） ⑤ View メニューに Layout グループ一式（Tree/Layered/Force/Grid/Radial/None + Direction TB/LR +
  Freeze layout + Re-layout）が存在する ⑥ Grid 選択で Drilldown サンプルの座標が変わり Ctrl+Z で戻る
  （undo 対応） ⑦ Freeze layout が保存 JSON に実座標を書き込み `layout.algorithm:'none'` にする
  ⑧ layout_algos.js への 404 が発生しない（URL で絞った console error 件数 0）。
  `verification/layout_algos.test.mjs`（111/111）・`verification/extract.test.mjs`（17/17、id 変更に
  伴い `F:...` 系の期待値を全て裸の相対パスへ・`:` 非包含の全件アサーションを追加）も引き続き green。
  実データの大きい構造図 再生成後の内訳（`bin/extract.mjs <repo> --rules <rules>`）:
  869 nodes / 1323 edges、view 別 = Directory(depth 2) 50 nodes/49 edges・Imports 87 nodes/115 edges・
  Publishes 16 nodes/8 edges。

## 2026-09-14 (G5) 派生/自動配置ノードのドラッグ結果が保存で静かに消える（GRAPH_CONTRACT §2-1「手置きが勝つ」の未実装経路）

- **症状**: 実データの大きい構造図 の Directory view（`select`+`layout:tree` の全ノード派生）で派生ノードを実マウスで
  ドラッグ → 見た目は動く（live model は x/y 更新）が、**その瞬間の履歴スナップショット（=保存 JSON）にそのノードが
  1 件も無い**（`savedNodeCount:0`）。保存→再読込すると元の自動配置位置へ戻る（実測 PERSISTED=false）。
  インスペクタで w/h・icon・ラベル直編集しても同じく保存に残らない。契約 §2-1 は「同 id の手置きノードがあれば手置きが
  勝つ」と書くが、**「ユーザが触った派生ノードを手置きへ昇格させる経路」がエディタに無かった**。
- **根本原因**: editor `onPointerUp` の `move` 経路は `n.x/n.y` を書くだけで `__derived`/`__autoPos` を残す。
  `projectToJSON` → `stripDerived` は `__derived` ノードを**無条件で行ごと**、`__autoPos` は **x/y だけ**削除する
  （§2-3 の「派生は保存しない」が正しく働いた結果、ユーザ操作まで派生扱いで捨てられた）。`commit()` は毎回
  `projectToJSON` でスナップショットを積むので、ドラッグ直後の履歴からもう消えている＝undo/redo でも復元不能。
  G4 の `freezeLayout` は「全ノード一括で `__derived`/`__autoPos` を外す」ことで同じ問題を回避していたが、
  個別ノードのユーザ操作には適用されていなかった。
- **恒久対策（プロダクト・editor.js）**: `markHandPlaced(node)`（`__autoPos` と `__derived` を delete）を新設し、
  ①ドラッグ移動 `onPointerUp`(move && moved) ②インスペクタ汎用 `field`（kind==='node' のとき。props/w/h/type 等）
  ③ダブルクリックのラベル直編集 ④アイコンピッカー（選択/×）の 4 経路から `commit()` の**前に**呼ぶ。
  `__derivedEntityId`（元から手置きのノードへ補った entityId）は**触らない**＝既存手置きノードの保存バイト形は不変。
  昇格後の保存ノードは `{id, entityId, x, y, w, h, layer, collapsed}` だけ（label/type/icon は `__inherited` で剥がれ、
  再読込時に graph から再実体化される＝二重化なし）。派生エッジは両端が図にあれば再導出されるので描画は変わらない。
- **検証で確認した事実**: 修正後、ドラッグ→保存 JSON にそのノードのみ（1 件・x/y=live・entityId=graph id・`__` 無し）
  → 再読込で位置持続・他 49 ノードは派生のまま・edges 49 本描画・二重往復バイト安定。Ctrl+Z で派生＋元位置へ復帰。
  インスペクタ w=220 も保存に残る。Freeze 後の Re-layout は手置き座標を動かさない（`applyLayouts` は x/y 無しだけ対象）。
- **検証方法**: verify.mjs「g5: real-mouse drag of a DERIVED node promotes it to hand-placed …」「g5: dragged position
  persists across save→reload; the other nodes stay derived …」「g5: Ctrl+Z after the drag returns the node to
  derived/auto-positioned …」「g5: inspector edit (w) on a derived node also promotes it …」。
- **同時に見つけた別件（軽微・修正済み）**: `bin/extract.mjs --help` が `--help` を rootDir として走査し、存在しない
  ディレクトリでも **exit 0 で「空だがスキーマ的に有効な graph」を書き出していた**（`DGP-HELP` / "--help graph"）。
  `-h/--help` は usage を stdout に出して exit 0、rootDir が無い/ディレクトリでない場合は stderr にエラー＋usage で
  exit 1・出力ファイルを書かない、に修正。回帰は extract.test.mjs「cli: --help …」「cli: nonexistent rootDir …」
  「cli: a file (non-directory) rootDir exits 1」。
- **報告のみ（未修正・この変更セットの外）**:
  - **entity-backed ノードのラベル override が保存で消える（S4.0 以来の潜在）**: `resolveLedger` が normalize 時に
    `__inherited=['label','type',…]` を記録し、`stripLedgerArtifacts` がそのキーを**値を見ずに**削除するため、
    インスペクタで label/type を上書きしても保存 JSON から消える（w 等の非継承キーは残る）。node 側で
    `M.normalizeProject` → `n.label='X'` → `projectToJSON` で再現。対策案: strip 時に「entity 値と等しいキーだけ」
    剥がす、または編集経路で `__inherited` から該当キーを外す。
  - **◐ Theme は現在図の `meta.theme` にだけ書く**ため、複数 view の project で別 view へ移るとライトへ戻る
    （実データの大きい構造図 の 3 view で実測）。従来仕様だが「ダークにしたのに戻った」と見える。
  - **Fit 後の可読性**: Directory(depth 2, tree/LR) は 50 ノードが縦 3,420px に並び k=0.24 → ラベル 3px、
    Imports(layered/LR) は 87 ノードで k=0.23 → 3px。重なり 0・エッジ描画 49/115 本と構造は正しいが、
    1400×900 で Fit しただけでは読めない（ズーム前提）。radial は k=0.40(5px)、grid は k=0.61(8px)。
    Publishes は 14px で可読。判断はプロダクト側（rank 内の折返し・Fit の最小 k など）。
  - **Publishes の 8 ノードが全部 `interactive` ラベル**（name=basename の契約 §4 通り）で、どの `interactive/` かは
    選択しないと分からない。sublabel に親ディレクトリを入れる等の改善余地。
  - **インスペクタの type select が抽出器の型（folder/file/doc/tool…）を知らない**ため、folder ノードを選ぶと
    select は先頭の `block` を表示する（値は変わらないが誤解を招く。触ると block へ上書きされる）。
  - **抽出器出力は単一パスではバイト安定でない**（1 スペース indent・`graph` が `diagrams` より先）。
    normalize→projectToJSON は 2 スペース・`diagrams` 先で 652KB→728KB。二重パスは安定。契約 §6 の対象外
    （examples/ のサンプル構造図 は 30/30 でバイト・ピクセル同一を確認）だが、「開いて保存」で整形が変わる点は既知にしておく。

## 2026-09-15 (G6) Freeze 後にレイアウトが効かない／LR ツリーの線が兄弟の箱を貫通する（GRAPH_CONTRACT §7.1/§7.2/§7.3/§7.5）

- **症状①（§7.1 Freeze）**: `Freeze layout` した図で View ▸ Layout の Tree/Grid/… を選んでも **1px も動かない**。
  原因は `setLayoutAlgorithm` が `if (!d.select)` のときだけ x/y を捨てていたこと＋`applyLayouts` が
  「x/y の無いノードだけ」に位置を入れる契約であること。Freeze は全ノードを手置き（x/y 付き）へ昇格させるので、
  **Freeze した瞬間にレイアウト操作が全部 no-op になる**という詰みの状態だった。
  - **直し方**: `resetLayoutPositions(d)` を新設し、**Layout の選択・Direction の変更・Re-layout の 3 経路で
    そのビューの全ノードの x/y を捨てる**（`node.pinned === true` だけ除外）。明示操作＝上書き・Ctrl+Z で戻る。
    Freeze の役割は「保存に座標を残す（`__autoPos`/`__derived` を外す）＋`algorithm:'none'`」だけに純化した。
  - **落とし穴（先に踏んだ）**: x/y を捨てた図は「座標の無いノード」として履歴 JSON に入る。`validate` は
    **select も layout も無い図の x/y 欠落を error にする**ので、宣言の無い手置き図で Re-layout すると
    `restoreHistory → loadProject` が検証エラーで読めず **undo が壊れる**。`ensureLayout(d)` で
    layout 宣言を必ず備えてから捨てる、という順序が必要だった。
- **症状②（§7.2 ツリーの線）**: 実データの大きい構造図 の Directory (tree/LR) で、ルートから遠い子（`.gitignore`/`docs`…）への
  線が**縦積みの兄弟の箱を突き抜けて**いた。ポートを持たない派生エッジは `autoSide` が「相手の方向に最も近い辺」を
  選ぶため、dx(≈270) より dy(≈1000) が大きい遠い兄弟では**下辺→上辺**が選ばれ、経路が子の列の中を縦走する。
  - **直し方**: `tree|layered` のビューの派生エッジに **direction 依存の合成ポート**を与える
    （LR: 親の右辺 `out` → 子の左辺 `in`／TB: 下辺→上辺）。合成ポートは `__derived` マーク付きで
    **保存時に剥がし・flat では描かない・ヒットテストにも出さない**（見えない内部表現）。
    あわせて `routeOrthogonal` に `facingMid()` を追加し、向かい合う辺どうしは**折れ点を両辺の中点＝列間ギャップ**に置き、
    スタブ(24px)がその中点を越えないようクランプする（ギャップが 48px 未満でも経路が逆走しない）。
  - **測り方（回帰テスト）**: 「折線の各セグメント（軸平行）が、端点以外のノードの矩形と重なるか」を
    node 側で総当たり判定する（`piercedNodes()`）。sample フィクスチャ（root→縦積み 3 兄弟）と
    **実データの大きい構造図 の tree ビュー全エッジ**で 0 件であることを断言する。件数はファイルから実行時に導出し、
    ハードコードしない（抽出器側の view 定義は別エージェントが更新するため）。
- **§7.3 段階展開**: `select.expanded[]` は depth を超えて「**列挙したノードの子だけ**」を足す（再帰しない）。
  親と子が同時に並ぶ（`["tools","tools/diagram_engine"]`）ケースがあるので、「新しく入ったノードが expanded に
  居たらその子も足す」を**変化が無くなるまで繰り返す**不動点ループで実装した（1 回のループでは孫が出ない）。
  - **▸/▾ を描く条件**: 「子を持つ」だけでは不十分。`depth` で既に全ての子が出ているノードに ▸ を描くと、
    押しても `expanded` に足されるだけで見た目が変わらない**死んだトグル**になる。
    「**まだ図に出ていない子がある** or **自分が expanded に居る**」ときだけ描く。さらに roots を持たない
    （rel だけで絞る）ビューでは展開ロジック自体が働かないのでトグルを描かない。
  - クリックは `flat_svg.hitTest` に `kind:'expander'` を追加（ポートより**先**に判定＝ノードのドラッグに吸われない）。
    描画とヒット判定は `expanderRect(node)` 1 本に集約（2 か所で幾何を書くとズレる）。
    閉じるときは `expanded` から**子孫 id も除く**（開き直したとき孫まで一気に出るのを防ぐ）。
- **§7.5 tags / layerBy**: `select.tags[]` は OR フィルタ（types の後段）。`select.layerBy:"tag:layer:"` は
  `layer:XXX` タグから図の `layers[]` を**初出順に合成**（z=既存最大+1 から、elevation = z*240）。
  合成レイヤとノードへの割当は派生物＝保存で剥がす。手置きノードの元の `layer` は `__layerPrev` に退避して復元する
  （剥がすときに `layer` を消すと `layers[0]` へ落ちてしまい、保存形が変わってバイト安定が崩れる）。
- **その他（同時に直した既知の落とし穴）**: インスペクタの type select に抽出器の型
  （folder/file/doc/module/test/config/ci/tool/output/…/idea/skill/rule/bootstrap/external）を追加。
  これが無いと folder ノードを選んだとき select が先頭の `block` を表示し、**触った瞬間 block へ上書き**された。
  左ペインの名称も ENTITY→**MODEL** / DIAGRAM→**VIEWS**（`data-role` は互換のため据え置き＝既存の検証セレクタは不変）。
- **他エージェントのデータ更新で壊れた既存チェック（要注意パターン）**: 実データの大きい構造図 に overlay が入り
  `project.entry` が `dir` → `overview` に変わった結果、G5 の「ドラッグ→Ctrl+Z」チェックが
  **undo 先スナップショットの `current` 図（overview）を開いてしまい**、対象ノードが見つからず落ちた。
  プロダクトのバグではなくテストの前提崩れ。**undo 後は対象の図を明示的に開き直す**よう修正した
  （検証コードは「どの図が entry か」に依存させない）。
- **検証**: verify.mjs に G6 セクション（12 チェック）を追加し **126/126 PASS**（従来 114＋新規 12）。
  内訳: ① tree/LR の派生エッジが out/in ポートを持ち・列間ギャップで曲がり・兄弟の箱を貫通せず・保存でポートが消える
  ② `layout.node{w,h}` が派生ノードの既定サイズになる（未指定は 140x60） ③ 実データの大きい構造図 の tree ビュー全エッジが
  どのノードの矩形も通らない（件数は実行時導出） ④ `expanded[]` が「子だけ」を足し孫は出ない・depth 意味論は不変・
  保存に残る ⑤ `tags` OR ＋ `layerBy` がレイヤを合成し保存では消える ⑥ 左ペインが MODEL/VIEWS ⑦ Freeze→手でずらす→
  Grid で**全ノード**が動き Ctrl+Z で戻る ⑧ `pinned` ノードだけ再配置されない ⑨ ▸ の実クリックで `expanded` が増え
  子が描画・保存される／▾ で子孫 id ごと消える／undo 可 ⑩ iso と webgl が合成レイヤを 3 段に積む
  （webgl はグループ入れ子なので**ワールド座標**で測る。local `position.y` は 0） ⑪ folder ノードのインスペクタが
  type=folder を表示 ⑫ G6 の全ブラウザ操作で page error 0。
  `layout_algos.test.mjs`（111/111）・`extract.test.mjs`（41/41）も green。

## 2026-09-15 (G7) 入れ子（FFBD/IBD）・遅延ドリルダウン・エッジのリフティング（GRAPH_CONTRACT §7.4）

- **設計の要（先に決めないと全部ずれる）**: `mode:"nested"` では **root は「箱」ではなく「枠」**になる。
  表示中の子を持つ**派生**ノードを `container` グループへ振り替え、`d.nodes` からは抜く。
  よって**リフティングの単位は root ではなく「実際に描かれているブロック」**（＝枠に変わらなかった表示ノード）。
  最初これを取り違えてテストを root 単位で書き、`roots:[ga,gb] + depth:1` のビューで
  「ga↔gb のリフトが出るはず」と誤った期待を立てた（正しくは ga/1↔gb/1 のようなブロック間）。
  - **枠に変えたノードを指す派生エッジは必ず落とす**。残すとレンダラが端点ノードを解決できない
    （`resolveEndpoint` が null → エッジ描画で落ちる）。contains は枠の入れ子が表現するので線にはしない。
  - 手置きノードは枠に変えない（「手置きが勝つ」）。枠にするのは `__derived` なノードだけ。
- **落とし穴①（重なる枠）**: `groupRect(model, group, pad)` の pad はレンダラ側の既定（flat 24 / iso 40）で、
  グループ自身は pad を持たなかった。入れ子にすると**内側の枠と外側の枠が同じ余白で描かれ、線が重なる**。
  `group.pad` を導入して groupRect が優先採用するようにし、**外側ほど大きい pad**（20 + 22×下の段数）を
  合成時に決める。レイアウト側の箱サイズ（`内側bbox + 2*pad`、上に**ラベル高 14**）は
  **groupRect の式と 1:1 で一致させる**こと（ずれると枠が中身からはみ出す/食い込む）。
- **落とし穴②（枠の中身が四散する）**: `layoutGraph` は `findIsolated()` で「辺も親子も無いノード」を
  本編レイアウトから外し末尾グリッドへ並べる。nested の枠の中身は**まさにその条件に合致する**ため、
  そのままだと枠の外へ飛ぶ。`grid` と同様に **nested は孤立分離をスキップ**する。
- **落とし穴③（潜った先が消える）**: `rebuildLedger()` は `projectToJSON → normalizeProject` の往復で
  プロジェクトを作り直す。仮想ビュー（`view~<nodeId>`）は**保存に出さない**のが契約なので、
  この往復のたびに消える＝**ドリルダウン先で ▸ を押した瞬間に entry の図へ飛ぶ**。
  `virtualSpecs`（生成元 spec の Map）を editor が保持し、`injectVirtualViews(raw)` で往復のたびに
  raw へ戻す設計にした。undo/redo（`restoreHistory → loadProject`）も `fromHistory` のときだけ戻す。
- **落とし穴④（閉じられない）**: ▸ で展開した子は**コンテナに変わって箱が消える**ため、G6 の
  ノード上の ▸/▾ グリフごと消え、**閉じる手段が無くなる**。展開済みコンテナの**枠の右上に ▾ を描き**、
  ヒットテストは従来と同じ `kind:'expander'`・id は**元のノード id** を返す（editor 側は無改修で動く）。
  ▾ を描くのは `select.expanded` に居るノードだけ（root の枠に付けても押して意味が無い＝G6 の「死んだトグル」則）。
- **落とし穴⑤（編集が静かに消える）**: 仮想ビューの中でドラッグしても、保存時に**ビューごと**落ちる。
  `markHandPlaced()` から `promoteVirtualView()` を呼び、**手で触った瞬間に実ビューへ昇格**させる
  （G5 の「派生ノード→手置きへ昇格」と同じ構図が、今度はビュー単位で再来した）。
- **検証側の落とし穴**: playwright の **`mouse.click(x, y, opts)` に `modifiers` は無い**（`locator.click`/
  `page.click` だけ）。編集モードのリンク遷移は Alt+クリックなので、`{ modifiers:['Alt'] }` を渡しても
  Alt は押されず「クリックしても潜らない」と**プロダクトのバグに見える**。`keyboard.down('Alt')` で挟む。
- **リフティングの規則（実装の確定版）**: `rels` のうち `contains` 以外で、両端の**最も近いブロック祖先**
  a・b が**異なる**ときだけ 1 本へ集約（`lift~<rel>~<a>~<b>`・`label:"<rel> ×N"`・`props.count/samples[≤5]`）。
  a===b（ブロック内に閉じる）と、祖先にブロックが無い（表示外・外部ノード）ものは**描かない**。
  両端が**直接**表示されている組は通常の派生エッジのまま（二重に出さない）。集約エッジに `relationId` は付けない
  （1 本の graph エッジに対応しないため。台帳トレースは `props.samples` を辿る）。
- **検証**: verify.mjs に G7 セクション（9 チェック）を追加し **135/135 PASS**（従来 126＋新規 9）。
  内訳: ① root ごとに container 1 枚・子は枠の中・枠どうし重ならない・葉 root は素の箱・保存に一切出ない
  ② リフティング（集約 count/samples・ブロック内は描かない・表示外は描かない・直接表示の組はそのまま・contains は対象外）
  ③ ▸ 展開で sub-container が 1 段増え ▾ が枠へ移り、エッジが新しいブロックへリフトし直される
  ④ 実データの大きい構造図 の nested ビューで**リフト本数＝graph 上の該当エッジ本数**（実行時に graph から数えて一致を断言）
  ⑤ 実データの大きい構造図 全体の二重往復バイト安定 ⑥ 実クリックで `view~tools` がその場生成され・パンくずに出て・
  VIEWS ツリーには出ず・← で戻り・保存 JSON に `view~`/`__virtual`/派生 link が無い
  ⑦ 仮想ビュー内のドラッグで実ビューへ昇格し保存に残る ⑧ 枠の中の ▸ が効く ⑨ 3 投影が page error 0。
  `layout_algos.test.mjs`（111/111・nested は `ALGORITHMS` 表の外なので不変）・`extract.test.mjs`（45/45＝41＋nested 既定ビュー 4）も green。
- **報告のみ（この変更セットの外）**: iso/webgl は `kind:'platform'` のグループだけをプレートとして積む実装なので、
  **nested の container 枠は 2.5D/3D では描かれない**（ノード・エッジは正しく出る）。プレート化すると既存の
  platform 意味論（クリックでレイヤ単層ページへ）と衝突するため、今回は据え置いた。

## 2026-09-15 (G8) ↗ リンクバッジが携帯で効かない（Alt 無しでは §7.4 の遅延ドリルダウンに潜れない）— G6/G7/G8 変更セットの最終検証

- **症状**: 390×844・hasTouch の実機相当で `Nested (drill-down)` を開き、`tools` ブロックの ↗ バッジをタップしても
  **1 段も潜れない**（currentId が `nested` のまま・ノードが選択されるだけ）。ノード本体をタップしても同じ。
  デスクトップでもバッジをマウスでクリック（Alt 無し）すると選択になるだけで遷移しない。
- **根本原因**: `flat_svg.hitTest` が ↗ バッジを知らず、バッジ上のクリックも **kind:'node'** を返していた。編集モード
  （出荷物 `interactive/index.html` の既定）のノードクリックは `e.altKey` のときだけ `activateNode`（editor.js
  `onPointerDown`）＝**Alt キーの無いタッチ端末には遷移経路が存在しない**。G7 が nested ブロックへ自動で付ける
  `view~<id>` リンクは、この状態だと実機で到達不能（G7 の検証は `keyboard.down('Alt')` で挟んでいたため見えなかった）。
- **恒久対策（プロダクト・最小）**: `flat_svg.js` に `linkBadgePoint(node)`（円の中心と半径）を新設し、
  `appendLinkBadge`（描画）と `hitTest`（判定）の**両方がこれを使う**（G6 の expanderRect と同じ「描画と判定は 1 本」則）。
  `hitTest` は expander の次・ports より前に **kind:'link'** を返す。`editor.js` は `onPointerDown`（編集 flat）と
  `onPointerUp` の pan-クリック経路（view モード/iso）で `kind:'link'` → `activateNode`（Alt 不要）。結線ドラッグの
  ドロップ先判定 2 か所は `'node' || 'link'` としてバッジへのドロップも従来通りノードへ結線する。ノード本体の挙動
  （選択/ドラッグ・Alt で遷移）は不変。iso/webgl の独自 hitTest/pick は触っていない。
- **検証方法**: verify.mjs「g8: on a touch device (390x844, hasTouch, edit mode) tapping the ↗ badge drills into
  view~tools without Alt; tapping the node body still only selects; badge draw/hit geometry is one function」
  （`touchscreen.tap` で実タップ・描画 circle の cx/cy/r と `linkBadgePoint` の一致・本体タップは selection だけ）。
- **検証側の落とし穴（今回踏んだ・テスト側）**:
  - **段積み flat（overview は 3 レイヤ）のクリック座標は `renderer.dyOf(node.layer)` を足す**。足さないと別レイヤの
    空白を叩いて「リンクが効かない」とプロダクトのバグに見える（最初そう誤判定した）。
  - **entry ビューの projection は `iso`**（`meta.projection`）。`ed.renderer` は flat とは限らないので、flat 前提の
    `r.svg/r.view/r.dyOf` を使う前に `button[data-projection="flat"]` を押す。iso での Alt+クリック遷移は
    `[data-renderer="iso"] [data-kind="node"]` の bbox 中心で叩けば通る（4/4 遷移を確認）。
  - scratchpad の単発スクリプトで playwright を解決するときは `createRequire('/opt/node22/lib/node_modules/')` →
    **`req('playwright')`**（`playwright-core` はグローバルに無い。verify.mjs の loadChromium が両方試す理由）。
- **探索検証で確認した事実（G6/G7/G8・全て PASS）**: entry=overview（3D プレート 3 枚・4 リンク全て遷移）／VIEWS は
  overlay 4 ＋ dir/imports/nested/publishes の 8 件で `view~` 無し／Directory (tree/LR) は 14→25 本の全エッジが
  親右辺 out → 子左辺 in・SVG path を 3px 刻みでサンプルして**他ノード矩形を通る点 0**、`top`→`top/sub`
  の 2 段展開・`outputs` 閉じで子孫 9+2 が消え・Ctrl+Z ×2 で各段へ復帰・保存は `select.expanded` のみ
  （nodes 0・ports 無し・`__` 無し）／Freeze→Grid で 15/15 動き・Ctrl+Z で凍結座標・Tree+LR で**元の木と座標一致**・
  `pinned:true` は Grid/Re-layout とも不動／Nested のリフト `links ×14` を graph から数え直して 14 で一致、
  `tools`→`tools/diagram_engine` の 2 段ドリルでパンくず 5 段・← で各段へ戻る・L2 での保存に `view~`/`__virtual`/`nested~` 無し・
  仮想ビュー内ドラッグで `view~tools` が保存に入り Ctrl+Z で消える／枠内 ▸ で `nested~tools` が増え枠の ▾ 実クリックで戻る／
  可搬コピー（/tmp scratchpad・js/py/md 3 段のサンプル repo・default.json・--overlay で図 1 枚＋tag 1 個）は
  dir/nested/imports/ov_summary が描け・overlay の tag/description/entry/title が反映・外部リクエスト 0・抽出 2 回で cmp 同一／
  examples 5 件＋実データの大きい構造図 は二重往復で同一（raw≠1 回目は legacy 単図/entities 形式を project/graph へ包む仕様差）／
  CLAUDE.md の抽出コマンド再実行で `git diff --stat 実データの大きい構造図 空。
- **報告のみ（未修正・判断はプロダクト側）**:
  - **nested で ▸ 展開後の再リフト線が兄弟の箱を貫通しラベルが隠れる**: `tools` を展開すると `lift~imports~top~tools/mod`
    の線が `tools/diagram_engine` の箱を横切り、`imports ×2` ラベルの bbox がその箱に完全に覆われる（エッジはノードより
    先に描かれるので**見えない**）。§7.2 の貫通ガードは tree/layered の合成ポート経路にしかなく、nested の inner layout は
    枠外から入る外部エッジを知らない。対策案: リフト線にも枠の辺ポートを合成し、ラベルを枠の外側セグメントに置く。
  - **◐ テーマがビュー移動で light に戻る**（G5 報告の再現）: `meta.theme` は現在図にだけ書かれるため、dark にして
    Directory/Nested へ移ると light。ダークの目視は移動後に再トグルして撮った（final_7_dir_dark / final_7_nested_dark）。
  - **Imports の Fit は k=0.275 → ラベル 3.6px**（87 ノードが縦 2,984px・重なり 0）。Publishes は k=1.30 → 16.9px で可読。
  - 長いラベルの折返し（`icon_pack_selection.json`）が**アイコンとサブラベルに重なる**（幅 170 の派生ノード）。

## 2026-09-16 (G10-A) リフト線の貫通・Imports の Fit・長いラベル・overlay の entityId（G8 の「報告のみ」4 件の実装）

- **① リフト線が箱を貫通しラベルが隠れる（`final_5_lifted_zoom.png`）**: `nested` で `tools` を展開すると
  `lift~imports~top~tools/mod` が `tools/diagram_engine` の箱を横切り、`imports ×2` のラベルが
  その箱に完全に覆われた（エッジはノードより先に描かれる＝見えない）。**原因は「枠の内側レイアウトが、枠の外から
  入ってくるエッジを知らない」こと**。§7.2 の貫通ガードは tree/layered の合成ポート経路（`facingMid`）にしか無い。
  - **対策（最小で効く方）**: 内側レイアウトを作り直すのではなく、**リフトエッジだけ障害物回避ルータで引く**。
    `layout.js` に `routeAvoiding(a, b, rects)` を足し、`edgePolyline` が `edge.__lifted` のときだけ
    「端点以外のノード矩形」を障害物として渡す。候補は L 2 本＋「各障害物の辺 ±10px と全体 bbox の外側」を
    通る Z 経路だけ（数十本）で、`貫通数×1e7 + マンハッタン長 + 折れ数×30` の最小を採る＝**決定的・O(障害物数)**。
    全体 bbox の外側レーンを候補に必ず入れるので「どうしても通れない」が起きない。
  - ラベルは `freeLabelPoint(pts, rects, w, h)` で**どのノードにも覆われない区間**へ寄せる（中点が空いていれば中点のまま）。
    ルータとラベルで障害物集合が違う点に注意: **経路は端点を除く／ラベルは端点も含む全ノード**（端点の箱の上に
    ラベルが乗ると同じく読めない。実際 `links ×14` が 隣り合う 2 箱の隙間 40px に収まらず両方に食い込んでいた）。
  - **通常の派生エッジ・手置きエッジの経路は一切変えない**（`__lifted` のときだけ分岐）。既存 JSON の幾何と
    §7.2 の検証は不変に保つ。
- **② Imports が Fit で読めない（k=0.275 → 13px ラベルが 3.6px）**: 87 ノードが縦 2,984px の 1 本の帯になっていた。
  実体は **11 個の弱連結成分**（16,16,16,12,11,6,2,2,2,2,2）。
  - `layoutGraph` の `tree|layered|force|radial` を**成分ごとに配置 → 詰める**に変更（`layoutByComponents`）。
    成分は「辺 ∪ parent」の無向連結成分（tree/radial は parent だけで木を作るので辺だけでは分かれない）。
    **成分が 1 つなら `run()` の結果をそのまま返す＝従来と完全に同一**（既存の 111 チェックが緑のままなのはこのため）。
  - **棚詰め（shelf）だけでは足りなかった**: 密度 60% で k=0.28→0.28 と改善ゼロ。窪みを埋める
    bottom-left（skyline 風）詰めにして 69%。成分数が多いと O(n²) なので 60 個超は shelfPack へ退避。
  - **決定打は「成分の形」だった**。layered は長い鎖が一直線に伸びるため、`maxRankWidth`（1 ランクの cross 方向の
    折返し）だけでなく **`maxBandLength`（ランク軸の帯の折返し）** を足し、成分ごとに
    `{折返し無し, cross 2/3/4/5/6/8 ノード, band 2/3/4/5/6/8 ランク, その組合せ}` を試して
    「成分の外形上限 cap」×「詰め幅」を振った中から `max(W/packAspect, H)` 最小を選ぶ。
    これで **1210×2984 → 1555×1590（k=0.507 / ラベル 6.6px）**、Publishes は k=1.30 → 1.51。
  - **目標アスペクトは 4:3 ではなく 1（正方形）が正しい**。Fit は `min(幅比, 高さ比)` なので、
    編集キャンバス（1400×900 で **788×821**＝左ペイン＋インスペクタに挟まれてほぼ正方形）では
    4:3 に寄せるほど k が落ちる（実測 4:3 で 0.44、正方形で 0.51）。`opts.packAspect` で上書き可能にした。
  - **成分間の隙間はノード間より狭くする**（`max(20, nodeSep*0.6)`）。`nodeSep` と同じ 40 にすると k=0.499 で
    目標 0.5 に 4px 足りない（幅 1580 に対し 788/0.5=1576）。成分は塊として読めるので 24px で十分。
  - **限界の目安（報告用）**: 170×44 のノードを `rankSep 90 / nodeSep 40` で並べると 1 ノードあたりのピッチ面積が
    260×84=21.8k px²、87 ノードで理論下限 1.9M px² ＝ 正方形にしても k≈0.57。**今の 0.507 は理論値の 89%**で、
    これ以上は抽出器が既定ビューへ出す `rankSep/nodeSep` を詰めない限り伸びない（`rankSep 56/nodeSep 24` で k≈0.55）。
- **③ 長いラベルがアイコン／サブラベルに重なる（`icon_pack_selection.json`）**: 170×44 の派生ノードで
  ラベルが中央寄せのままアイコン（x+9〜x+27）へ食い込み、2 行に折り返してサブラベル（親パス）とも重なっていた。
  - `layout.node{w,h}` を宣言したビューでは**派生ノードをラベルが入る幅まで自動で広げる**
    （ASCII 7.2px / CJK 13px の近似・アイコン枠 24 + 余白・上限 **2.2×w**）。`icon_pack_selection.json` は 170→213。
  - **ラベル領域をアイコンの右からにする**（`LABEL_ICON_INSET=32`）。中央寄せのまま幅だけ広げると、
    必要幅が「テキスト＋アイコン枠×2」になって箱が無駄に大きくなる。
  - **行数は箱の高さから決める**: `floor((h − サブラベル分) / 16)`。h=44＋サブラベルありなら **1 行**。
    入らなければ `…` で省略し `<title>` に「親パス＋全文」を入れる。**h < 40 の箱はサブラベル自体を描かず
    ツールチップへ回す**（1 行目のアセンダと必ず重なるため）。
  - 幅の見積りは `model.js` の `textWidthPx/labelBoxWidth` に一本化してレンダラと共有する。
    別々に持つと「幅は足りているのに … が出る」ずれが必ず起きる。
- **④ overlay の `claude_md` に entityId が無い**: overview の CLAUDE.md ノードだけ図ローカルで、
  台帳（graph）の `CLAUDE.md` と繋がっていなかった。overlay ファイル に `"entityId": "CLAUDE.md"` を足して再抽出。
  実データの大きい構造図 の差分は **その 1 行＋ファイルサイズだけ**（`git diff | grep -v size` で確認）、
  `validateProject` は warning 0、二重往復もバイト安定、overview の座標・ラベルは不変。
- **検証側の落とし穴（今回いちばん時間を溶かした）**: **`verify.mjs` の G1 が
  `setLayoutEngine(null)` を呼びっぱなしにしていた**。以降の node 側チェックは全部
  「格子フォールバックの座標」を測っており、`model.js` の動的 import が**たまたま**あとから再解決するかどうかで
  結果が変わる（＝再現しない）状態だった。G10 で冒頭に `setLayoutEngine(LayoutAlgos.layoutGraph)` を
  入れた瞬間に 実データの大きい構造図 の tree 貫通チェックが 0→19 に化けて発覚。**壊すテストは必ず元に戻す**。
  今は G1 のフォールバック検証の直後で本物のエンジンへ戻している。
- **インスペクタの折りたたみ（§8）とテストの相性**: `.de-inspsec-body` の中の input を playwright の
  `fill()` で触るチェックは、セクションが閉じていると**30 秒タイムアウトで走査ごと落ちる**。
  `openInspSec(page, 見出し)`（開いていなければ見出しを押す）を通してから触る。既定が open/closed の
  どちらでも同じ手順で動くので、`DEFAULT_OPEN_INSPSECS` を変えてもテストが壊れない。
  ページ内 helper の `ledgerFieldEl` も同様に「閉じていたら開く」を内蔵させた。
- **検証**: verify.mjs に G10 セクション（6 チェック）を追加し **143/143 PASS**（従来 136＋新規 6＋G1 の復元は既存チェックのまま）。
  内訳: ① nested+`tools` 展開でリフト線を 3px 刻みでサンプルして非端点ノードの内側に入る点 0・ラベル bbox がどの箱にも
  覆われない ② 成分パッキングが 4 アルゴリズムで成分 bbox 非重複・決定的・単一成分は不変 ③ 1400×900 の実ブラウザで
  Imports が k≥0.5・重なり 0（Publishes も可読） ④ 自動幅が [w, 2.2w] でラベルが入り、ラベルがアイコンの右から始まり、
  保存には出ない ⑤ 2.2w でも入らないラベルは `…`＋`<title>`、h<40 はサブラベルも title へ ⑥ overlay の `claude_md` が
  `CLAUDE.md` へ解決し warning 0・バイト安定。`layout_algos.test.mjs` は 111→**131**（パッキング 14＋折返し 6）、
  `extract.test.mjs` は 45/45 のまま。

## 2026-09-16 (G11) container を 2.5D/3D でも描く（overview のルート枠）／抽出器が説明を「ただ取り」する（§9.2）／来歴バッジ

- **① iso の「左上角」は必ずプレートの裏に隠れる（§10 の初回実装で踏んだ）**: container のラベルを
  論理左上角 `(rect.x, rect.y)` に置いたところ、投影後のその角は**図のいちばん奥＝標高を持つプレートの真下**に来て、
  overview では DEVELOPMENT プレートに完全に覆われ 1px も見えなかった（枠は painter's algorithm で
  プレートより先に描くため）。**対策**: 枠線はプレートより先（床として）、**ラベルだけ全ノードの後**に描き、
  位置は**投影後のいちばん左の角の外側**（論理 `(x, y+h)`・anchor end）。ここは枠がプレートより大きい限り必ず空く。
  webgl は逆に既定カメラ(θ=-45°)で論理 `(maxX,maxY)` が画面左上に来るので、プレート名と同じ規則のまま
  サイズを 30→18・色を `--de-ink`→`--de-soft` に落として「段のラベルと張り合わない」を満たす。
- **② 全体を囲う枠を足すとプレートのレイヤ遷移が死ぬ**: `flat.hitTest` のグループ判定は
  `[...groups].reverse()` の**最初の当たり**を返す。枠を足すと（どこを叩いても枠の内側なので）
  `kind:'group' id:'frame_x'` が返り、editor の `kind === 'platform'` ガードに弾かれて**単層ページへ行けなくなる**。
  **対策**: hitTest 側で container を後回しにする（platform 等が当たればそれを返し、container は「他に無いとき」だけ）。
  editor 側のガードは触らない。**「枠は入れ物であってボタンではない」をヒットテストの順序で表現する**。
- **③ flat の段積み（dy）とモデル座標のズレ**: flat は全レイヤ表示で各レイヤを縦にバンド化する（`layerDy`）。
  `groupRect` は**モデル座標**なので、レイヤをまたぐ枠をそのまま描くと最上段しか囲えない
  （overview では GOVERNANCE バンドだけを囲う 340px の箱になった）。**対策**: `spanRect()` で
  「メンバーの `y + dyOf(layer)`」から矩形を作り、描画・当たり判定・`stackedBounds` が**同じ `rectOf()`** を通る。
  発動条件は「container ＋ layer 無し ＋ 明示矩形無し ＋ メンバーが 2 レイヤ以上」に絞り、既存図の幾何は 1px も変えない。
- **④ webgl の Fit は昔から切れていた（枠を足して初めて露見）**: `dist = bbox 対角 × 0.85` は当て推量で、
  42° の FOV では外接球すら入らない（必要距離は半径 ÷ sin(FOV/2) ≒ 2.8r、旧式は 1.7r）。内容が横に広い
  overview では GOVERNANCE プレートが画面外だった。**対策**: bbox の 8 隅をカメラ基底へ射影し、
  `|右成分|/tan(hFov/2) + 前後成分` と `|上成分|/tan(vFov/2) + 前後成分` の最大＝**全隅が画角に入る最小距離**を解く。
  アスペクト（横長/縦長キャンバス）も自動で効く。検証は「Fit 後に枠の 4 隅の NDC が全て |x|,|y| ≤ 1」。
- **⑤ 説明の「ただ取り」は正規化が 9 割**（実データ 871 ノードで踏んだ順）:
  - `**自己完結型 prompt**: …` → 行頭の `*` を 2 つ剥がすと**閉じの `**` が残る**。行頭マーカー剥がしだけでは
    足りず、**インライン markdown（`**強調**` `*斜体*` `` `code` `` `[text](url)` `![alt](url)` `[[wiki]]`）を
    先に落とす**必要がある。`__bold__` は `__init__.py` を壊さないよう「非空白始まりの対」限定。
  - `Ahn et al.` `1.` が説明になった → 文の切り出しは**略語（et al./e.g./i.e./Fig. …）とイニシャルでは切らない**、
    候補が 6 字未満なら次の区切りまで伸ばす（見出し番号 `1.` 対策。日本語の短文 `本書がその規範。` は活かす）。
  - `**Document ID**: RPT-… **Date**: …` `*Version: 1.0*` → **メタ行だけの段落は説明ではない**。
    段落を最大 4 つ読み、「メタ行以外を含む最初の段落」を採る（`Test_Visualizer_Framework.md` は
    `Version: 1.3` → `Purpose: テスト結果のグラフ化…` へ改善した）。
  - README 冒頭のバッジ画像・`<!-- -->`・水平線・表は段落ではない。blockquote の `>` は**行ごとに落としてから繋ぐ**
    （繋いでから落とすと文の途中に `>` が残る）。
  - 結果: **13/871 → 572/871**（source 563 ＝ フォルダ 31（README/CLAUDE を持つ全フォルダ）＋
    ファイル 532: .md 377 / .py 85 / .yaml 30 / .mjs 22 / .js 15 / .json 3）。`**`・`](`・バッククォートの
    残骸を含む説明は 0 件（残る 2 件は本文が literal に `<pre>` / `<script>` を含むもの＝正しい）。
- **⑥ overlay の props 浅マージで来歴が混ざる**: 生成側が `descriptionSource:"source"` を入れた後に
  overlay が `description` だけを被せると、**人の文に「✓ 抽出」バッジが付く**。`mergeOverlayNode` で
  「overlay が description を持ち込むなら、生成側の `descriptionSource`/`Basis`/`Stale` を先に落とす」。
  逆に overlay 側が来歴を書いていればそれを尊重する（§9.4 の不変条件を merge で担保する）。
- **⑦ 鮮度（⚠）は overlay に `descriptionBasis` が無いと一生効かない**。実データ overlay の既存 12 件がまさにそれで、
  誰が書いたかも分からない。抽出器の stderr に「来歴なしの説明 N 件＋いまの basis」を出し、
  overlay へ書き写せば次回から ⚠ が効くようにした（AI の次の提案パスは ⚠ だけを対象にすればよい）。
- **⑧ 説明が増えて初めて見えた CSS の漏れ**: インスペクタの説明欄が**折り返さず右へ流れて切れていた**。
  原因は `.de-jsonpanel textarea { white-space: pre }`（JSON タブ用）が、**同じ右パネルに同居する
  インスペクタの textarea 全部に効いていた**こと（`.de-jsonpanel` はタブごと包む外枠）。
  セレクタを `.de-jsonpanel .de-tabpane[data-tab="json"] textarea` へ絞り、`.de-desc-input` に
  `white-space: pre-wrap; overflow-wrap: anywhere` を明示。あわせて auto-grow の
  `height = scrollHeight` は **box-sizing:border-box では枠線 2px 分足りない**（折り返した最終行が数 px 欠ける）ので +2。
  **説明が 13 件しか無かった頃は誰も気づかなかった＝データが増えると UI のバグが初めて見える**。
- **検証**: verify.mjs に G11 セクション（6 チェック）を追加し **149/149 PASS**。内訳:
  ① flat の枠が段積み後の 3 プレートを囲み・プレートの実クリックで単層遷移し・枠の角は枠を選ぶ
  ② iso が塗りなし 4 隅・接地標高 0 の輪郭を描き、ラベルがプレート／プレート名のどれにも覆われない
  ③ webgl が 1 つの y の閉ループ＋プレート名より小さい寝かせラベルで、クリック対象でなく、Fit で 4 隅が画角内
  ④ バッジ 4 状態（✓ 抽出 / ▲ AI / ⚠ AI・要再確認 / ✎ 人）＋ツールチップ＋来歴なしは無バッジ＋
  `label→textarea` 隣接（mbse2 の検出方式）を維持 ⑤ インスペクタ編集で human へ昇格・⚠ 解消・台帳往復で残る
  ⑥ 実データで source 説明が 500 件以上・overlay 由来は "source" を名乗らない。
  `extract.test.mjs` は 45 → **66**（取得規則 9・正規化 2・キーを作らない 3・決定性 1・`--no-descriptions` 1・
  basis 変化 1・鮮度 4）、`layout_algos.test.mjs` は 131 のまま。
- **報告のみ（未修正）**: overlay ファイル の既存 12 件の説明は来歴不明のままバッジが出ない。
  `descriptionSource:"ai"` と現在の basis を書き写せば鮮度追跡に載るが、**誰が書いたかを推測で埋めない**方針で保留した。

## 2026-09-16 (G12-A) 対話層 P1 — 提案（proposal）／判定（decision）／適用（apply）

**AI はツールの外にいる。会話はファイル（JSON）で往復する**（§11）。ブラウザは提案を見せて判定を記録するだけ、
overlay を書くのは Node の `bin/apply.mjs` だけ、という役割分担そのものが今回の設計判断であり、
実装で踏んだ穴もほぼ全部「どちらの層が何を書いてよいか」の境界に集まっていた。

- **① `.de-node-shape` を持たないノード型がある（accent リングが 1 個しか出なかった）**: 影響範囲の強調を
  「ノード本体の stroke を書き換える」方式で実装したところ、`type:"pictogram"` の `viewer` に**何も出なかった**
  （アイコンだけを描く型は `.de-node-shape` 矩形を作らない）。検証が `rings: 2` を期待して `1` を返して発覚。
  **対策**: リングは**プレビュー層の独立した矩形**（箱の外側 5px・`fill:none`）として描く。
  型に依存せず、選択リング（`.de-selected`）とも喧嘩しない。**「既存要素の見た目を書き換える」より
  「上に重ねる」方が、派生表示としても後始末（`#de-preview` を remove するだけ）としても正しい**。
- **② `mountRenderer()` はレンダラを作り直す＝プレビューは `setSelection` と同じ場所で張り直す**。
  投影切替（2D/2.5D/3D）・図の遷移・テーマ切替はどれも `mountRenderer()` を通る。ここに
  `this.renderer.setPreview?.(this.preview)` を足さないと、提案を選んだまま 2D→3D→2D するとゴーストが消える
  （しかも状態としては生きているので「なぜか出ない」になる）。**派生表示は再マウント経路に必ず 1 行足す**。
- **③ インスペクタの折りたたみ（§8）を提案詳細に通してはいけない**。`DEFAULT_OPEN_INSPSECS` は空＝既定 closed
  なので、`makeInspectorCollapsible()` を通すと **op 一覧が畳まれた状態で出る**。このペインの唯一の目的が
  「✓ / ✗ を付ける」なのに、その前にもう 1 クリック要求することになる。提案詳細だけは意図的に素で描く。
- **④ §11.5 の「プロジェクトはバイト安定」は、口で言うだけでは守れない**。`withProjectUnchanged(label, fn)` で
  提案まわりの全ハンドラ（読み込み・選択・判定・書き出し）を包み、**その場で `projectToJSON` を前後比較**して
  食い違えば status にエラーを出し `proposalMutatedProject` に残す。検証も `window.diagramEditor.projectJSON()`
  （新設・保存形式そのものを返す）で読み込み前の基準と突き合わせる。**不変条件は実行時に自分で検算させる**。
- **⑤ overlay は「生成物を消せない」— これは契約の穴で、apply は黙って no-op にせず警告する**。
  §7.5 の `tags` は**和集合**、`edges`/`diagrams` は**再生成**なので、`set-tags` の `remove` も `remove-edge` も
  **overlay 自身のエントリにしか効かない**（rules を直さない限り再抽出で戻る）。`--graph` を渡したときは
  「そのタグ／エッジは生成側のもの」と名指しで warning を出す。**「効かない操作が静かに成功する」のが最悪**。
- **⑥ `set-props kind:"edge"` と `set-view` は、対象を先に overlay へ丸ごと写さないと元を壊す**。
  §7.5 の edges / diagrams は **id で丸ごと置換**なので、`{id, props}` だけの部分エントリを置くと
  生成側のエッジが「props しか持たないエッジ」に化ける。`--graph` があれば全体を clone してから patch を当てる
  （無ければ dangling として警告）。**浅マージの層と丸ごと置換の層が混在する構造では、op の粒度と
  マージ粒度のズレを吸収する側を決めておく**。
- **⑦ 冪等性を壊すのは「op ではなく整形」だった**（2 つ踏んだ）:
  - overlay ファイル は**インデント 1 スペース**。`JSON.stringify(x, null, 2)` で書き戻すと 1 回目の apply が
    **全行差分**になり、「何が変わったか」を人が読めなくなる。入力からインデントと末尾改行を検出して保つ。
  - `arrOf(overlay,'nodes')` を実在確認のたびに呼ぶと、**1 件も適用しない実行でも `"nodes": []` が生える**。
    読み込み時点の top-level キー集合（`hadKey`）を覚えて、**op が必要としなかった空セクションは書かない**。
    これで「reject / defer しか無い判定では 1 バイトも書かない」が成立する。
- **⑧ 警告条件を反転させていたのをテストが捕まえた**: `set-tags` の `remove` 警告を
  「overlay の tags に**無い**のに生成側にはある」で書いていた（＝両方が持っている一番ありがちな場合に黙る）。
  正しくは**生成側が持っていれば常に警告**。33/34 の 1 件がこれ。**「消えたはずのものが再抽出で戻る」系のバグは
  UI からは絶対に見えない**ので、apply 側の回帰テストでしか捕まらない。
- **⑨ op の 1 行表現は 2 か所にある（意図的な重複）**: `bin/overlay_merge.mjs` の `describeOp`（apply の stderr 用）と
  `src/editor.js` の `opSummary`（右ペイン用）。`build.mjs` は `src/` しか束ねず、`src` は `bin` を import できない。
  同じフィクスチャ（`verification/fixtures/sample.proposals.json`）を**ブラウザ側とノード側の両方のテストが読む**
  ことで、文言のズレを検出できるようにした（`0. 説明を設定: E-outputs` と `P-0001#0  説明を設定: E-outputs`）。
- **⑩ §7.5 のマージ実装は `bin/overlay_merge.mjs` へ一本化した**（`extract.mjs` からも `apply.mjs` からも同じ関数）。
  規則が 2 か所にあると「エディタで見えている形」と「apply が書く形」が必ずずれる。リファクタ後に
  実データの大きい構造図 を再抽出して **差分が新ファイル 1 件分だけ**（`bin/overlay_merge.mjs` のノード）であることを確認した。
- **検証**: verify.mjs に G12 セクション（7 チェック）を追加し **149 → 156/156 PASS**。内訳:
  ① PROPOSALS タブが VIEWS / Palette と並び、実ファイルピッカーで読み込めて件数と判定数が出る
  ② 右ペインに title/intent/rationale ＋ op 行（1 行表現・note・✓/✗・理由欄）＋ questions の回答欄
  ③ 既存は accent リング 2 個（outputs / viewer）・`add-node` はゴースト 1・ゴースト線 2・点線半透明・**モデルには入らない**
  ④ ✓/✗ と理由と回答が localStorage に入り、`projectToJSON` は読み込み前とバイト同一
  ⑤ `Export decisions ⬇` が §11.2 の形（判定済み op だけ・理由・回答）
  ⑥ 別提案へ切替／同じ行を再クリック／タブ離脱でプレビューが必ず消える
  ⑦ リロードをまたいで判定が残る（キーは「提案ファイル名 :: 提案 id」）。
  新規 `verification/apply.test.mjs` は **34/34**（7 op すべて・冪等・決定的・reject/defer は無書込・
  参照切れは exit 0・生成物は消せない警告・`--dry-run` は無書込・`--out`・overlay 以外を書かない・
  壊れた入力だけ exit 1・新規 overlay の作成）。`extract.test.mjs` 66・`layout_algos.test.mjs` 131 は不変。
- **報告のみ（未実装）**: プレビューは **flat のみ**（iso/webgl は `setPreview?.()` を持たないので無視）。
  判定中に 2.5D/3D へ切り替えるとゴーストは出ないが、状態は保たれ 2D へ戻れば復帰する。
  また §11.1 の op 語彙には **`project` を触る op が無い**ので、§7.5 の project 浅マージは apply からは到達しない
  （`extract.mjs` のマージ経路でのみ使われる）。語彙を増やさない方針に従い、そのままにした。

## 2026-09-16 (G12 運用) 削除したパスが overlay 経由で幽霊復活する

- **症状**: 残骸と確認した `_wip/transformer_prototypes/` と、未使用複製の `arc1/interactive/figures/` を
  git rm した後に再抽出したら、その 2 ノードがグラフに残り続けた。
- **根本原因**: §7.5 の overlay マージは「**未知の id は新規ノードとして追加**」する仕様。直前のラウンドで
  AI の説明を overlay に書き込んでいたため、実体が消えても overlay のエントリがノードを作り直していた。
  仕様どおりの挙動であり、バグではなく**運用の抜け**。
- **恒久対策**: 契約に §11.6 を追加＝**パスを削除したら overlay の該当エントリも消す**。
- **調査時の落とし穴（自戒）**: 幽霊の検出に `arc1\/interactive\/figures` という正規表現を使ったところ、
  実在する `figures.html` / `figures_cyc.html` まで一致して「まだ在る」と誤判定した。
  **id は前方一致でなく完全一致で照合する**（`ids.has(path)`）。overlay から消す側のフィルタも同様で、
  広い正規表現だと実在ファイルの説明まで巻き添えで消しかねない（今回は該当 2 件のみで無事だった）。
- **検証**: 削除 2 パスの id が graph から消え、同名前方一致の実在 6 ファイルが残ることを完全一致で確認。
  875 ノード / 説明 722。verify 156・extract 66・apply 34 は緑のまま。

## 2026-09-16 (G13) 文字サイズは「幾何」である／ペインの可変化／誤テキスト選択

報告は 3 つとも見た目の話に見えて、中身は全部「**同じ数が 2 か所に焼いてあった**」だった。
ラベルの px は CSS だけの話ではなく、箱の幅・行高・省略（…）の判定を決める**幾何のパラメータ**である。

- **① 13px は CSS と model.js の両方に焼いてあった**。`.de-node-label { font-size: 13px }` と
  `textWidthPx` の `ASCII 7.2 / CJK 13`、`flat_svg` の `LINE_H=16` / `SUBLABEL_MIN_H=40`、
  `wrapText(…, maxW/6.8)`、`iso_svg` の行送り 14、`extract.mjs` の `h:44`。**片方だけ上げると
  「幅は足りているのに … が出る」「サブラベルがラベルのアセンダに食い込む」が一斉に出る**。
  対策: 正本を `--de-node-font-base`（CSS）1 つにし、実測値は**比として**だけ残す
  （`7.2/13`・`16/13`・`40`・`6.8/13`・`14/13`）。`setNodeFontPx()` が両側の尺度を同時に動かす。
  webgl だけは CSS ではなく canvas にフォントを焼くので `nodeTextScale()`（基準 15px に対する倍率）を掛ける。
- **② `Math.round` の切り下げが 0.4px 足りずに … を出した**。必要幅 239.4px → `round` で 239 →
  `labelBoxWidth` が 199 に対しラベルが 199.4 で**省略が発火**。13px 時代は端数がたまたま上へ
  丸まっていただけで、**テストは通っていたが理由は偶然だった**（`fitsLabel` が初めて false になって発覚）。
  **「入る幅」を求める計算は常に `ceil`**。ただし上限クランプは `170*2.2 = 374.00000000000006` なので
  先に `round` してから `ceil` と `min` を取る（ceil すると 375 になり、既存の「2.2 倍で止まる」検証が落ちる）。
- **③ Fit の合否を `k`（ズーム倍率）で書いていたのが間違いだった**。守りたいのは
  「画面上でラベルが 6.5px 以上」で、`k >= 0.5` はその**13px 前提の言い換え**にすぎない。基準を 15px に
  上げると箱が広がって `k` は 0.473 に下がるが、実効は 6.5 → **7.1px と改善している**のに FAIL する。
  検証は**意味のある量（実効 px = 実測 font-size × k）で書く**。倍率は実装都合の中間変数。
- **④ 保存する px と画面の px は border 分ずれる**。ペイン幅を `de-leftw` に 321 と書いたのに
  `getBoundingClientRect().width` は 322（`border-right: 1px` ＋ content-box）。
  **px を外部に保存する要素は `box-sizing: border-box`**。でないと保存→復元のたびに 1px 育つ。
- **⑤ 携帯ではペインが `position: fixed` なので、inline 幅を当てると画面幅を越える**。
  `.de-jsonpanel` は `left:18vw` ＋ 実幅 380px ＝ 450px > 390px。`.de-app` が `overflow:hidden`
  なのでスクロールバーこそ出ないが、右端が切れる。`applyPaneLayout` は 720px 以下では
  **inline 幅を剥がし**、掴み手（フローに残る 6px の帯）も CSS で消す。
- **⑥ シェブロンをハンドルの中に置くと、ダブルクリックが 3 回効く**。`click`×2 が先に走り、
  そこへハンドルの `dblclick`（バブリング）が乗る＝奇数回で「押しても戻る」。
  `e.target.closest('.de-hsplit-btn')` で除外する。ドラッグ開始も同じ理由で除外が要る。
- **⑦ `user-select: none` は「全部に掛けて例外を戻す」ではなく「掛ける先を列挙する」**。
  `*` に掛けると JSON の textarea もインスペクタの説明欄も選べなくなる（コピペで壊れるのは
  ユーザが一番困る場所）。クロム側（viewport / メニュー / タブ / ツリー行 / op 行 / 掴み手 / ステータス）を
  明示列挙し、`.de-selectable` ＋ `textarea, input` で戻す。あわせて `pointerdown` の
  `preventDefault()` を**キャンバスのドラッグ経路だけ**に入れる（`closest('input, textarea')` は除外＝
  ダブルクリックのラベル編集がフォーカスを取れる。`preventDefault` しても `click`/`dblclick` は従来どおり届く）。
- **⑧ 文字サイズを変えたら幾何を作り直す経路は既にあった**。派生ノードの幅は `normalize` 時に決まるので、
  `rebuildProject({history:false})`（`projectToJSON → normalizeProject`）を通すだけで
  **手置き座標は保存形に残って保持され、自動配置ノードだけが新しい幅で置き直る**。
  新しい再計算関数を足さない＝Re-layout と挙動が食い違う余地を作らない。
  副作用として自動配置ノードの座標は動く（幅が変われば tree/layered の結果も変わる）ので、
  「位置は完全に据え置き・幅だけ」ではない。ここは仕様として受け入れた。
- **実測（1400×900・Fit 後の実効ラベル px）**: Directory `k .996 / 12.95px` → `k .904 / 13.56px`、
  Imports `k .500 / 6.50px` → `k .473 / 7.10px`。**倍率は下がるが読める大きさは上がる**。
  「特大」（1.45）でも Directory のラベルは箱と ▸N バッジに一度も重ならない（最小余白 10px を検証で固定）。
- **検証**: verify.mjs に G13 セクション（5 チェック）を追加し **156 → 161/161 PASS**。内訳:
  ① 基準 15px 以上・文字サイズで computed font-size が動く・箱が追従して（省略後の）ラベルが
  はみ出さず ▸N にも潜らない・リロードで残る ② 左右ペインが掴み手のドラッグで広がり幅が残る
  ③ シェブロン／View ▸ ペイン でレール（14px）へ畳め、キャンバスはノード数を保ったまま描画を続ける
  ④ キャンバスとメニューバーを横断するドラッグで選択文字列が空・JSON textarea の選択は従来どおり
  ⑤ Help ▸ 使い方 に `bin/extract.mjs` / `bin/rules` / `PROPOSALS` / `apply.mjs` / `graph.nodes` /
  文字サイズが載り、390px で収まってスクロールし、ページに横スクロールが出ない。
  既存 2 件は**期待値のほうを直した**（③ の Fit 判定・`extract.test.mjs` の `170x44` → `170x50`）。
  `layout_algos.test.mjs` 131・`apply.test.mjs` 34 は不変、`extract.test.mjs` 66（期待値のみ変更）。
- **報告のみ（未対応）**: iso / webgl のラベルは倍率に追従するが、**箱（3D の立体）の寸法は追従しない**
  （2.5D/3D のノード寸法は論理座標由来で、ラベルは箱の外に出る設計のため実害は無い）。
  また `--de-node-font-base` を変えても `.de-plate-label`（プレート名 15px 固定）と
  `.de-group-label` は動かない＝図の「見出し」は本文と別系統のままにした。

## 2026-09-16 (G14-A) ノードの実体を開く — 「開ける範囲」は実行場所で決まる／iframe は不透明オリジンで隔離する

グラフは「どこに何があるか」を持っているのに、実体を見るにはエディタを離れてリポジトリを開く必要があった。
§12 の「開く」はそこを埋める機能だが、**外部通信ゼロ（§6）と両立させる設計が本質**で、実装より不変条件が難しい。

- **① `?root=` を `project.sourceRoot` へ書き込んではいけない**。URL パラメータは「今この端末でどこに
  配信されているか」であって**著作データではない**。`project.sourceRoot` に代入すると、開いただけで
  `projectToJSON` が変わり §12.4 のハードゲート（開く操作はプロジェクトを変更しない）を破る。
  module 内の上書き変数（`setSourceRootOverride`・`setNodeFontPx` と同じ形）に置き、
  `openTargetOf` が `override ?? project.sourceRoot` で読む。**保存 JSON には一切出ない**ことを検証で固定した。
- **② `sandbox="allow-scripts"` に `allow-same-origin` を足した瞬間に隔離が消える**。両方を書くと
  iframe は**こちらと同じオリジン**になり、中のスクリプトが親の DOM・localStorage（自動保存のプロジェクト）
  へ届く。片方だけなら不透明オリジンのままで、`frame.contentDocument === null` を検証で固定できる
  （＝「親から覗けない」ことが、そのまま「向こうからも触れない」ことの観測可能な証拠になる）。
  同じ理由で **`srcdoc` は使わない**（取得した HTML を自分の DOM に通すことになる）。`src` で読ませる。
- **③ 別オリジンは「取得しない」ことを検証できる形で書く**。DOM に iframe が無いだけでは
  「fetch していない」ことを示せない。`performance.getEntriesByType('resource')` にその URL の
  エントリが 1 件も無いことまで見る（リクエストが飛べば失敗していても痕跡が残る）。
- **④ 404 のとき黙って空にしない**。開けない理由は 3 通り（未公開・抜粋なし／抜粋あり／別オリジン）で、
  ユーザにできる手当てもそれぞれ違う。`preview` があれば抜粋へ退避し、無ければ
  **「ローカルで `?root=` を付ける」「`--preview` を付けて再抽出する」**という次の一手まで書く。
  「この場所では開けない」は失敗ではなく**実行場所の性質**（§12.2）なので、正直に出すのが正しい。
- **⑤ `iframe` / `img` は 404 をイベントで区別できない**。`onerror` は画像しか発火せず、iframe は
  サーバの 404 ページをそのまま描いてしまう。埋め込む前に **HEAD で 1 回だけ叩く**。ただし HEAD 自体が
  失敗したとき（サーバ非対応・ネットワーク）は**握りつぶして埋め込みを試す**（probe の都合で
  開けるものを開けなくしない）。
- **⑥ 取得した本文は `textContent` 一択**。`innerHTML` に入れれば `<script>` は実行されないが
  `<img onerror>` は走る。`<pre>` ＋ `textContent` なら考えることが無くなる。200KB で打ち切って
  「(以下略)」を出す（巨大ファイルでモーダルを固まらせない）。
- **⑦ テストの落とし穴**: `loadProject` は `validateProject` を通るので、fixture の diagram に
  **`nodes: []` が無いと "nodes は配列で必須です" で読み込まれず、前の example のまま**進む。
  症状は「ボタンが見つからない」なので原因が遠い。in-page fixture には必ず `nodes: []` を書く。
- **⑧ 抽出器のリポジトリ root は `props.path: ""`**。空文字を「開ける」と解釈すると sourceRoot 自身
  （ディレクトリ）を開こうとして毎回 404 になる。**空 path は開き先なし**（ボタンは出すが disabled）と決めた。
  `~ext/…` の外部ノードも `rules.externals` で `href` が付くまでは同じ扱い。
- **検証**: verify.mjs に G14-A セクション（11 チェック）を追加し **161 → 172/172 PASS**。
  優先順（href > sourceRoot+path > preview > なし）・実ファイルのテキスト表示・`sandbox` 文字列と
  不透明オリジン・別オリジンの無通信・404 の 2 通りの退避・`projectToJSON` のバイト同一・
  `sourceRoot` の保存ラウンドトリップ・実データ（実データの大きい構造図）での `?root=` だけでの解決・
  390px での収まりと Esc / 背景クリック・Help の記載。`layout_algos.test.mjs` 131 /
  `apply.test.mjs` 34 / `extract.test.mjs`（G14-B 側で増加中）は不変。

## 2026-09-17 (G15) ロック既定 ON / 文字サイズ / §13 公開範囲 — 「CSS の宣言は SVG の属性に勝つ」

3 つの変更（ロックモード・文字を大きくしても箱から出ない・公開範囲）のうち、**ロックと公開範囲は
実機で意図どおり**だった。落ちたのは真ん中＝「はみ出さない」で、原因は SVG の**カスケード順**という
1 行の性質だった。数値（ellipsize の計算）は正しく、**描かれた字だけが違う**ので、
font-px を計算している側のユニット検証では永遠に捕まらない種類のバグである。

- **【未修正バグ・赤ガード】特大にすると手置きノードのラベルが箱の外へ大きくはみ出す**
  - **症状**: 文字サイズ「特大」(1.45) にすると、w/h を JSON に書いた箱（＝文字を大きくしても
    広がらない箱）でラベルが**左右に 52px** はみ出す（160×24 の箱にラベル bbox 265px）。
    出荷している `examples/ のサンプル構造図` でも `tools` ノードのラベルが 5.9px 外へ出る。
    目視は `scratchpad/g15_handplaced_xlarge.png`（「…長い日本語のラベ…」が箱を突き抜ける）。
  - **根本原因**: `flat_svg.fitFontPx()` は正しく縮小 px を計算し、`el('text', { 'font-size': '10.07px' })`
    と**プレゼンテーション属性**で渡している。しかし `theme.css` の
    `.de-node-label { font-size: var(--de-node-font) }` は**CSS 宣言**であり、
    **CSS 宣言はプレゼンテーション属性に必ず勝つ**（SVG 属性はカスケードの最下位＝作者スタイルシートの
    どの宣言にも負ける）。実測: `getAttribute('font-size')==='10.07px'` / `getComputedStyle().fontSize==='21.75px'`。
    つまり **`ellipsize()` は 10px で「入る」と判断した文字列を、ブラウザは 21.75px で描く**。
    G13 で「13px を CSS と model.js の 2 か所に焼いた」問題を `--de-node-font-base` 1 本に集約したが、
    その CSS 1 本が今度は**個別ノードの例外を認めない**という形で効いてしまった。
  - **恒久対策（プロダクト側・未実装＝報告のみ）**: 属性ではなく**インラインスタイル**で渡す
    （`t.style.fontSize = ...`／`el()` に style 対応を足す）。インラインスタイルは CSS 宣言より
    優先度が高いので 1 箇所の変更で効く。サブラベルの `font-size` 属性（`de-node-sublabel`）も
    まったく同じ理由で効いていないので同時に直すこと。**検証エージェントは修正せず赤ガードを先行敷設**。
  - **検証方法**: verify.mjs「g15: at 文字サイズ 特大 a hand-placed box (fixed w/h, so it cannot grow)
    still keeps its label inside …」＝手置き fixture（h=24/30/44/80/collapsed）＋ サンプル構造図
    を実 DOM の `getBBox()` で測り、箱の外へ出た px が 0 であることを断言。extra に
    `font`(computed) と `attr`(属性) を併記してあるので、**次に落ちたとき原因が即わかる**。

- **【未修正・G15 以前からの既存バグ】サブラベル（親パス）は箱幅に詰められていない**
  - **症状**: 実データ 実データの大きい構造図 の `Imports` ビューで **35 ノードのサブラベルが最大 52.6px
    箱からはみ出す**。**標準サイズでも出る**＝G15 の変更で生まれたものではない（G10 でラベル側だけ
    `ellipsize`／`wrapText` を入れ、サブラベルは素通しのまま `el('text', …, node.sublabel)` で描いている）。
  - **恒久対策（案・未実装）**: サブラベルもラベルと同じ `ellipsize(text, textW, subPx)` を通す
    （落とした全文は既に `<title>` へ回している経路がある）。
  - **検証方法**: verify.mjs「g15: sublabels (the parent path under the label) are clamped to the box
    like labels are …」（Imports ビュー・標準サイズで 0 件を断言）。**現状 FAIL＝35 件**。
  - 併せて **複数行ラベルは「行数が収まるときに各行の幅を見ていない」**（`appendLabel` は
    `lines.length > maxLines` のときだけ最終行を ellipsize する）。サンプル構造図 の 5.9px 超過はこれ。

- **ロックモード（既定 ON）は実機で意図どおり**: 実マウス／実タップで検証して、止まるもの
  （移動ドラッグ・ポート結線・経由点・ノード追加・ダブルクリック編集・Delete/Backspace）と
  止まらないもの（パン・ズーム・**選択→インスペクタ**・▸ 展開・↗ ドリルダウン・プレート遷移）が
  宣言どおり分かれていた。`de-locked` は `'0'/'1'`、**未設定＝ロック**でリロードをまたいで残る。
  390×844 hasTouch でも **G8 のタップ・ドリルダウンが生きている**（ロックの `!geomEditable` 分岐が
  `drag={mode:'pan', sx, sy}` を残し、pointerup の pan-クリック経路が `kind:'link'` を拾うため）。
  **右ペイン（インスペクタ）の編集はロック中でも通る**のは実装コメントどおりの意図的挙動。

- **【テスト側の教訓 1】既定値を変えると、実操作テストが「操作が効かない」形で静かに落ちる**。
  ロック既定 ON は、既存のドラッグ検査（2 か所）に `setLocked(false)` を足して通してある。
  逆に言えば**この 2 行が無ければスイートは赤**になり、原因は「ドラッグが効かない」という
  プロダクトのバグに見える。既定値を変える変更では、**実操作を含むテストを grep して
  前提を明示的に解除する**（今回は実装側が先に入れてあった）。

- **【テスト側の教訓 2】文字列検索の断言は、自分の fixture の語に当たる**。
  「visibility を宣言しない図では保存 JSON に visibility が出ない」を
  `!saved.includes('visibility')` で書き、fixture のタイトルを `'no visibility'` にしていたため
  **自分のタイトルにヒットして FAIL**した（1 サイクル溶かした）。キーの不在は
  **パースして `Object.keys(project)` で見る**。文字列検索を使うなら fixture にその語を入れない。

- **【テスト側の教訓 3】パンしたあとの要素座標は測り直す／クリック点は `hitTest` で確かめる**。
  最初の探索で「ロック中は ▸ が効かない」と誤検出したのは、**パンでその ▸ が左ペインの下へ回り込み、
  クリックがサイドバーに吸われていた**ため。恒久チェックでは
  「キャンバス矩形の内側 20px 以上」かつ「`renderer.hitTest(x,y).kind === 'expander'`」を
  満たす点だけを選ぶようにした（ノード本体・↗ バッジも同様）。

- **§13 公開範囲は宣言したときだけ効く（既存図はバイト同一）**: `visibilityOf` の解決順
  （明示 `props.visibility` → `href` の origin が `publicOrigins` → `project.visibility` → null）、
  `publicHostExposure`（private × 自分が公開と宣言したオリジンでのみ発火・`'null'` オリジンは無視）、
  `__visibility` が保存に出ないこと（実データの大きい構造図 は二重往復でバイト安定・`"__"` 皆無）を固定した。
  バッジは **flat 専用**（iso/webgl には出ない＝仕様）。🔒 は `opacity .34`、🌐 は不透明＋紙色の縁取りで、
  実データ Directory ビューは 15/15 が 🔒・🌐 は 0。露出バナーは固定色（#7a1414/#fff）なので
  ライト／ダークとも可読（目視 `g15_v_exposure_dark.png`）。
  **公開オリジンを持つプロジェクトを、その公開オリジン以外から開いてもバナーは出ない**
  （＝ローカルで開いているときに無駄に警告しない）ことも断言に含めた。

- **【§13.5 配信ゲートの穴・未修正】`.github/scripts/public_sync_guard.mjs` は `graph.nodes` の
  `props.preview` しか見ない**。契約 §13.5 の文言は「`props.preview` を持つノード」であって
  `graph.nodes` に限っていないが、`diagrams[].nodes[].props.preview`（手書き／別ツール由来の図ローカル
  ノード）は**素通りする**。抽出器は `graph.nodes` にしか preview を書かないので今のところ実害は無い。
  ついでに: JSON でなく **HTML に埋め込まれたグラフ**（単一ファイル化したレポート等）もゲートの
  対象外なので、「送る中身に宣言させる」防衛はファイル形式ごとに穴がある点は認識しておくこと。
  - **検証方法**: 新規 `verification/public_sync_guard.test.mjs`（11 件）。private 宣言・`props.preview`・
    `.public-deny` を止め、public / 宣言なし / ツール HTML / 無関係な JSON / 壊れた JSON は通し、
    引数エラーは exit 2（配信拒否の exit 1 と区別）、ステージングを 1 バイトも書き換えない、
    実データ 実データの大きい構造図 は今ステージングされたら必ず止まる、を固定。
    最後の 1 件が上記の穴の**赤ガード**（現状 10/11）。

- **検証**: verify.mjs に G15 セクション（17 チェック）を追加し **172 → 189（187 PASS / 赤ガード 2）**。
  `extract.test.mjs` は §13.4（rules.visibility / externals[*].public / 宣言なしはキーを出さない / 決定性）
  の 4 件を追加して 79 → **83**。`layout_algos.test.mjs` 131・`apply.test.mjs` 34 は不変。
  目視は `g15_locked_dir.png`・`g15_visibility.png`・`g15_handplaced_xlarge.png`・`g15_mobile_locked.png`・
  `g15_v_{overview,dir}_{flat,iso,webgl}_{light,dark}.png`（3 投影 × ライト/ダークで page error 0）。

## 2026-09-22 (§36–§38) 外部サービス・接地枠・キャプション — 「測る道具が壊れていた」ことに気づく

このラウンドで直した欠陥そのものは GRAPH_CONTRACT §36〜§38 に書いた。ここに残すのは
**測り方の失敗**のほう。3 件とも「実装のバグ」ではなく「検証者の手つきのバグ」で、
放っておくと同じ形で何度でも再発する。

- **ゼロという読みを、道具が動いていることを確かめずに信じた。** 図の箱数を数える probe が
  3 回続けて「0 箱・0 ラベル」を返した。実装が壊れたのだと思いかけたが、原因は**DOM の
  クラス名を推測で書いたこと**と、**`document` ではなく当てずっぽうに掴んだ `svg` 要素から
  `querySelectorAll` していたこと**だった。実在のセレクタは `.de-node-shape` /
  `.de-group-shape` / `rect.de-edge-label-bg` / `text.de-edge-label` / `g[data-id]` で、
  これは verify.mjs の既存チェックを読めば書いてある。
  → **規律: 新しい probe は、まず「既知の非ゼロ」を測って道具が動くことを見てから、
  目的の値を測る。** 0 は「問題なし」ではなく「測れていない」の可能性が常にある。
- **スクリーンショットの印象を測定値として報告した。** `externals_auto` を見て
  「ラベルが積み重なっている・外部の箱が枠からはみ出している」と書いたが、実測すると
  **重なり 0 件・食い込み 0 件**だった。図が混んで見えることと、幾何が壊れていることは別。
  → **規律: 「重なっている」「はみ出している」は数値を出してから言う。**
- **やってみるまで分からないものを、やらずに断言した。** 「外部は別図にするから Overview は
  混雑しない」と書いたが、`includeExternals: true` は全部の外部を引き込むので、外部を
  3 → 8 件に増やした時点で Overview は箱 19・ラベル重なり 4 になり、可読性チェック（g19c）が
  落ちた。図を分けたことと、Overview が何を引くかは別の設定だった。カテゴリの帯も、最初 LR で組んで**明らかに悪化**（9 列・箱が極小・線が
  下端の一本道に潰れる）してから TB に変えている。
  → **規律: 見た目に効く変更は、入れてから測る。入れる前の予想は根拠にしない。**

- **検査が「リポジトリが育った」ことで落ちるのと、「道具が壊れた」ことで落ちるのは違う。**
  `~ext` 根を足したとき g19 / g21 が落ちたが、中身は (a) g21 が「id にスラッシュがある」ことを
  外部ノードの条件にしていた（根にはスラッシュが無い）、(b) g19 が**グラフの性質**である
  外部名前空間の数を、集約後の**ビュー**から数えていた——の 2 件で、どちらも検査側の誤り。
  (b) は直す価値が高い: ビューの見せ方を変えるたびに落ちる検査は、遠からず「とりあえず
  数字を合わせる」で握りつぶされる。
- **`--no-descriptions` は「キーがどこにも無い」という強い契約**なので、根ノードに 1 つ
  固定文を足すだけで無条件に破れる（`extract.test.mjs` 120 → 119）。**生成物の既定値に
  文章を埋め込むときは、その文章を出さない指定が存在しないかを先に見る。**

## 2026-09-22 (§39) 上部クローム — 「読めない」の正体は、そもそも要らない表示だった

ユーザーの問いは 2 段階で来た。まず「右上の『<名称>- 』って何が書いてありますか？」「フッターの
『iso は〜』は？」、次に **「こんなに開いたものの履歴を表示する意味がわかりません。何のメリットが
あるんでしょうか？ <名称> だけでいいんじゃないですか？」**。最終形は GRAPH_CONTRACT §39。
ここに残すのは、そこへ至るまでに私がした**判断の誤り**のほう。

- **① 中身ではなく配置の問題だと見抜いたところまでは合っていた。** パンくずは
  `margin-left: auto` で右端へ押し出したうえ `max-width: 30vw`（携帯）で切っていたので、
  実測すると **「<名称> —」だけ**が残っていた。文言は最初から正しかった。
- **② だが「残す」という前提を疑わなかった。** 左へ移し、省略の向きを直し、専用行まで作った。
  ユーザーに「画面が小さくなるのでいまいち」と言われて初めて、**表示そのものの要否**を考えた。
  → **規律: 置き場所を直す前に「この表示は要るのか」を先に問う。** 要らないものをどこへ
  置き直しても要らない。専用行はキャンバスの高さを**常時**削る（実測 18〜20px）ので、
  代償の大きさに対して得ているものを毎回天秤にかける。
- **③ 「ここにしか出ない」という私の根拠が間違っていた。** 「仮想ビューは VIEWS ツリーに
  出ないので、ドリルダウン中の現在地はパンくずにしか出ない」と書いたが、**キャンバスに
  掘ったノード名のラベル付きの枠が描かれている**ことを勘定に入れていなかった。
  ツリーだけを見て「他に無い」と結論した。
  → **規律: 「ここにしか無い」と言う前に、同じことを示している場所を数え上げる。**
  数えたら 3 か所（ツリーの強調・枠のラベル・← ボタン）あり、パンくずは全部と重複していた。
- **④ 直した直後に、同じ種類の失敗をもう 1 回した。** `.de-crumb-cur` を `flex: 0 1 auto` に
  したため頭と一緒に縮み、携帯 390px で**両方が切れた**（`flex-shrink: 0` が要る）。
  直後に測ったので気づけたが、測らなければ「携帯対応済み」と報告していた。
  → **規律: 直したあとに必ず同じ条件で測り直す。**
- **⑤ ステータスバーに常駐する文言を足したくなったら、置き場所を間違えている合図。**
  「iso はビュー専用」は投影を切り替えるたびに出していたが、要約図の既定が 2.5D なので
  開いた瞬間に出て消えなかった。常に真である性質は tooltip（＝そのモードを選ぶ場所）へ。
- **副次的に見つかった欠陥**: パンくずはメニューバーの中で作られていたが、メニューバーは
  `mode: 'edit'` でしか作らない。つまり**閲覧専用パッケージには存在せず**、
  `refreshChrome()` が `this.titleEl` を無条件に触っていた。両モードで作るアイコンバーへ
  移して解消。背景に **view モードを通す検査が 1 件も無い**ことがある（未解決）。
- **検査の書き換えで学んだこと**: g7 は「パンくずが掘った先を示す」を見ていたが、パンくずを
  廃止したので**キャンバスの枠のラベル**を見るように変えた。これは辻褄合わせではなく、
  **元から枠のラベルの方が本命の手がかり**だったのを、検査が代理指標で見ていたということ。
  検査が消えた実装を見ていたら、守りたい性質は何だったのかを問い直す。
- **3 つ目も削った。** 見出しの来歴バッジ（`28 自動 ／ 4 手描き`）に対して「**28 自動って
  何ですか？ いらないです**」。これは重複ではなく**読み手に意味が取れなかった**例で、
  説明の付かない場所（見出し）に、説明の要る指標を置いていた。来歴そのものは線の太さで
  残っているので、消えたのは数の表示だけ。
- **足した表示は、足した本人が過大評価する。** この一連で削った 3 つ（パンくず・常駐の
  注意書き・来歴バッジ）は**全部、私が足してユーザーに指摘されて削った**もの。
  「あると便利かもしれない」で足す判断は通ってしまうが、要らないと分かるのは実際に見た人
  からだけ。→ **規律: 表示を足す前に ①同じことを示す場所が他に何か所あるか ②その場所で
  説明なしに意味が取れるか、を問う。**
- **「もう一段上げる」も情報の重みの判断だった。** プロジェクト名はアイコンバーの右端から
  メニューバーの右端へ上げた。上＝目に入りにくい位置で構わない、という判断は
  「名前は常に真で、読む頻度は低い」という性質と一致している。**置き場所の高さは、
  読む頻度に合わせる。**

## 2026-09-25 URL を数える経路では、PyPI に永久に気づけなかった
- **症状**: `<sub>/requirements.txt` が `capytaine==3.0.0` 以下 9 件を固定して
  いるのに、`discover_externals` の候補に **PyPI が 1 度も挙がらなかった**（確度「高」5 件に
  入らないどころか、依存としての証拠が 0 件）。
- **根本原因**: `manifest-dep` の証拠を「**ロックファイルの中に出てくる登録所の URL**」で
  取っていた。`package-lock.json` は 1 依存ごとに `registry.npmjs.org/...` を書くので npm は
  拾えており、それで足りているように見えていた。**requirements.txt は名前の列で URL が 1 行も
  無い**ので、URL を数える経路では原理的に見つからない。同じ穴が `Pipfile` /
  `pyproject.toml` / `Cargo.toml` にも開いていた。
- **恒久対策**: カタログに `depManifests`（`{ file, service, dep }`）。**ファイル名で登録所を
  特定**し、`dep` に当たる行が 1 行でもあれば証拠 1 本。`dep` を必須にして空の manifest で
  依存をでっち上げない。指せるのは `registry: true` のサービスだけ（検査が強制）。
  **依存パッケージ名は一切解釈しない**（第三者の名前の塊なので、そこから別のサービスを
  推測すると §36.3 の funding 誤検出と同じ失敗になる）。
- **検証方法**: `externals_discovery.test.mjs` に 7 件（拾えること／証拠がファイル名と行を
  指すこと／名前から別サービスを推測しないこと／空の manifest では拾わないこと／カタログの
  `depManifests` が死んだ辞書でないこと 3 件）。31 → 38 件。
- **一般化**: **「URL が無い＝外部との関係が無い」ではない。** §36.4 で「URL が 1 件も無い
  相手は散文から拾う」と決めたのと**同じ誤りの別の入口**だった。§36.4 では相手の名前が文章に
  出るので拾えたが、依存マニフェストに出るのは**依存の名前**で、登録所の名前はどこにも
  書かれていない。書かれていないものは**ファイルの名前**から特定するしかない。
  → **規律: 証拠の経路を 1 つ作ったら、「その経路に載らない書き方は何か」を 1 度数える。**

## 2026-09-25 新しい一群が増えても、警告を読めば機械が場所を教えてくれる
- **症状**（に見えたもの）: ソルバ実装で `<sub>/` の 80 ファイルが
  増え、「何をどう直せば図に反映されるか」が分からない状態。
- **実際**: 抽出器が自分で言っていた——`scopes: 11 declared, … (128 left unassigned)` と
  `⚠ summaries[overview_auto]: 31 本の関係が、端点がどの箱にも属さないため図に載らない`。
  **調べる前に、まず再抽出して警告を読むのが最短**だった。スコープ 1 件の宣言で
  未所属 128 → 50、落ちる関係 31 → 0。
- **⚠ 罠**: `left unassigned` は **0 にならないのが正しい**（`~ext` 43 ＋ 複数スコープに
  またがる根 7）。0 を目標にすると意味の無い `include` を足す。見るのは差分の説明可能性。
- **機械が決められないこと**: `include` を足して 1 箱にするか、箱を分けるか。**どちらでも
  警告は消える**ので、ここは人の判断（「読み手にとって別のものか」）。今回は言語も実行場所も
  違う 2 層なので分けた。
- **検証方法**: この 2 件は数（未所属・落ちた関係）で測れるので、再抽出のログを読むこと自体が
  検証。契約 §17.2 に手順と実測値を残した。

## 2026-09-25 実装は正しいのに検査が落ちた（`"__init__.py"` を派生データと誤認）
- **症状**: スコープ 1 件と PyPI を足しただけで、無関係な g7（二重往復で派生物が漏れない）と
  g15（`__visibility` は保存に出ない）が落ちた。診断は `{"stable":true,"dunder":true,…}`。
- **根本原因**: 述語が `json.includes('"__')` という**素朴な部分一致**で、キーだけでなく
  **値**が `__` で始まっても当たっていた。`<sub>/pkg/` が入って
  `"name": "__init__.py"` が 3 件現れた瞬間に発火した。**書かれた時点では偶然通っていた**
  だけで、Python パッケージが 1 つ入れば破れる検査だった。
- **恒久対策**: 判定を `/"__[A-Za-z0-9_]*"\s*:/`（**キーの形**）に統一。全 13 か所を直した。
  共有ヘルパを作りかけたが、同じ判定が `page.evaluate` の中（ブラウザ側）にもあり
  `ReferenceError: hasDerivedKey is not defined` で走査が止まったので、正規表現を直に書く形に
  した——**Node 側とブラウザ側で共有できる関数は無い**。
- **検証方法**: g7 に**述語そのものの検査**を追加（`"__derived":` 等は捕まえる／
  `"name": "__init__.py"` では当たらない／偽陽性の元が実データに本当にある）。259 → 260 件。
- **一般化**: **偽陽性は「検査を緩める」方向の圧力になる。** 落ちた検査を見て最初に浮かぶのは
  「この条件を外そう」だが、それは検査を骨抜きにするのと区別がつかない。やるべきは
  **述語が言いたいことを正確に書き直し、緩めた側が本来の漏れを捕まえることを別の検査で示す**こと。
  → **規律: 検査を緩めたら、緩めた述語自身の検査を同時に足す。**

## 2026-09-26 説明を読むために画面を狭くしていた（ホバーの吹き出し）
- **症状**（ユーザーの言葉）: 「今はボックス毎にクリックして右ペーンを開いて説明を読んでいますが、
  **右ペーンを開くと画面が小さくなるし、一回動作がふえる**」。
- **根本原因**: 説明の**置き場所**が右ペインしか無かった。図を順に理解する場面ではその代償が
  箱の数だけ掛かる＝**読むことが、読む対象を狭める**形になっていた。内容ではなく導線の欠陥。
- **恒久対策**: ポインタを置くと説明（とファイルならパス）が吹き出しで出る。**説明もパスも無い
  箱では出さない**——名前だけの吹き出しは箱のラベルの重複で、§39.5 で削った 3 つと同じ失敗になる。
- **検証方法**: verify.mjs に §40 の 8 件（出る／クリック不要＝選択が変わらない／遅延がある／
  ポインタを受けない／外へ出れば消える／端で折り返す／2.5D でも出る／図を切り替えると消えるが器は残る／
  説明の無い箱では出ない）。260 → 268 件。
- **一般化**: §39.5「足す前に、同じことを示す場所が他にあるか数えろ」の**裏返し**。
  **場所が 1 か所しか無く、そこへ行くのが高いときは、表示を減らすのではなく安い場所を 1 つ増やす。**
  見分ける問いは「その表示は**問われる前に**出るか、**問うたときに**出るか」。ホバーは後者。

## 2026-09-26 SVG の `<title>` では代わりにならなかった（採らなかった案の記録）
- 同じことができそうに見えたが、出るまで**約 1 秒**・様式も折返し幅も制御できず・端末によっては
  数秒で消える。**箱を次々に見ていく読み方には遅すぎる**。自前の吹き出しは実測 **152ms**。
- 検査は遅延の**下限と上限の両方**を見る（100ms 以上 400ms 未満）。下限だけだと「遅すぎる」に
  気づけず、上限だけだと「点滅する」に気づけない。**片側だけの閾値は、もう片側の失敗を見逃す。**
- ⚠ 検査の書き方でも 1 つ学んだ: 「置いた瞬間には出ていない」を**直後に読みに行って**確かめると、
  検査側の往復時間との競争になって当てにならない。ページ内の MutationObserver で
  **出た瞬間の時刻そのもの**を測る形にした。**タイミングの性質は、待って覗くのではなく計測する。**

## 2026-09-26 全箱に同じ印が付く表示は、情報量が 0（公開/非公開バッジの撤去）
- **症状**: ユーザー指摘「**今、公開/非公開が表示されますが、それはいらないです**」。
- **根本原因**: private リポジトリでは**ほぼ全部が 🔒**。実データの Directory ビューは
  **15/15 が 🔒・🌐 は 0** で、全箱に同じ印が付くだけの表示が右下の隅を占め続けていた。
  皮肉なことに、**当時の回帰チェックの文面（「15/15 が 🔒」）がそのまま撤去の根拠になった**。
  検査は「実装どおりか」は見るが「**その表示に意味があるか**」は見ない。
- **恒久対策**: 箱のバッジを撤去。公開範囲は右ペインの「公開範囲」行（**問うたら答える**）と、
  §13.2 の露出警告の赤帯（**装飾ではなく警告**なので残す）と、CI の配信ゲートで持つ。
- **検証方法**: 検査を「バッジがある」から「**バッジが 0 件**」へ反転（実データ・合成・特大字号の
  3 か所）。⚠ 撤去に伴って**重なり検査が死んだ**（バッジが無いので永久に真）ので、
  そのまま残さず「字を大きくしても復活しない」検査に置き換えた。
  → **規律: 消した実装の検査は、消したまま残さず「消えたままであること」の検査に作り替える。**

## 2026-09-26 遷移の途中の値を読んでいた（g17 のフレーク）
- **症状**: §40 の作業中に g17（選択したノードの周辺だけ濃く、他を淡くする）が 1 度だけ落ちた。
  診断は `fadedOpacity: 0.406939`——**既定値は .16** なので、明らかに遷移の途中の値。再実行で通った。
- **根本原因**: `.de-faded` は `transition: opacity .12s` を持つのに、検査は
  「select して 400ms 待ってから `getComputedStyle().opacity` を読む」という**固定の待ち時間**だった。
  ふだんは間に合うが、負荷がかかるとクラス付与が遅れて途中の値を掴む。
- **恒久対策**: 値が**2 回続けて同じになるまで** requestAnimationFrame で待ってから読む。
  閾値（`< 0.3`）を緩める方向には動かさない——緩めると「本当に淡くなっていない」を見逃す。
- **一般化**: **フレークは「落ちたら再実行する」という習慣を育てる。** それは検査全体の信用を削るので、
  1 度でも見たら原因を潰す。今回のように**自分の変更と無関係な検査が落ちた**ときこそ、
  「たまたま」で済ませずに読み方の欠陥を疑う。

## 2026-09-26 PC を直したら、スマホだけ取り残されていた（説明帯）
- **症状**: ユーザーの問い「スマホで見ている時ホバーを出すにはどうすればよいですか？」。
- **実測（390×844）**: 箱をタップしても**説明はどこにも出なかった**。右ペインは既定で畳まれており
  （`display:none`）、開くと**画面の 82%** を覆う固定オーバーレイ。つまりスマホは PC より 1 手多く、
  しかも図がほぼ見えない。**§40 で PC を直した結果、スマホとの差が開いていた**。
- **根本原因（対処の設計として）**: 「ホバーをどうタッチで再現するか」と考えると長押しやモード
  ボタンに行き着くが、それは問いの立て方が違った。タッチに無いのは**ホバーという状態**であって、
  **タップは既にしている**。足りないのは動作ではなく**説明の出し先**だった。
- **恒久対策**: 選択に連動する**画面下部の帯**。ボタンもモードも増やさない。
  出す／出さないは CSS の `(max-width: 720px), (hover: none)` に判定させる
  ——**JS で UA を見て端末を当てにいかない**（必ず外れる端末が出る）。
- **⚠ 実装して初めて見えた副作用**: 帯が出ると viewport が縮むので、**いま選んだ箱が帯の下に潜る**。
  しかも画面下端は**親指が一番届く場所**なので、これは稀ではなく毎回起きる。隠れた分だけ図を上げた。
- **検証方法**: §40.6 の 6 件（出る／帯が viewport の外にある／選択が無いときは出ない／
  下端の箱が潜らない／✕ で選択ごと外れる／PC には出ない）。268 → 274 件。
- **一般化**: **触った点に出す UI は、タッチでは指で隠れる。** PC で成立した表示をそのまま
  タッチへ持っていくときは、まず「指はどこにあるか」を考える。出し先を変えるのが本体で、
  ジェスチャを増やすのは最後の手段。

## 2026-09-26 「たまたま条件が揃えば通る」検査を書きかけた
- **症状**: §40.6 の「下端の箱が帯に潜らない」検査が、初回は `bottom:590 / vpBottom:756` で通った——
  つまり**その図でたまたま箱が下端に無く、潜る条件自体が起きていなかった**。通ってはいるが
  **何も見ていない**。
- **恒久対策**: 検査の側で**図を動かして対象の箱を下端（`vp.bottom - 24`）へ持っていき**、
  `nearBottom` を前提条件として一緒に検査する。直後の再実行で `tappedAt:811 / nearBottom:true /
  bottom:748 < vpBottom:756` となり、初めて本当に効いていることが確かめられた。
- **一般化**: **「PASS」は「検査が働いた」を意味しない。** 条件が成立していなくても通る検査は、
  無いのと同じどころか「見たつもり」を作るぶん害がある。
  → **規律: 検査は条件を待つのではなく、条件を**作って**から測る。前提が成立したことも一緒に主張する。**

## 2026-09-27 「出ません」の切り分け手段が無かった（版の指紋）
- **症状**: §40.6（スマホの説明帯）を配信した直後、「出ませんが。。キャッシュの問題？」。
- **確かめたこと**（推測で答えないための順序）:
  1. ワークフローの結果 — 配信ワークフローの run が **success**（17:58 UTC・対象コミット一致）
  2. **配信されたバイト列**を落として中身を検査 — `de-infobar` 13 箇所・`(hover: none)` 2 箇所と、
     新コードが全部入っていた
  3. そのバイト列を**モバイル 3 条件**（390×844 / 360×740 / 横向き 844×390）で実行 —
     **すべて正しく帯が出た**（横向きは幅 844 なので `max-width:720px` は外れるが
     `(hover: none)` が拾う、という設計どおりの挙動も確認できた）
  → 実装でも配信でもなく、端末が前の版を掴んでいた。
- **本当の欠陥**: 「出ない」こと自体ではなく、**利用者が自分で切り分けられないこと**。
  URL 固定の単一 HTML（1.2MB）なので、端末が古い版を持っていると新機能が一切現れず、
  しかもどの版を見ているか確かめる手段が無かった。
- **恒久対策**: ①Help に版の指紋（中身の sha1・7 桁）。②私有 viewer の配信に
  `_headers: Cache-Control: no-cache`（＝毎回サーバに確認。同じなら 304 で転送は増えない）。
- **検証方法**: §40.7 の 2 件（Help の値が配信 HTML の埋込み値と一致する／指紋に時刻を混ぜない）。
- **一般化**: **「動かない」と言われたら、まず自分の出荷物が相手に届いているかを測る。**
  実装を疑う前に「配信は通ったか」「配信されたバイト列に入っているか」「その物を動かすと
  どうなるか」の順。そして**同じ問いが次も起きるなら、切り分けの手段を相手の手元に置く**
  ——今回は指紋 1 つで「端末側の問題」と「直すべき問題」が分かれる。

## 2026-09-27 `100vh` は嘘をつく ──「KAS と BEM だけ出る」の正体
- **症状**（ユーザー）: 「いくつかのブロックしてでない。例えば KAS と BEM は出るが他はでない」
  「あと出たとしても、下で見切れていてタイトルくらいしか読めない」。
- **仮説の立て方**: 2 つの症状を**別々の不具合として追わない**。「一部だけ出る」と「見切れる」は
  *連続量*（隠れている量）の両端に見えたので、**箱ごとの帯の高さを測った**。
- **実測**（88px のツールバー想定）: 139px の KAS は 51px 見え、119px の BEM は 31px、
  99px の 7 個は 11px＝タイトル 1 行、59〜79px の 3 個は**完全に隠れる**。
  **ユーザーが「出る」と言った 2 つが、ちょうど帯の高い方 2 つだった**＝仮説が数字で一致。
- **根本原因**: `.de-app { height: 100vh }`。**iOS Safari の `100vh` はツールバーを含まない
  大きい方の高さ**なので、レイアウト下端が常にツールバーの裏。§40.6 で作った欠陥ではなく、
  **ずっとあった欠陥が表に出ただけ**（ステータスバーも携帯では隠れ続けていた。
  下端に何も置いていなかったので誰も気づかなかった）。
- **恒久対策**: `height: 100dvh`（＋ `100vh` を保険に残す）、`visualViewport` で最終的に合わせる
  `watchAppHeight()`、最下端に `env(safe-area-inset-bottom)`。
- **検証方法**: ヘッドレスにはブラウザ UI が無いので**普通には再現しない**。
  `Object.defineProperty` で `visualViewport.height` を layout viewport より小さくすり替え、
  `resize` を投げて iOS の状況そのものを作る。**直す前に落ちることも確かめた**
  （`appH:844 / barBottom:835 / fits:false` → 直後 `appH:756 / barBottom:747 / fits:true`）。
- **一般化その 1**: **複数の症状が来たら、まず「同じ 1 つの原因の程度差ではないか」を疑う。**
  今回は「出ない」と「見切れる」が同じ連続量の両端で、片方ずつ追っていたら遠回りだった。
- **一般化その 2**: **ユーザーが挙げた具体例は、仮説を数字で検算する材料になる。**
  「KAS と BEM」という 2 つの名前が、帯の高さの上位 2 つと一致したことで仮説が確定した。
  例を軽く流さず、**それが成り立つ条件を計算してみる**。
- **一般化その 3**: **環境にしか無いもの（ブラウザ UI・ノッチ・キーボード）は、実物が無くても
  その"効果"を作れば検査できる。** 端末が無いから測れない、ではない。

## 2026-09-27 「説明が無い」を埋めずに、別の行で語る（§41 内訳）
- **症状**（ユーザー）: 「中にあるブロックの説明を見ても…絶対パスだけが書いてあるものもある」。
- **実測**: あるソルバのサブツリー の 129 件のうち **51 件が説明ゼロ**（.csv 19・.json 15・フォルダ 10）。
  データファイルには**意図がどこにも書かれていない**ので、docstring を拾う仕組みでは永久に埋まらない。
- **恒久対策**: 列名・キー・拡張子の件数を `props.composition` として出す（機械が数えるだけ・常に最新）。
- **設計で一番悩んだところ**: これを `description` に入れるか、別キーにするか。
  **別キーにした。** 混ぜるとカバレッジが埋まったように見えて、「**誰も意図を書いていない**」状態が
  隠れる。→ **規律: 地図に自分の欠落を隠させない。埋めるのではなく、別の行で語る。**
  言い分けは「`description` は**なぜ在るか**、`composition` は**何が入っているか**」。
- **検証方法**: extract.test に 11 件（CSV/JSON/フォルダ/引用符/見出し無し/**内訳は description を埋めない**）、
  verify に 3 件、public_sync_guard に 1 件（列名も公開先へは出さない）。120→131 / 278→281 / 11→12。

## 2026-09-27 docstring を「行」で切っていた（尻切れ 18 件）
- **症状**: 説明が `…with the mirror images the` のように前置詞で終わる。
- **⚠ 私の最初の診断は外れていた。** 「120 字の打ち切りだ」とユーザーに言ったが、実際の値は 68〜73 字で
  上限に達していなかった。**原因は `describePy`/`describeJs` が docstring の最初の「行」を取っていたこと**で、
  折り返された文が改行で切れていた。→ **規律: 「切れている」を見たら、まず**どこで**切れたかを数える。
  上限に達していないなら、切ったのは上限ではない。**
- **恒久対策**: 段落へ繋いでから最初の 1 文。ただし**繋ぐのは折り返された行だけ**（長さ 40 字で判定）。
  素直に繋ぐと見出し＋本文が一続きの別物になる（実測: `doc/build_doc.mjs`）。
- **測り方**: 「末尾が前置詞・冠詞・助詞・記号の説明」を数える監査を書いた。**18 → 0**。
  目視ではなく**数えられる形**にしたので、次に壊れたらすぐ分かる。

## 2026-09-27 足した検査が、後続の検査の前提を壊した
- **症状**: §41 の検査を足したら、無関係な §40 の「図を切り替えると吹き出しが消える」が落ちた。
- **原因**: 私の検査が `goToDiagram('dir')` で**図を移動していた**。後続の検査は *別の図へ移ること* が
  前提で、先にその図へ行くと `goToDiagram` が無処理で返り（`id === currentId`）、
  `mountRenderer` が走らないので吹き出しが消えない。**製品の欠陥ではなく検査の副作用**。
- **一般化**: **検査は状態を共有している。** 同じページを使い回す検査群では、
  「自分が触った状態を元に戻すか、そもそも触らないか」を意識する。
  → **規律: 検査を足したら、足した検査だけでなく**周囲が落ちていないか**を必ず見る。**

## 2026-09-27 「開いた先に役割が無い」— 新概念を足さず、既にある概念を再帰にする（§42）
- **症状**（ユーザー）: 128 ファイルのスコープを開くと**ディレクトリが 10 個並ぶだけ**で、
  いくつのどういうグループに分かれているかも、その役割も分からない。
- **設計判断**: 「グループに属性を持たせる」という新しい仕組みを足すのではなく、
  **`scopes` を入れ子にできるようにした**。役割の宣言（名前・アイコン・説明・層）は §17 が
  既に持っており、足りなかったのは**最上位にしか存在しないこと**だけだった。
  → **規律: 足りない機能を見たら、まず「既にある概念を一段広げれば済まないか」を問う。**
  概念が 2 つになると、どちらで書くべきかを毎回考えることになる。
- **決め事で一番効いたもの**: **深い方から先に当てる**。「宣言順で最初が勝つ」だけだと、
  親を先に書いた瞬間に子が一生当たらず、しかも読み手にはその理由が見えない。
- **検証方法**: extract.test に 5 件（合成 id・深さが宣言順に勝つ・空の include の警告・
  閾値は最上位だけ・要約図は最上位だけ）、verify に 5 件（掘ると役割の箱・線が出る・
  葉はファイル・前方一致）。131→136 / 281→286。

## 2026-09-27 箱を並べてもエッジが 0 本だった（原因は 2 つ、どちらも別の場所）
- **症状**: sub-scope の 6 箱を出したのに、箱の間の線が 1 本も無い。
- **原因①（抽出側）**: グラフに**そもそも線が無かった**。`resolvePySpecifier` が
  パッケージ root をリポジトリ直下と決め打ちしており、`from pyrankine.bem import …` が
  1 本も解決していなかった（実体は `<sub>/`）。つまり
  **「検証コードがソルバ本体に依存している」という一番大事な関係が、ずっと図に無かった**。
  `fromDir` から遡って package root を探す形に直し、imports 165 → 341 本。
- **原因②（ビュー側）**: `mode: 'nested'` と `liftEdges` が**排他**だった
  （`if (mode==='nested') applyNested(...) else if (sel.lift) liftEdges(...)`）。
  中身を見せない箱には `lift: true` が正しい。実測: グラフに 108 本あるのにビューは 0 本。
- **一般化**: **「出ない」の原因は 1 つとは限らない。** 片方を直しても 0 のままだったので
  もう 1 つあると分かった。→ **規律: 直したのに数字が動かないときは、直した場所が
  間違っていたのではなく、**まだ別の原因がある**可能性を先に疑う。**

## 2026-09-27 「落ち着くまで待つ」の実装が間違っていた（g17 再発）
- **症状**: §42 の作業中に g17 がまた落ちた。`fadedOpacity: 1`（既定は .16）。
- **根本原因**: 2026-09-26 に私が書いた `settled()` が「**2 回続けて同じ値なら落ち着いた**」で、
  クラスを付けた直後の**遷移が始まる前**の 2 フレームがどちらも 1 だったため、そこで抜けていた。
  前回は「遷移の途中の値を読んでいた」を直したつもりで、**待ち方の欠陥を別の形で残していた**。
- **恒久対策**: `Animation.finished`（`el.getAnimations()`）で**遷移そのものの終了**を待つ。
  poll は非対応環境の保険として残し、アニメーションが残っている間は抜けないようにした。
- **一般化**: **「安定した」を値の同値で判定すると、始まる前と終わった後を区別できない。**
  状態の変化を待つなら、値ではなく**変化そのもの（イベント・Promise）**を待つ。

## 2026-09-28 仕組みを 1 か所で試して終わりにしていた
- **症状**（ユーザー）: 「あるソルバのサブツリー は階層構造になりましたが、**他のブロックの中身を開くと
  以前のまま**です。全ブロックに適用してください」。
- **私の抜け**: sub-scope の**仕組み**を作り、動くことを 1 ブロックで確かめた時点で「done」と
  報告していた。使う側から見れば、地図の一部だけが新しくなって**不揃いになった**状態。
  仕組みができたことと、地図が使える状態になったことは別。
- **対処**: 12 のトップレベルのうち、中身が 1 種類しかない advisory を除く **11 件すべて**に
  宣言（計 37 の sub-scope）。「全部に入っているか」を検査にした（1 つでも欠けたら落ちる）。
- **一般化**: **「仕組みを作った」は「適用した」ではない。** 汎用の機構を入れたら、
  その時点の対象**全部**に当ててから報告する。1 件だけ当てて残りを次回送りにすると、
  使う人は「直っていない」と感じる——実際その通りだから。
  → **規律: 横断的な機構を入れたら、適用の網羅性そのものを検査にする。**

## 2026-09-28 広い glob が、別のブロックの中身を奪う
- **危うかったこと**: 深さ優先で当てる（§42）ので、子スコープの include が広いと
  **別のトップレベルスコープの取り分まで取る**。`c/d` を `/top/sub/**` と書くと、
  深さ 1 の子が深さ 0 の `a` に勝ち、別ブロックの 979 ファイルを LS が横取りする。
- **対処**: 子の include は明示パスで書く。§42.6 に注意として残した。
- **一般化**: **優先順位の規則を足したら、その規則で「強くなった側」が何を奪えるかを数える。**
  深さ優先は便利だが、深い宣言ほど広く書ける＝事故も大きい。

## 2026-09-28 直しようのない警告は、本当の警告を埋もれさせる
- **症状**: 全ブロックへ sub-scope を入れた直後、重なりの警告が 2 → 10 件に増えた。
  中身は `a/b ⊆ c` など、**親の段で既に決着している**話ばかり。
- **判断**: 閾値を上げるのでも黙らせるのでもなく、**比べる対象を絞った**
  （最上位どうし・同じ親を持つ兄弟どうしだけ）。段をまたぐ比較は、子の側では何も判断できない。
- **一般化**: **「鳴っているが直しようがない」警告は、警告として失敗している。**
  受け手が取れる行動が無い通知は消すか、行動が取れる粒度に直す。

## 2026-09-29 「断る」のが正しかった理由が、いつの間にか消えていた
- **症状**（ユーザー）: System Overview のコネクタを直したいのに**錠が外れない**。
- **調べて分かったこと**: 断っていたのは仕様（§18.2）で、理由は「手で直しても次の再抽出で
  必ず消えるから」。**当時は正しかった**。
- **⚠ しかし帰る場所は元からあった**: `mergeDiagramInto` は「相手が生成図なら重ねる」（§18.4）ので、
  overlay に位置を書けば再抽出でも残る。この道が通ったのは §18.4 を入れたときで、
  そのとき**§18.2 の「だから断る」を見直していなかった**。
  → **規律: 制約を入れるときは理由を書く（これはできていた）。そして**別の機能で理由が
  消えたときに、その制約を見直す**。理由の書いてある制約は、理由が消えたら外せる。**
- **対処**: 断るのをやめ、錠を外すと「手直しモード」に入って**生成値との差だけ**を記録する。
  書き出した断片は `apply.mjs --tweaks` の入力そのもので、overlay へ重なり、再抽出でも残る。
- **設計の肝**: 焼き込まず**差分**にする。焼き込みは「複製して手描き」と同じで自動更新を捨てる。
  差分なら箱が増えても層が変わっても人の意図だけが残る。

## 2026-09-29 断らないなら、失う前に言う
- 錠を外せるようにした結果、**黙って失える**新しい経路ができた（動かして、書き出さずに再抽出）。
- ステータスは「動かせる」だけでなく「**書き出さないと消える**」まで言う。
  検査は 3 語（「手直し」「書き出」「消え」）が同時に出ることを要求する。
- **一般化**: **禁止を外すときは、禁止が防いでいた失敗の告知を同時に入れる。**
  禁止は失敗を防ぐ手段であって目的ではないので、外すなら別の手段で同じ失敗を防ぐ。

## 2026-09-29 既存の検査が落ちたが、性質ではなく文言だった
- `--tweaks` を足して必須引数の条件が変わり、「引数不足なら exit 1 ＋ usage」の検査が落ちた。
- 見ている性質（不足なら落ちる・usage を出す）は健在で、**期待していた文言だけ**が変わっていた。
  期待値を更新し、ついでに「`--tweaks` だけで `--overlay` が無ければ断る」（apply が書いてよいのは
  overlay だけ、という不変条件）を 1 件足した。
- **一般化**: 検査が落ちたら「性質が壊れたのか、性質の**表現**が変わったのか」をまず分ける。
  前者は実装を直し、後者は検査を直す。**どちらか分からないまま検査を緩めるのが一番危ない。**

## 2026-09-29 「平行移動したいのに折れ線ができる」── 掴む場所が 1 つで、意味も 1 つだった
- **症状**（ユーザー）: 線を平行移動させようとすると、頂点が作られて折れ線になるだけ。
- **原因**: 区間の中点 ○ は**常に頂点を足す**作りだった。直交配線の線で人がしたいのは
  たいてい「この区間を横へずらす」なのに、その操作が無かった。
- **対処（§46）**: 水平・垂直の区間の ○ は**区間ごと平行移動**（カーソルも ↕/↔ に）。
  箱につながる端の区間は端点を 1 つ複製してから動かす＝足が出て線は箱から離れない。
  斜めの区間と Shift＋ドラッグは従来どおり頂点を足す。
- **検査の落とし穴**: `ed.renderer` を投影切替の**前**に取ると旧 renderer（svg=null）を掴む。
  既定ビューが既に対象なら「別ビューなら移動して錠を外す」の分岐ごと飛ぶ。
  → 前提（投影・錠）は**状態を見て個別に**揃え、renderer はその後で取る。

## 2026-09-30 「掴んで離しただけ」が手直し 15 本として書き出された
- **症状**（ユーザーの実ファイル）: 線を数本直しただけなのに、手直しの断片に 15 本入っていた。
- **原因**: 自動ルートの線は ○ を掴んだ瞬間に内部点を経由点へ**実体化**する。動かさずに離すと
  「挿入した 1 点」だけを消していたので、実体化した経由点が残り、生成値との差として数えられた。
- **対処**: 掴む前の経由点を控え、動かさずに離したら**丸ごと**戻す（`restoreWaypoints`）。
- **一般化**: 「操作の準備」で状態を変える作りなら、取り消しは**準備ごと**戻す。
  追加した分だけ消す取り消しは、準備の副作用を取り残す。
- **関連**: 生成図のロックの説明が §44 以後も「編集不可」のままだった。しかも `updateLockButton` は
  錠を切り替えたときしか呼ばれず、図を移っても説明が古いまま残っていた → `openDiagram` でも呼ぶ。
- **表示の落とし穴**: `.de-iconbtn { display: inline-flex }` は `hidden` 属性を打ち消す。
  `[hidden] { display: none }` を足し、検査は属性ではなく**実際に描かれているか**（幅 > 0）で見る。

## 2026-09-30 「2 回流してバイト同一」が落ちたが、壊れたのは性質ではなく前提だった
- `project.rebuild` に出力先を書くようにしたら、決定性の検査（出力先を変えて 2 回流す）が落ちた。
- 性質（同じ入力なら同じ出力）は健在。**出力先が入力の一部になった**だけ。
  検査を「同じ引数・同じ出力先で 2 回」に直した。比較から rebuild を除外する形にはしない
  （除外すると rebuild 自体の非決定性を見逃す）。

## 2026-10-01 検査が「戻したあとの画面」を読んでいた
- §48 で「手描きの図では 🤖 の説明が『AI に渡す』になる」を検査したら落ちた。実装は正しく、
  検査が**図を元へ戻した後で**ボタンの説明を読んでいた（戻した先は生成図なので説明も変わる）。
- **規律: 画面の状態を読むのは、その状態にしている間に。** 後片付け（元の図へ戻す等）は読み終えてから。
- 仕様変更で既存検査（§45「手描きの図では 🤖 を出さない」）の前提が変わったときは、検査を消さずに
  新しい性質（「出る・役目が変わる」）へ書き換える。

## 2026-10-01 「＋ を押しても何も出ない」は、畳んだペインの中でタブだけ切り替えていた
- アイコンバーの ＋（パレット）は `setLeftTab('palette')` を呼ぶだけで、左ペインが既定のレール（畳み）だと
  `.de-railed > * { display:none }` で何も見えなかった。§49 の検査で、ボタンが「見えない」ことから発覚。
- **規律: 何かを「出す」操作は、それを隠している入れ物ごと開く。** 入れ物の状態を前提にしない。
- 検査側の落とし穴 2 つ: ①画面座標は**レイアウトが変わる操作（ペインを開く等）の後で**取る
  （先に取ると左ペインの木に当たって別の図へ飛んだ）。②「空白」は勘で足した画素ではなく
  **論理座標から**決める（画面の外に出てクリックがキャンバスに届かなかった）。

## 2026-10-02 「色を持てるのに出ない」— CSS のクラスは SVG の属性に勝つ
- §52 で書式パネルを作るために描画を読んだら、`style.fill` / `style.stroke` を SVG の**属性**で渡していた。
  `.de-node-shape { fill: var(--de-fill) }` は CSS 宣言なので属性より必ず勝ち、**値を持てても画面に出ていなかった**
  （文字サイズで一度踏んだのと同じ罠。appendLabel にコメントが残っていた）。
- 対処: `paint()` でインラインスタイルとして当てる。検査は属性ではなく **getComputedStyle** で見る。
- 検査の落とし穴: 選択中の箱は選択の青枠が線の色より優先される（正しい挙動）。書式を見るときは選択を外す。
- 「描く図」の判定は `!isGenerated` だけでは足りない。`dir` などの select を持つ図は生成の印が無くても
  graph から選ぶ図なので、`!model.select` も条件に入れる（既存検査 g5 がこれで落ちて判明）。

## 2026-10-02 「描き直しのたびに消えるもの」は、描き直しと選択の両方で描く
- §53 のサイズ変更ハンドルを renderer の update 後フックだけで描いたら、**箱を選んだだけ**（update が走らない）
  では前の箱のハンドルが残り、掴んだつもりで箱そのものを動かしていた。select() でも描き直す。
- 検査の落とし穴: 右端に置いた箱は右ペイン（Inspector）の下に隠れる。Ctrl＋クリックが Inspector のボタンに
  当たって「複数選択が効かない」ように見えた。**検査で置く位置は、ペインに覆われない範囲に**。
  当たった要素を `document.elementFromPoint` で確かめると一発で分かる。

## 2026-10-03 「続けて引ける」は「箱が動かせない」と同じものだった
- §49 でコネクタを選んだままにしたのは「何本も引くときに楽」という作り手の都合。使う側から見ると、
  1 本引いたあとに箱をつかむと**移動ではなく次の線の元**になり、「線をつなぐと箱が動かせない」と報告された。
- **規律: 状態を持ち続けるモード（武装・ツール選択）は、終わったら自動で抜ける**。続けたい人には別の手段
  （Shift＋ドラッグ）を用意する。モードの中でも「明らかに別の意図」（5px 以上のドラッグ）は奪わない。

## 2026-10-04 「1 文字ショートカット」と「打てば書ける」はぶつかる
- §59 で「箱を選んで打てば書ける」を入れると、L（ロック）・O（開く）が先に食ってしまい、`Lorem` と打つとロックがかかる。
- **規律: 文字を書ける状態（描く図で箱を 1 つ選択）では、文字入力を 1 文字ショートカットより先に判定する**。
  ショートカットは修飾キー付きか、選択を外した状態でだけ効かせる。検査では `L` で始まる語を打ってロックが変わらないことを見る。
- `hidden` 属性は `display: grid` を持つクラスに負ける（§53 の `.de-iconbtn[hidden]` と同じ）。モードで隠す区画には `[hidden]{display:none !important}` を書く。

## 2026-10-13 道具の検査を道具の外のデータに依存させない（架空の見本リポジトリ）
- 生成図まわりの検査（ドラッグ昇格・接地枠・層帯・吹き出し・手直し・ロック…）が、開発元の実リポジトリの図でしか
  回っていなかった。配った先では一度も回らない。`fixtures/sample_repo/`（架空）を rules + overlay で抽出した
  `fixtures/sample_graph.json` に**同じ判定式**を当て直した（`sample_graph.checks.mjs`）。数と id だけ見本に合わせる。
- 見本は「形」を揃えるのが要点: スコープの入れ子・3 層・配信表（src|dest）と公開/非公開の配信先・外部・説明・内訳・
  表示上限を超えるテキスト・バイナリ・除外されるファイル（coverage の内訳が 0 件だと検査が空振りする）。
- コミット済みの図＝いま抽出し直した図、を検査に入れる（`sample_graph.mjs --check`）。rules だけ直して図を作り忘れると、
  以降の検査は古い図を見て通ってしまう。
- 見本で初めて出たバグ: リフトエッジの自動経路（バスバー）は入る辺を自由に選ぶ（同じ帯の隣どうしを下回りの U 字で結ぶ）。
  §46 の手直しで経由点に実体化すると、端点だけ既定のポート辺（上）へ戻り、最後の足が**箱を縦断して**反対側に刺さっていた。
  `edgePolyline` の経由点つきの経路で、リフトエッジの端点は「隣の経由点を向く辺」に置く（既定の辺が既に向いていれば動かさない）。
- 検査の落とし穴: 掴む区間が画面の下端にあると、60px 引いたポインタが画面の外へ出て 2 回目のドラッグが届かない。
  掴む前に区間を画面の中央へ寄せる。
