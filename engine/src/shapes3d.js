// shapes3d.js — プロシージャル 3D ピクトグラムレジストリ（自前オーサリング・MIT・外部素材なし）
// Three の基本形状を合成して SE 向けの立体を定義する。2D アイコン（icons.js）と同じ
// 「プリミティブ列」思想。モノクロ様式（白/灰の面 + 墨の輪郭線）でレンダリングされるため
// 既存の箱・プレートと同じ世界観になる。
//
// 座標系: フットプリント 24×24 units（±12）・Y 上向き・接地面 y=0。全てセンター座標。
// プリミティブ:
//   ['box', cx, cy, cz, w, h, d, rotZdeg?]        直方体（rotZ は中心回り）
//   ['cyl', cx, cy, cz, r, h, axis?, rTop?]        円柱/円錐台。axis: 'y'(既定)|'x'|'z'
//   ['sph', cx, cy, cz, r]                          球
//   ['tor', cx, cy, cz, r, tube, axis?]             トーラス。axis は穴の向き
// 各エントリ: { h: 全高(units), prims: [...] }

export const SHAPES3D = {
  person: { h: 20, prims: [
    ['cyl', 0, 6, 0, 4.5, 12, 'y', 3],
    ['sph', 0, 15.5, 0, 3.6],
  ] },
  server_rack: { h: 22, prims: [
    ['box', 0, 11, 0, 15, 22, 11],
    ['box', 0, 4, -5.8, 12, 2, 1], ['box', 0, 8.5, -5.8, 12, 2, 1],
    ['box', 0, 13, -5.8, 12, 2, 1], ['box', 0, 17.5, -5.8, 12, 2, 1],
  ] },
  database: { h: 21, prims: [
    ['cyl', 0, 3.5, 0, 9, 6.4], ['cyl', 0, 10.5, 0, 9, 6.4], ['cyl', 0, 17.5, 0, 9, 6.4],
  ] },
  tank: { h: 24, prims: [
    ['cyl', 0, 8, 0, 9, 16], ['sph', 0, 16, 0, 8.9],
    ['cyl', 0, 1, 0, 10, 2],
  ] },
  pump: { h: 17, prims: [
    ['cyl', 0, 5, 0, 7, 10],
    ['box', 0, 12.5, 0, 9, 5, 9],
    ['cyl', 8.5, 5, 0, 2.2, 7, 'x'],
  ] },
  valve: { h: 15, prims: [
    ['cyl', -5, 4, 0, 4.5, 8, 'x', 1.5],
    ['cyl', 5, 4, 0, 1.5, 8, 'x', 4.5],
    ['cyl', 0, 8, 0, 1.4, 5],
    ['tor', 0, 11.5, 0, 3.6, 0.9, 'y'],
  ] },
  robot_arm: { h: 20, prims: [
    ['cyl', -2, 1.5, 0, 7, 3],
    ['box', -2, 8, 0, 5, 10, 5],
    ['sph', -2, 14, 0, 3.4],
    ['box', 3.5, 15.5, 0, 13, 3.4, 3.4],
    ['cyl', 10, 13.5, 0, 1.6, 4],
  ] },
  factory: { h: 22, prims: [
    ['box', 0, 5, 1, 21, 10, 15],
    ['cyl', -6, 12.5, 1, 3.4, 5, 'y', 0], ['cyl', 0, 12.5, 1, 3.4, 5, 'y', 0], ['cyl', 6, 12.5, 1, 3.4, 5, 'y', 0],
    ['cyl', 8, 15, -5, 2, 14],
  ] },
  warehouse: { h: 14, prims: [
    ['box', 0, 5, 0, 21, 10, 15],
    ['box', 0, 11, 0, 21, 2, 12],
    ['box', 0, 12.8, 0, 21, 1.6, 8],
    ['box', -6, 3, -7.6, 6, 6, 0.6],
  ] },
  building: { h: 28, prims: [
    ['box', 0, 12, 0, 14, 24, 14],
    ['box', 0, 26, 0, 10, 4, 10],
  ] },
  truck: { h: 12, prims: [
    ['box', 2.5, 6.5, 0, 15, 9, 9],
    ['box', -8.5, 4.5, 0, 6, 5, 8],
    ['cyl', -8, 2, 5, 2, 1.6, 'z'], ['cyl', -8, 2, -5, 2, 1.6, 'z'],
    ['cyl', 6, 2, 5, 2, 1.6, 'z'], ['cyl', 6, 2, -5, 2, 1.6, 'z'],
  ] },
  car: { h: 10, prims: [
    ['box', 0, 4, 0, 18, 4, 9],
    ['box', -0.5, 7.5, 0, 10, 3.6, 8],
    ['cyl', -6, 2, 4.8, 2, 1.6, 'z'], ['cyl', -6, 2, -4.8, 2, 1.6, 'z'],
    ['cyl', 6, 2, 4.8, 2, 1.6, 'z'], ['cyl', 6, 2, -4.8, 2, 1.6, 'z'],
  ] },
  antenna: { h: 24, prims: [
    ['cyl', 0, 1, 0, 5, 2, 'y', 6.5],
    ['cyl', 0, 12, 0, 1, 20],
    ['box', 0, 15, 0, 8, 0.8, 0.8], ['box', 0, 18, 0, 6, 0.8, 0.8], ['box', 0, 21, 0, 4, 0.8, 0.8],
    ['sph', 0, 23, 0, 1.2],
  ] },
  chip: { h: 6, prims: [
    ['box', 0, 3.5, 0, 12, 3, 12],
    ['box', 0, 1.5, 0, 15, 1.2, 10], ['box', 0, 1.5, 0, 10, 1.2, 15],
    ['box', 0, 5.2, 0, 6, 0.8, 6],
  ] },
  plc: { h: 15, prims: [
    ['box', 0, 7, 0, 11, 14, 7],
    ['box', 0, 3.5, -3.8, 9, 3, 0.8],
    ['box', -2.5, 11, -3.8, 4, 4, 0.8],
    ['box', 3, 11, -3.8, 2, 4, 0.8],
  ] },
  motor: { h: 12, prims: [
    ['box', 0, 1, 0, 15, 2, 10],
    ['cyl', -1, 7, 0, 5, 12, 'x'],
    ['cyl', 8, 7, 0, 1.3, 6, 'x'],
    ['box', -1, 11.5, 0, 6, 2, 6],
  ] },
  conveyor: { h: 8, prims: [
    ['box', 0, 5.4, 0, 23, 1.2, 8],
    ['cyl', -8, 6.5, 0, 1.1, 8.4, 'z'], ['cyl', 0, 6.5, 0, 1.1, 8.4, 'z'], ['cyl', 8, 6.5, 0, 1.1, 8.4, 'z'],
    ['box', -9, 2.5, 0, 1.4, 5, 7], ['box', 9, 2.5, 0, 1.4, 5, 7],
  ] },
  battery: { h: 16, prims: [
    ['box', 0, 6.5, 0, 14, 13, 9],
    ['cyl', -4, 14, 0, 1.6, 3], ['cyl', 4, 14, 0, 1.6, 3],
    ['box', 0, 10, -4.6, 10, 3, 0.6],
  ] },
  sensor: { h: 10, prims: [
    ['cyl', 0, 2.5, 0, 5.5, 5],
    ['sph', 0, 6.5, 0, 4],
    ['cyl', 0, 0.6, 0, 6.5, 1.2],
  ] },
  turbine: { h: 26, prims: [
    ['cyl', 0, 9, 0, 1.6, 18, 'y', 1],
    ['box', 0, 18.6, -1, 3, 2.4, 4],
    ['sph', 0, 18.6, -3, 1.4],
    ['box', 0, 22.1, -3.2, 1.6, 7, 0.7],
    ['box', 3, 16.8, -3.2, 1.6, 7, 0.7, -120],
    ['box', -3, 16.8, -3.2, 1.6, 7, 0.7, 120],
  ] },
  cloud: { h: 12, prims: [
    ['sph', -4, 6, 0, 4.4], ['sph', 1, 7.5, 0, 5.2], ['sph', 6, 6, 0, 4],
    ['box', 0, 4, 0, 15, 3, 7],
  ] },
  satellite: { h: 14, prims: [
    ['box', 0, 8, 0, 6, 6, 6],
    ['box', -8.5, 8, 0, 9, 0.6, 5], ['box', 8.5, 8, 0, 9, 0.6, 5],
    ['cyl', 0, 12.5, 0, 2.6, 3, 'y', 1],
  ] },
  crane: { h: 26, prims: [
    ['box', 0, 1, 2, 10, 2, 10],
    ['box', 0, 12, 2, 2.4, 20, 2.4],
    ['box', 2, 22.6, 2, 20, 1.6, 1.8],
    ['cyl', 9, 19.5, 2, 0.35, 5],
    ['box', 9, 16.5, 2, 2, 2, 2],
  ] },
  ship: { h: 12, prims: [
    ['box', 0, 3, 0, 20, 4, 9],
    ['box', -3, 7, 0, 8, 4, 7],
    ['cyl', 3, 8.5, 0, 1.2, 5],
  ] },
  // ── データ/ソフトウェア系の抽象 3D ピクトグラム（オントロジー図むけ）──
  cube: { h: 15, prims: [ // データキューブ/モデル成果物
    ['box', 0, 8, 0, 13, 13, 13],
    ['box', 0, 15, 0, 15, 1.4, 15],
    ['box', 0, 1, 0, 15, 1.4, 15],
  ] },
  monitor: { h: 18, prims: [ // ダッシュボード/チャート（棒グラフの画面 + スタンド）
    ['box', 0, 12, 0, 20, 12, 2],
    ['cyl', 0, 4.5, 0, 1.6, 6],
    ['box', 0, 1, 0, 10, 2, 6],
    ['box', -5, 9.5, 1.4, 2.6, 3, 0.6],
    ['box', 0, 11, 1.4, 2.6, 6, 0.6],
    ['box', 5, 12.5, 1.4, 2.6, 9, 0.6],
  ] },
  hub: { h: 12, prims: [ // ワークフロー/オーケストレーション（中心 + スポーク）
    ['cyl', 0, 1, 0, 10, 2],
    ['sph', 0, 7.5, 0, 3.2],
    ['sph', -8, 5, 0, 2], ['sph', 8, 5, 0, 2],
    ['sph', 0, 5, 8, 2], ['sph', 0, 5, -8, 2],
    ['box', -4, 6, 0, 8, 0.7, 0.7], ['box', 4, 6, 0, 8, 0.7, 0.7],
    ['box', 0, 6, 4, 0.7, 0.7, 8], ['box', 0, 6, -4, 0.7, 0.7, 8],
  ] },
  gateway: { h: 19, prims: [ // API ゲートウェイ（門形 + マーカー）
    ['box', -7, 8.5, 0, 3, 15, 6], ['box', 7, 8.5, 0, 3, 15, 6],
    ['box', 0, 17, 0, 20, 3, 6],
    ['box', 0, 1, 0, 22, 2, 8],
    ['sph', 0, 9, 0, 2.4],
  ] },
};

export const SHAPE3D_NAMES = Object.keys(SHAPES3D).sort();

// ピクトグラム配置の共有寸法（webgl / iso 両レンダラで同一に保つ）。
// フットプリント 24units をノード幅の SHAPE_FOOT 倍に縮小し、2D アイコン比率に整合させる。
export const SHAPE_FOOT = 0.46; // フットプリント（ノード幅比）
export const PED_R = 0.34;      // 丸い台座の半径（ノード幅比）
export const PED_H = 4;         // 丸い台座の厚み（論理px）

// icon 名 → 3D 形状の自動対応（nodes[].shape3d 明示指定が常に優先）
export const SHAPE3D_BY_ICON = {
  actor: 'person', user: 'person', users: 'person',
  robot: 'robot_arm', 'robot-face': 'robot_arm', assembly: 'robot_arm',
  database: 'database', 'database-import': 'database', 'database-export': 'database',
  server: 'server_rack', 'server-2': 'server_rack', 'server-cog': 'server_rack',
  storage: 'warehouse', 'building-warehouse': 'warehouse', box: 'warehouse',
  factory: 'factory', 'building-factory': 'factory', 'building-factory-2': 'factory',
  building: 'building', 'building-skyscraper': 'building', 'building-bank': 'building',
  vehicle: 'truck', truck: 'truck', 'truck-delivery': 'truck', 'truck-loading': 'truck',
  car: 'car', bus: 'car',
  battery: 'battery', 'battery-2': 'battery', 'battery-automotive': 'battery',
  'circuit-battery': 'battery', 'circuit-cell': 'battery',
  pump: 'pump', valve: 'valve',
  antenna: 'antenna', 'access-point': 'antenna', broadcast: 'antenna',
  cpu: 'chip', 'cpu-2': 'chip', chip: 'chip',
  sensor: 'sensor', 'temperature': 'sensor',
  conveyor: 'conveyor', 'transfer': 'conveyor',
  windmill: 'turbine',
  engine: 'motor', 'circuit-motor': 'motor', gear: 'motor',
  cloud: 'cloud', 'cloud-computing': 'cloud',
  satellite: 'satellite', drone: 'satellite',
  crane: 'crane', sailboat: 'ship', ship: 'ship', speedboat: 'ship',
  plc: 'plc', device: 'plc',
  tank: 'tank', droplet: 'tank', flask: 'tank',
  // データ/ソフトウェア系の抽象概念
  cube: 'cube', model: 'cube', package: 'cube', 'box-model': 'cube', stack: 'cube', 'brand-databricks': 'cube',
  chart: 'monitor', 'chart-bar': 'monitor', 'chart-line': 'monitor', dashboard: 'monitor',
  'device-desktop': 'monitor', 'device-analytics': 'monitor', report: 'monitor',
  workflow: 'hub', sitemap: 'hub', hierarchy: 'hub', 'binary-tree': 'hub', network: 'hub', topology: 'hub', share: 'hub',
  api: 'gateway', 'api-app': 'gateway', plug: 'gateway', route: 'gateway', 'building-arch': 'gateway',
};

const DEG = Math.PI / 180;
const HULL_T = 0.3; // シルエット輪郭の太さ（unit 空間）

// 反転ハル用ジオメトリ: 頂点を法線方向に一定量押し出したコピー。
// BackSide 描画すると、曲面（円筒側面・球・トーラス）にも視点依存の
// シルエット輪郭が全周に出る（EdgesGeometry はクリースしか引けない）。
function makeHullGeometry(T, geo, t) {
  const hull = geo.clone();
  const pos = hull.getAttribute('position');
  const nor = hull.getAttribute('normal');
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i,
      pos.getX(i) + nor.getX(i) * t,
      pos.getY(i) + nor.getY(i) * t,
      pos.getZ(i) + nor.getZ(i) * t);
  }
  pos.needsUpdate = true;
  return hull;
}

// 形状 1 体を Group として構築（モノクロ: fill 面 + 墨のクリース線 + 墨のシルエットハル）。
// T = THREE 名前空間。colors = { fill, ink }（THREE.Color）。
export function buildShape3D(T, name, colors) {
  const def = SHAPES3D[name];
  if (!def) return null;
  const group = new T.Group();
  const faceMat = new T.MeshBasicMaterial({ color: colors.fill });
  const edgeMat = new T.LineBasicMaterial({ color: colors.ink });
  const hullMat = new T.MeshBasicMaterial({ color: colors.ink, side: T.BackSide });
  const add = (geo, x, y, z, rot = {}) => {
    const mesh = new T.Mesh(geo, faceMat);
    const edges = new T.LineSegments(new T.EdgesGeometry(geo, 25), edgeMat);
    const hull = new T.Mesh(makeHullGeometry(T, geo, HULL_T), hullMat);
    for (const o of [hull, mesh, edges]) {
      o.position.set(x, y, z);
      if (rot.rx) o.rotation.x = rot.rx * DEG;
      if (rot.rz) o.rotation.z = rot.rz * DEG;
      group.add(o);
    }
  };
  for (const p of def.prims) {
    if (p[0] === 'box') {
      add(new T.BoxGeometry(p[4], p[5], p[6]), p[1], p[2], p[3], { rz: p[7] || 0 });
    } else if (p[0] === 'cyl') {
      // 円柱の既定軸は Y。X 向き = Z 回りに 90°、Z 向き = X 回りに 90°
      const rot = p[6] === 'x' ? { rz: 90 } : p[6] === 'z' ? { rx: 90 } : {};
      const rTop = p[7] !== undefined ? p[7] : p[4];
      add(new T.CylinderGeometry(rTop, p[4], p[5], 20), p[1], p[2], p[3], rot);
    } else if (p[0] === 'sph') {
      add(new T.SphereGeometry(p[4], 18, 12), p[1], p[2], p[3]);
    } else if (p[0] === 'tor') {
      // TorusGeometry は穴が Z 向き。既定 = 水平リング（穴 Y 向き）に倒す
      const rot = p[6] === 'z' ? {} : p[6] === 'x' ? { rz: 90 } : { rx: 90 };
      add(new T.TorusGeometry(p[4], p[5], 10, 24), p[1], p[2], p[3], rot);
    }
  }
  group.userData.shapeHeight = def.h;
  return group;
}
