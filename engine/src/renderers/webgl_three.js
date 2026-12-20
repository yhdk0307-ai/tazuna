// webgl_three.js — 本格 3D レンダラ（Three.js / 自由回転）
// vendor/three.module.min.js を遅延ロード（CDN 不使用・自己完結）。
// ロード順: ① window.__DE_THREE_NS__（build.mjs が classic script 化した名前空間。
// インラインのみで完結し、どんな CSP 配下でも動く＝dist/Artifact 用）
// ② window.__DE_THREE_SRC__（インライン文字列 → Blob URL。script-src blob: が必要）
// ③ vendor から動的 import（開発時）。
// 論理座標 (x, y) → three (x, z)、レイヤ標高 → y。ラベルは常時正対の Sprite。

import { registerRenderer } from './renderer.js';
import { groupRect, layerById, nodeTextScale, layerBandOffset } from '../model.js';
import { edgePolyline } from '../layout.js';
import { ICONS } from '../icons.js';
import { SHAPES3D, SHAPE3D_BY_ICON, buildShape3D, SHAPE_FOOT, PED_R, PED_H } from '../shapes3d.js';

let THREE = null;
export async function loadThree() {
  if (THREE) return THREE;
  if (typeof window !== 'undefined' && window.__DE_THREE_NS__) {
    THREE = window.__DE_THREE_NS__;
  } else if (typeof window !== 'undefined' && window.__DE_THREE_SRC__) {
    const blob = new Blob([window.__DE_THREE_SRC__], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    THREE = await import(url);
    URL.revokeObjectURL(url);
  } else {
    THREE = await import(new URL('../../vendor/three.module.min.js', import.meta.url).href);
  }
  return THREE;
}

const S = 0.02;        // 論理px → three 単位
const WG_PLATE_T = 10;    // プレート厚（論理px）
const WG_BOX_H = 34;      // ノード箱高（論理px）
// 3D ピクトグラムの寸法は shapes3d.js から共有（webgl / iso で同一に保つ）:
//   SHAPE_FOOT=フットプリント(ノード幅比) / PED_R=台座半径(ノード幅比) / PED_H=台座厚(論理px)
const WG_SHAPE_FOOT = SHAPE_FOOT, WG_PED_H = PED_H, WG_PED_R = PED_R;

const cssColor = name =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';

class WebGLThreeRenderer {
  mount(model, container, ctx = {}) {
    this.container = container;
    this.model = model;
    this.ctx = ctx;                 // { onNodePick(id) } — クリック遷移コールバック
    this.texCache = new Map();      // アイコンテクスチャ共有キャッシュ
    this.disposed = false;
    this.el = document.createElement('div');
    this.el.style.cssText = 'position:absolute;inset:0;cursor:grab;';
    container.appendChild(this.el);
    this.msg = document.createElement('div');
    this.msg.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;font:13px sans-serif;color:var(--de-soft);padding:24px;';
    this.msg.textContent = '3D を初期化中…';
    this.el.appendChild(this.msg);
    loadThree().then(() => { if (!this.disposed) this.init(); })
      .catch(err => this.showFailure(err));
  }

  // WebGL 初期化に失敗しても固まらせない。原因を表示し「2D で表示」への導線を出す
  // （起動が 3D に依存しないよう既定は 2D。ここは切替後の保険）。
  showFailure(err) {
    if (this.disposed || !this.msg) return;
    this.msg.textContent = '';
    const p = document.createElement('div');
    p.style.cssText = 'max-width:340px;line-height:1.7;';
    p.textContent = `この環境では 3D 表示を初期化できませんでした（${(err && err.message) || err}）。2D / 2.5D は利用できます。`;
    this.msg.appendChild(p);
  }

  init() {
    try {
      const T = THREE;
      this.scene = new T.Scene();
      this.scene.background = new T.Color(cssColor('--de-stage') !== '#888' ? cssColor('--de-stage') : cssColor('--de-paper'));   // §166 2D と同じ無地の地
      const rect = this.el.getBoundingClientRect();
      this.camera = new T.PerspectiveCamera(42, rect.width / Math.max(1, rect.height), 0.1, 500);
      this.renderer3 = new T.WebGLRenderer({ antialias: true, failIfMajorPerformanceCaveat: false });
      this.renderer3.setPixelRatio(Math.min(devicePixelRatio, 2));
      this.renderer3.setSize(rect.width, rect.height);
      this.el.appendChild(this.renderer3.domElement);
      this.msg.remove(); this.msg = null;
      this.initScene();
    } catch (err) {
      this.showFailure(err); // WebGL コンテキスト生成失敗（GPU 無効/iframe 制限等）でもブートを殺さない
    }
  }

  initScene() {
    const T = THREE;

    // 自作軌道カメラ
    this.orbit = { theta: -Math.PI / 4, phi: 1.05, dist: 26, target: new T.Vector3(0, 2, 0) };
    this.bindOrbit();

    this.root = new T.Group();
    this.scene.add(this.root);
    this.buildScene();
    this.buildFloorGrid();
    this.frameAll();

    const loop = () => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      this.applyCamera();
      this.renderer3.render(this.scene, this.camera);
    };
    loop();
  }

  unmount() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.renderer3?.dispose();
    this.el?.remove();
  }

  resize() {
    if (!this.renderer3) return;
    const rect = this.el.getBoundingClientRect();
    this.camera.aspect = rect.width / Math.max(1, rect.height);
    this.camera.updateProjectionMatrix();
    this.renderer3.setSize(rect.width, rect.height);
  }

  update(model) {
    this.model = model;
    if (this.root) { this.buildScene(); this.buildFloorGrid(); }
  }

  setSelection() { /* webgl はビュー専用 */ }

  // ─── シーン構築 ───
  // §23.1b 3D では段を**真上に積む**。2D / 2.5D は帯を地面の上でずらして層を見せているが、
  // 3D は標高が本物の第 3 軸なのでずらす必要が無く、ずらすと階段状になって「同じ場所の別の層」に
  // 見えない。ここで帯のずれ（layerBandOffset）を引いた**表示専用の写し**を作る。
  // ⚠ ビュー専用なので写しで安全（webgl は編集しない・クリックは id で拾う）。
  //   板には整列後の矩形を明示座標として焼くので、写しの中で groupRect が揃え直すことはない。
  flattenBands(model) {
    const off = layerBandOffset(model, 40);   // webgl は板を pad 40 で描く（下の groupRect と揃える）
    if (!off.size) return model;
    const sub = (layer, x, y) => { const o = off.get(layer); return o ? { x: x - o.dx, y: y - o.dy } : { x, y }; };
    return Object.assign({}, model, {
      nodes: model.nodes.map(n => Object.assign({}, n, sub(n.layer, n.x, n.y))),
      groups: model.groups.map(g => {
        if (g.kind !== 'platform' || !g.layer) return g;
        const r = groupRect(model, g, 40);
        return Object.assign({}, g, sub(g.layer, r.x, r.y), { w: r.w, h: r.h });
      }),
    });
  }

  buildScene() {
    const T = THREE;
    this.root.clear();
    // this.model は編集側の真実、this.viewModel は**実際に描いた座標**（段を真上に積んだ写し）。
    // 検査は描いたものを見るべきなので、両方を残す。
    const model = this.flattenBands(this.model);
    this.viewModel = model;
    const ink = new T.Color(cssColor('--de-line'));
    const fill = new T.Color(cssColor('--de-fill'));
    const fillAlt = new T.Color(cssColor('--de-fill-alt'));
    const accent = new T.Color(cssColor('--de-accent'));
    const soft = new T.Color(cssColor('--de-soft'));

    // モデル中心を原点へ
    const xs = model.nodes.map(n => n.x + n.w / 2), ys = model.nodes.map(n => n.y + n.h / 2);
    this.cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
    this.cy = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
    const P = (x, y, elev) => new T.Vector3((x - this.cx) * S, elev * S, (y - this.cy) * S);
    this.P = P;

    // §52 基本図形は 3D でもその形の「柱」にする（円→円柱・楕円→楕円柱・ひし形→四角柱を 45°・三角→三角柱）。
    // 2D で描いたものがそのまま立体になる、がこのツールの強み。四角と既存の部品は従来どおりの箱。
    const PRISM = { circle: 48, ellipse: 48, diamond: 4, triangle: 3 };
    const box = (cx, cy, w, h, elev, height, color, edgeColor, topColor, shape) => {
      const g = new T.Group();
      const segs = PRISM[shape];
      if (segs) {
        const d = shape === 'circle' ? Math.min(w, h) : null;
        const geo = new T.CylinderGeometry(0.5, 0.5, height * S, segs);
        const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ color }));
        const edges = new T.LineSegments(new T.EdgesGeometry(geo, segs > 8 ? 40 : 1), new T.LineBasicMaterial({ color: edgeColor }));
        const pos = P(cx, cy, elev + height / 2);
        // 三角柱は頂点を画面の上（-z）へ向け、外接箱が w×h になるよう寸法を合わせる
        const sx = (d ?? w) * S * (shape === 'triangle' ? 1 / 0.866 : 1);
        const sz = (d ?? h) * S * (shape === 'triangle' ? 1 / 0.75 : 1);
        for (const o of [mesh, edges]) {
          o.position.copy(pos); o.scale.set(sx, 1, sz);
          if (shape === 'triangle') o.rotation.y = Math.PI;
          g.add(o);
        }
        return g;
      }
      const geo = new T.BoxGeometry(w * S, height * S, h * S);
      // topColor 指定時は上面(+Y=index2)だけ別色。BoxGeometry の面順: +x,-x,+y,-y,+z,-z
      const mat = topColor
        ? [color, color, topColor, color, color, color].map(c => new T.MeshBasicMaterial({ color: c }))
        : new T.MeshBasicMaterial({ color });
      const mesh = new T.Mesh(geo, mat);
      const pos = P(cx, cy, elev + height / 2);
      mesh.position.copy(pos);
      g.add(mesh);
      const edges = new T.LineSegments(
        new T.EdgesGeometry(geo),
        new T.LineBasicMaterial({ color: edgeColor }),
      );
      edges.position.copy(pos);
      g.add(edges);
      return g;
    };

    // 丸い台座（薄い円盤・上面わずかに絞る）: ピクトグラムを接地させ大小のばらつきを吸収する
    const pedestal = (cx, cy, elev, rLogical, color, edgeColor) => {
      const g = new T.Group();
      // 上下同半径のストレート円柱 → EdgesGeometry が上下の円リングのみを描き、輪郭がすっきりする
      const geo = new T.CylinderGeometry(rLogical * S, rLogical * S, WG_PED_H * S, 48);
      const pos = P(cx, cy, elev + WG_PED_H / 2);
      const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ color }));
      mesh.position.copy(pos);
      g.add(mesh);
      // しきい値 40° → 側面ファセットの継ぎ目を無視し、上下の円リングだけを輪郭として描く
      const edges = new T.LineSegments(new T.EdgesGeometry(geo, 40), new T.LineBasicMaterial({ color: edgeColor }));
      edges.position.copy(pos);
      g.add(edges);
      return g;
    };

    // プレート（platform グループ + 自動プレート）
    const covered = new Set();
    const plates = [];
    for (const g of model.groups.filter(g => g.kind === 'platform')) {
      covered.add(g.layer || 'base');
      plates.push({ rect: groupRect(model, g, 40), layer: g.layer || 'base', label: g.label });
    }
    for (const layer of model.layers) {
      if (covered.has(layer.id)) continue;
      const nodes = model.nodes.filter(n => n.layer === layer.id);
      if (!nodes.length) continue;
      const x1 = Math.min(...nodes.map(n => n.x)) - 60, y1 = Math.min(...nodes.map(n => n.y)) - 60;
      const x2 = Math.max(...nodes.map(n => n.x + n.w)) + 60, y2 = Math.max(...nodes.map(n => n.y + n.h)) + 60;
      plates.push({ rect: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, layer: layer.id, label: layer.label });
    }
    for (const p of plates) {
      const elev = layerById(model, p.layer).elevation;
      // プレート: 上面=白(fill)・側面=グレー(fillAlt) で天面を際立たせる
      this.root.add(box(p.rect.x + p.rect.w / 2, p.rect.y + p.rect.h / 2, p.rect.w, p.rect.h, elev - WG_PLATE_T, WG_PLATE_T, fillAlt, ink, fill));
      if (p.label) {
        // プレート名は天面「左上角」に地色なしの太字 3D 文字として寝かせる（引き出し線・地色チップは廃止）。
        const s = this.surfaceText(p.label.toUpperCase(), { size: 30 });
        s.userData.kind = 'plate-label';
        // 既定カメラ(θ=-45°)では論理(maxX,maxY)角が画面の左上に来る。そこへ内側 inset だけ寄せて配置。
        const inset = 10;
        s.position.copy(P(p.rect.x + p.rect.w - inset - s.userData.logicalW / 2, p.rect.y + p.rect.h - inset - s.userData.logicalH / 2, elev + 1));
        this.root.add(s);
      }
    }

    // §10 container グループ: 高さを持たない「接地面の輪郭」＝床に落ちた線のループ。
    // platform（実体のある段）と役割が違うので、塗りも厚みも持たせない。ラベルはプレート名と
    // 同じ surfaceText を使うが、小さく・muted 色にして段のラベルと張り合わせない。
    // クリック対象にしない（userData.nodeId を付けない）＝プレート→単層遷移の邪魔をしない。
    {
      // ⚠ ここに `, 0` を混ぜてはいけない。標高が全部正のとき ground が 0 に貼り付き、
      //    **一番下の段よりさらに下**に接地枠だけが浮いて見えた（実測: 段は 240 なのに枠は 0）。
      //    接地枠は「一番下の段の高さ」に置く。段が 1 つも無い図だけ 0 へ落とす。
      const elevs = model.layers.map(l => l.elevation ?? 0);
      const ground = elevs.length ? Math.min(...elevs) : 0;
      for (const g of model.groups.filter(g => g.kind === 'container')) {
        const r = groupRect(model, g, 40);
        const corners = [
          P(r.x, r.y, ground), P(r.x + r.w, r.y, ground),
          P(r.x + r.w, r.y + r.h, ground), P(r.x, r.y + r.h, ground),
        ];
        const geo = new T.BufferGeometry().setFromPoints([...corners, corners[0]]);
        const line = new T.Line(geo, new T.LineDashedMaterial({ color: soft, dashSize: 0.14, gapSize: 0.1 }));
        line.computeLineDistances();
        line.userData.kind = 'container-frame';
        this.root.add(line);
        if (g.label) {
          const s = this.surfaceText(g.label, { size: 18, color: '--de-soft', weight: 700 });
          s.userData.kind = 'container-label';
          // プレート名と同じ規則: 既定カメラ(θ=-45°)で画面左上に来る論理(maxX,maxY)角へ内側 inset だけ寄せる
          const inset = 10;
          s.position.copy(P(r.x + r.w - inset - s.userData.logicalW / 2, r.y + r.h - inset - s.userData.logicalH / 2, ground + 1));
          this.root.add(s);
        }
      }
    }

    // meta.render3d で図全体の 3D 表現を統一できる:
    //   'shape' … 全ノードを 3D ピクトグラムに（アイコン未対応は cube にフォールバック＝ボックスを出さない）
    //   'icon'  … 全ノードを平面アイコンに（3D 形状/ボックスを出さない）
    // ノード個別は shape3d:'none'（平面アイコン強制）で上書きできる。
    const r3d = model.meta?.render3d;

    // ノード上端の標高／中心の標高（エッジ接続に使う）: nodeId → elevation(論理)
    this.nodeTop = new Map();
    this.nodeCenter = new Map();
    this.nodeMid = new Map(); // オブジェクトの 3D 中心の標高（中心どうしを直線で結ぶ）
    const setTop = (n, topH) => {
      const el0 = layerById(model, n.layer).elevation;
      this.nodeTop.set(n.id, el0 + topH);
      this.nodeMid.set(n.id, el0 + topH / 2);
      this.nodeCenter.set(n.id, { x: n.x + n.w / 2, y: n.y + n.h / 2 });
    };

    // ノード
    for (const n of model.nodes) {
      const elev = layerById(model, n.layer).elevation;
      const isFlat = n.type === 'pictogram' || n.type === 'actor';
      const iconName = n.type === 'actor' ? 'actor' : n.icon;
      // プロシージャル 3D 形状: shape3d 明示指定 > (ピクトグラム/shapeモード) アイコンからの自動対応。
      const forceIcon = r3d === 'icon' || n.shape3d === 'none';
      const forceShape = r3d === 'shape' && !forceIcon;
      let shapeName = forceIcon ? null
        : (n.shape3d && n.shape3d !== 'none' ? n.shape3d
          : (isFlat || forceShape ? SHAPE3D_BY_ICON[iconName] : null));
      if (!shapeName && forceShape) shapeName = 'cube'; // shapeモードは必ず立体化（ボックス回避）
      if (shapeName && SHAPES3D[shapeName]) {
        const isAccent = n.style?.accent;
        const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
        // 丸い台座（アクセントは淡いアクセント面）→ その上にピクトグラム
        const ped = pedestal(cx, cy, elev, n.w * WG_PED_R,
          isAccent ? accent.clone().lerp(fillAlt, 0.6) : fillAlt, isAccent ? accent : ink);
        ped.traverse(o => { o.userData.nodeId = n.id; });
        this.root.add(ped);
        const g = buildShape3D(T, shapeName, {
          fill: isAccent ? accent.clone().lerp(fill, 0.75) : fill,
          ink: isAccent ? accent : ink,
        });
        // フットプリント 24units → ノード幅の WG_SHAPE_FOOT 倍（2D アイコン比率に合わせた縮小）
        const k = (n.w * S * WG_SHAPE_FOOT) / 24;
        g.scale.set(k, k, k);
        g.position.copy(P(cx, cy, elev + WG_PED_H)); // 台座の上に載せる
        g.traverse(o => { o.userData.nodeId = n.id; });
        this.root.add(g);
        const hLogical = WG_PED_H + SHAPES3D[shapeName].h * (n.w * WG_SHAPE_FOOT / 24);
        setTop(n, hLogical);
        if (n.label) {
          const s = this.textSprite(n.label, { size: 22 });
          s.position.copy(P(cx, cy, elev + hLogical + 16));
          this.root.add(s);
        }
        continue;
      }
      if (isFlat || forceIcon) {
        // 3D 形状が無い/抑止したノード: 白座布団つきアイコンスプライト + ラベル（iso と同じ意匠）
        const iconS = this.iconSprite(iconName || 'block', { disc: true });
        if (iconS) {
          const sc = n.w * S * 0.85;
          iconS.scale.set(sc, sc, 1);
          iconS.position.copy(P(n.x + n.w / 2, n.y + n.h / 2, elev + n.w * 0.45));
          iconS.userData.nodeId = n.id;
          this.root.add(iconS);
        }
        setTop(n, n.w * 0.8);
        if (n.label) {
          const s = this.textSprite(n.label, { size: 22 });
          s.position.copy(P(n.x + n.w / 2, n.y + n.h / 2, elev + 12));
          this.root.add(s);
        }
        continue;
      }
      const h = WG_BOX_H;
      // §52 書式の塗り・線の色は 3D にも引き継ぐ（'none' や解釈できない値は既定色）
      const tc = (v) => { if (!v || v === 'none' || v === 'transparent') return null; try { return new T.Color(v); } catch { return null; } };
      const color = tc(n.style?.fill) || (n.style?.accent ? accent.clone().lerp(fill, 0.75) : fill);
      const edgeColor = tc(n.style?.stroke) || (n.style?.accent ? accent : ink);
      const b = box(n.x + n.w / 2, n.y + n.h / 2, n.w, n.h, elev, n.type === 'text' ? 1 : h, color, edgeColor, undefined, n.type);
      b.traverse(o => { o.userData.nodeId = n.id; });
      this.root.add(b);
      setTop(n, h);
      if (iconName) {
        const iconS = this.iconSprite(iconName, { disc: false });
        if (iconS) {
          const sc = Math.min(n.w, n.h) * S * 0.5;
          iconS.scale.set(sc, sc, 1);
          iconS.position.copy(P(n.x + n.w / 2, n.y + n.h / 2, elev + h + 4));
          iconS.userData.nodeId = n.id;
          this.root.add(iconS);
        }
      }
      if (n.label) {
        const s = this.textSprite(n.label, { size: 22 });
        s.position.copy(P(n.x + n.w / 2, n.y + n.h / 2, elev + h + (iconName ? 44 : 26)));
        this.root.add(s);
      }
    }

    // エッジ: オブジェクトの中心どうしを直線で結ぶ。depthTest=有効（既定）でオブジェクトが線に優先し、
    // 立体の内側を通る区間は自然に隠れる（オブジェクト優先で線が隠れる）。
    const nodeRef = ref => model.nodes.find(nn => nn.id === String(ref).split(':')[0]);
    for (const e of model.edges) {
      const fn = nodeRef(e.from), tn = nodeRef(e.__viaOut || e.to);   // §69 列をまたぐ線は下の印まで
      if (!fn || !tn) continue;
      const fc = this.nodeCenter.get(fn.id), tc = this.nodeCenter.get(tn.id);
      const fm = this.nodeMid.get(fn.id), tm = this.nodeMid.get(tn.id);
      if (!fc || !tc) continue;
      const a = P(fc.x, fc.y, fm), b = P(tc.x, tc.y, tm);
      const v = [a, b];
      const geo = new T.BufferGeometry().setFromPoints(v);
      const isAccent = e.style?.accent;
      const dashed = e.line === 'dashed' || e.line === 'dotted';
      const mat = dashed
        ? new T.LineDashedMaterial({
            color: isAccent ? accent : ink,
            dashSize: e.line === 'dotted' ? 0.05 : 0.12,
            gapSize: e.line === 'dotted' ? 0.07 : 0.1,
          })
        : new T.LineBasicMaterial({ color: isAccent ? accent : ink });
      const line = new T.Line(geo, mat);
      if (dashed) line.computeLineDistances();
      this.root.add(line);
      if (e.label) {
        // エッジラベルは線の中点。occlude=true（depthTest 有効）でオブジェクトの陰に隠れる
        const s = this.textSprite(e.label, { size: 13, pill: true, accent: isAccent, occlude: true });
        s.userData.kind = 'edge-label';
        s.position.copy(a.clone().add(b).multiplyScalar(0.5));
        this.root.add(s);
      }
    }
  }

  endpointLayer(ref) {
    const n = this.model.nodes.find(n => n.id === String(ref).split(':')[0]);
    return n ? n.layer : 'base';
  }

  // Canvas → Sprite（常時正対ラベル）。occlude:true で depthTest 有効＝物陰に隠れる
  // G13: webgl のラベルは CSS ではなく canvas のフォントで焼くので、View ▸ 文字サイズ の倍率を
  // ここで掛ける（size は「標準」での px。2D/2.5D と同じ倍率で一緒に大小する）。
  textSprite(text, { size = 22, pill = false, accent = false, letterSpacing = false, occlude = false } = {}) {
    const T = THREE;
    const dpr = 2;
    size = size * nodeTextScale();
    const font = `${letterSpacing ? '700' : '600'} ${size * dpr}px "Avenir Next","Helvetica Neue","Hiragino Sans","Noto Sans JP",sans-serif`;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;
    const spaced = letterSpacing ? text.split('').join('  ') : text;
    const tw = ctx.measureText(spaced).width;
    const padX = pill ? 18 * dpr : 6 * dpr, padY = pill ? 8 * dpr : 4 * dpr;
    c.width = Math.ceil(tw + padX * 2);
    c.height = Math.ceil(size * dpr * 1.3 + padY * 2);
    if (pill) {
      ctx.fillStyle = accent ? cssColor('--de-accent-soft') : cssColor('--de-paper');
      ctx.strokeStyle = accent ? cssColor('--de-accent') : cssColor('--de-muted');
      ctx.lineWidth = dpr;
      roundRect(ctx, dpr, dpr, c.width - dpr * 2, c.height - dpr * 2, c.height / 2 - dpr);
      ctx.fill(); ctx.stroke();
    }
    ctx.font = font;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = cssColor('--de-ink');
    ctx.fillText(spaced, c.width / 2, c.height / 2 + dpr);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    const mat = new T.SpriteMaterial({ map: tex, transparent: true, depthTest: occlude });
    const sprite = new T.Sprite(mat);
    const k = 0.011;
    sprite.scale.set(c.width / dpr * k, c.height / dpr * k, 1);
    sprite.renderOrder = occlude ? 1 : 10;
    return sprite;
  }

  // Canvas → プレート天面に寝かせた「地色なしの太字ラベル」（ビルボードでない＝回転と共に自然に隠れる）。
  // 高 dpr + 異方性フィルタでボケを抑える。地色チップは付けず --de-ink の字だけ（天面 --de-fill と両テーマ高コントラスト）。
  surfaceText(text, { size = 30, color = '--de-ink', weight = 800 } = {}) {
    const T = THREE;
    const dpr = 4; // 高解像度でレンダリング（ボケ対策）
    size = size * nodeTextScale();   // G13: 文字サイズ設定を 3D のプレート名／枠名にも効かせる
    const font = `${weight} ${size * dpr}px "Avenir Next","Helvetica Neue","Hiragino Sans","Noto Sans JP",sans-serif`;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;
    const spaced = text.split('').join(' '); // 字間を少し空けて可読性を上げる
    const padX = 6 * dpr, padY = 6 * dpr;
    const tw = ctx.measureText(spaced).width;
    c.width = Math.ceil(tw + padX * 2);
    c.height = Math.ceil(size * dpr * 1.3 + padY * 2);
    // 地色なし（透明キャンバス）に指定色の太字だけを描く（既定 --de-ink）。
    ctx.font = font;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = cssColor(color);
    ctx.fillText(spaced, c.width / 2, c.height / 2 + dpr);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = this.renderer3?.capabilities?.getMaxAnisotropy?.() || 8;
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    const k = 0.014;
    const w3 = c.width / dpr * k, h3 = c.height / dpr * k;
    const geo = new T.PlaneGeometry(w3, h3);
    const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: T.DoubleSide }));
    mesh.rotation.x = -Math.PI / 2; // 天面に寝かせる
    mesh.rotation.z = Math.PI;      // 面内 180°：既定カメラ(θ=-45°)で文字が上下正立に読める（逆さ解消）
    mesh.renderOrder = 2;
    mesh.userData.logicalW = w3 / S; // 論理サイズ（配置計算用）
    mesh.userData.logicalH = h3 / S;
    return mesh;
  }

  // アイコン → Canvas → Sprite（テクスチャはアイコン名でキャッシュ共有）
  iconSprite(name, { disc = false } = {}) {
    const prims = ICONS[name];
    if (!prims) return null;
    const key = `${name}|${disc}`;
    let tex = this.texCache.get(key);
    if (!tex) {
      const T = THREE;
      const px = 128;
      const c = document.createElement('canvas');
      c.width = c.height = px;
      const g2 = c.getContext('2d');
      if (disc) {
        g2.fillStyle = cssColor('--de-fill');
        g2.strokeStyle = cssColor('--de-soft');
        g2.lineWidth = 2;
        g2.beginPath(); g2.arc(px / 2, px / 2, px / 2 - 3, 0, Math.PI * 2); g2.fill(); g2.stroke();
      }
      const pad = disc ? px * 0.24 : px * 0.08;
      const s = (px - pad * 2) / 24;
      g2.save();
      g2.translate(pad, pad); g2.scale(s, s);
      g2.strokeStyle = cssColor('--de-ink');
      g2.lineWidth = 1.7; g2.lineCap = g2.lineJoin = 'round';
      for (const pr of prims) {
        if (pr[0] === 'p') g2.stroke(new Path2D(pr[1]));
        else {
          g2.beginPath();
          if (pr[0] === 'c') g2.arc(pr[1], pr[2], pr[3], 0, Math.PI * 2);
          else if (pr[0] === 'l') { g2.moveTo(pr[1], pr[2]); g2.lineTo(pr[3], pr[4]); }
          else if (pr[0] === 'r') {
            if (pr[5]) g2.roundRect(pr[1], pr[2], pr[3], pr[4], pr[5]);
            else g2.rect(pr[1], pr[2], pr[3], pr[4]);
          }
          g2.stroke();
        }
      }
      g2.restore();
      tex = new T.CanvasTexture(c);
      tex.colorSpace = T.SRGBColorSpace;
      this.texCache.set(key, tex);
    }
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sprite.renderOrder = 9;
    return sprite;
  }

  // クリック（無移動）で box / アイコンをレイキャスト → onNodePick
  pick(e) {
    if (!this.ctx?.onNodePick || !this.camera) return;
    const T = THREE;
    const r = this.renderer3.domElement.getBoundingClientRect();
    const ndc = new T.Vector2(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
    const rc = new T.Raycaster();
    // Line の既定 threshold=1（ワールド単位）は本シーンのスケールでは巨大すぎ、
    // 手前の箱の輪郭線がレイを吸ってしまう。実寸相当まで絞る。
    rc.params.Line = { threshold: 0.01 };
    rc.setFromCamera(ndc, this.camera);
    for (const hit of rc.intersectObjects(this.root.children, true)) {
      let o = hit.object;
      while (o && !o.userData.nodeId) o = o.parent;
      if (o?.userData.nodeId) { this.ctx.onNodePick(o.userData.nodeId); return; }
    }
  }

  // §166 床の格子。一番下の段の下に、論理 100px ごとの線（中心の線だけ濃く）。内容（root）の外に置くので Fit・クリックには効かない
  buildFloorGrid() {
    const T = THREE;
    if (this.floorGrid) { this.scene.remove(this.floorGrid); this.floorGrid.geometry.dispose(); this.floorGrid.material.dispose(); this.floorGrid = null; }
    const bb = new T.Box3().setFromObject(this.root);
    if (bb.isEmpty()) return;
    const cell = 100 * S, ext = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z, cell * 4) * 1.6;
    const n = Math.max(8, Math.ceil(ext / cell / 2) * 2);
    const dark = new T.Color(cssColor('--de-bg')).getHSL({ h: 0, s: 0, l: 0 }).l < 0.4;
    const g = new T.GridHelper(n * cell, n, dark ? 0x8a949b : 0x6b777f, dark ? 0x4a5258 : 0xc3cbd0);
    g.material.transparent = true; g.material.opacity = 0.7; g.material.depthWrite = false;
    g.position.set((bb.min.x + bb.max.x) / 2, bb.min.y - 0.003, (bb.min.z + bb.max.z) / 2);
    g.renderOrder = -1;
    this.scene.add(g); this.floorGrid = g;
  }

  // ─── カメラ ───
  applyCamera() {
    const { theta, phi, dist, target } = this.orbit;
    this.camera.position.set(
      target.x + dist * Math.sin(phi) * Math.cos(theta),
      target.y + dist * Math.cos(phi),
      target.z + dist * Math.sin(phi) * Math.sin(theta),
    );
    this.camera.lookAt(target);
  }

  // ツールバーの Fit ボタン用（回転角は保持し、全体が収まる target/dist に再フレーミング）
  fit() { if (this.root) this.frameAll(); }

  // Fit: bbox の 8 隅を現在のカメラ姿勢へ投影し、全部が画角に入る最小距離を解く。
  // 旧実装は「対角 × 0.85」の当て推量で、内容が横に広い図（§10 の接地枠を足した overview 等）を
  // 常に切り落としていた。FOV とアスペクトの両方を見るのでどの向き・どの縦横比でも収まる。
  frameAll() {
    const T = THREE;
    const bb = new T.Box3().setFromObject(this.root);
    if (bb.isEmpty()) return;
    bb.getCenter(this.orbit.target);
    const { theta, phi } = this.orbit;
    const dir = new T.Vector3(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)); // target → camera
    const forward = dir.clone().negate();
    const worldUp = new T.Vector3(0, 1, 0);
    let right = new T.Vector3().crossVectors(forward, worldUp);
    if (right.lengthSq() < 1e-8) right = new T.Vector3(1, 0, 0); // 真上/真下から見ている退化ケース
    right.normalize();
    const up = new T.Vector3().crossVectors(right, forward).normalize();
    const vFov = (this.camera.fov * Math.PI) / 180;
    const tanV = Math.tan(vFov / 2), tanH = tanV * Math.max(0.2, this.camera.aspect);
    let dist = 0;
    const c = new T.Vector3();
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z).sub(this.orbit.target);
      const z = c.dot(dir); // カメラ方向の成分（正＝カメラ寄り）
      dist = Math.max(dist, Math.abs(c.dot(right)) / tanH + z, Math.abs(c.dot(up)) / tanV + z);
    }
    this.orbit.dist = Math.max(6, dist * 1.06);
  }

  bindOrbit() {
    const elDom = this.el;
    let drag = null;
    const pointers = new Map(); // 2本指ジェスチャ（ピンチ=ドリー + 中点移動=パン）追跡
    let pinch = null;           // { dist, mid: {x,y} }
    elDom.addEventListener('pointerdown', e => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        drag = null;
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
        try { elDom.setPointerCapture(e.pointerId); } catch { /* 合成イベント等 */ }
        e.preventDefault(); e.stopPropagation();
        return;
      }
      drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, mode: (e.button === 2 || e.shiftKey) ? 'pan' : 'rotate' };
      try { elDom.setPointerCapture(e.pointerId); } catch { /* 合成イベント等 */ }
      elDom.style.cursor = 'grabbing';
      e.preventDefault(); e.stopPropagation();
    });
    elDom.addEventListener('pointermove', e => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        // 距離の変化 → ドリー（ズーム）
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist > 0 && pinch.dist > 0) this.orbit.dist = Math.min(200, Math.max(3, this.orbit.dist * (pinch.dist / dist)));
        // 中点の移動 → パン（既存 Shift+ドラッグと同じ式）
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const dx = mid.x - pinch.mid.x, dy = mid.y - pinch.mid.y;
        if (dx || dy) {
          const T = THREE;
          const right = new T.Vector3().subVectors(this.camera.position, this.orbit.target).cross(this.camera.up).normalize();
          const up = this.camera.up.clone();
          const k = this.orbit.dist * 0.0016;
          this.orbit.target.addScaledVector(right, dx * k).addScaledVector(up, dy * k);
        }
        pinch = { dist, mid };
        e.stopPropagation();
        return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.mode === 'rotate') {
        this.orbit.theta += dx * 0.006;
        this.orbit.phi = Math.min(Math.PI - 0.15, Math.max(0.15, this.orbit.phi - dy * 0.006));
      } else {
        const T = THREE;
        const right = new T.Vector3().subVectors(this.camera.position, this.orbit.target).cross(this.camera.up).normalize();
        const up = this.camera.up.clone();
        const k = this.orbit.dist * 0.0016;
        this.orbit.target.addScaledVector(right, dx * k).addScaledVector(up, dy * k);
      }
      e.stopPropagation();
    });
    elDom.addEventListener('pointerup', e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (drag && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5) this.pick(e);
      drag = null; elDom.style.cursor = 'grab'; e.stopPropagation();
    });
    elDom.addEventListener('pointercancel', e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      drag = null;
    });
    elDom.addEventListener('wheel', e => {
      e.preventDefault(); e.stopPropagation();
      this.orbit.dist = Math.min(200, Math.max(3, this.orbit.dist * Math.exp(e.deltaY * 0.0012)));
    }, { passive: false });
    elDom.addEventListener('contextmenu', e => e.preventDefault());
  }
}

// 3D 折線の弧長中点（Vector3 列）
function polylineMidpoint3D(v) {
  if (v.length < 2) return v[0];
  let total = 0; const seg = [];
  for (let i = 1; i < v.length; i++) { const d = v[i].distanceTo(v[i - 1]); seg.push(d); total += d; }
  let acc = 0; const half = total / 2;
  for (let i = 0; i < seg.length; i++) {
    if (acc + seg[i] >= half) { const t = seg[i] ? (half - acc) / seg[i] : 0; return v[i].clone().lerp(v[i + 1], t); }
    acc += seg[i];
  }
  return v[v.length - 1];
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

registerRenderer('webgl', () => new WebGLThreeRenderer());
export { WebGLThreeRenderer };
