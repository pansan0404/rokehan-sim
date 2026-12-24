// モデルの広がりを調べ、「上から見た図」を作る。
import * as THREE from "three";
import { SparkRenderer } from "@sparkjsdev/spark";

const PX = 900;

// 粒の位置を間引いて取り出す。座標はモデルの中の座標のままにする。
export function samplePoints(splats, maxCount = 200000) {
  const step = Math.max(1, Math.floor(splats.numSplats / maxCount));
  const out = [];
  splats.forEachSplat((i, c, _s, _q, op) => {
    if (i % step === 0 && op >= 0.3 && Number.isFinite(c.x + c.y + c.z)) out.push(c.x, c.y, c.z);
  });
  return new Float32Array(out);
}

// 粒の分布から部屋の範囲を決める。離れた場所に浮いた粒に引きずられないように、両端の数%を捨てる。
export function measureRange(points, splats) {
  splats.updateMatrixWorld(true);
  const n = points.length / 3;
  if (!n) return { xmin: -3, xmax: 3, zmin: -3, zmax: 3, ymin: 0, ymax: 2.4 };
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  const zs = new Float32Array(n);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.fromArray(points, i * 3).applyMatrix4(splats.matrixWorld);
    xs[i] = v.x;
    ys[i] = v.y;
    zs[i] = v.z;
  }
  const at = (a, p) => a[Math.floor((n - 1) * p)];
  xs.sort();
  ys.sort();
  zs.sort();
  return { xmin: at(xs, 0.05), xmax: at(xs, 0.95), zmin: at(zs, 0.05), zmax: at(zs, 0.95), ymin: at(ys, 0.02), ymax: at(ys, 0.98) };
}

// 起動の演出で波が進む距離を決める。カメラに映っている粒の大部分が、この距離の中に入る。
export function viewRadius(points, splats, camera) {
  camera.updateMatrixWorld();
  const eye = camera.position;
  const dir = camera.getWorldDirection(new THREE.Vector3());
  const v = new THREE.Vector3();
  const seen = [];
  const all = [];
  for (let i = 0; i < points.length; i += 3) {
    v.fromArray(points, i).applyMatrix4(splats.matrixWorld).sub(eye);
    const d = v.length();
    all.push(d);
    if (v.dot(dir) > 0.8 * d) seen.push(d);
  }
  const ds = Float32Array.from(seen.length > 100 ? seen : all).sort();
  return ds.length ? Math.max(0.01, ds[Math.floor((ds.length - 1) * 0.85)]) : 4;
}

// 最初のカメラの向きを決める。何も映らない方向を避けるため、左右30度の中に粒がいちばん多い方向を選ぶ。
export function busiestYaw(points, splats, x, z) {
  const BINS = 24;
  const count = new Array(BINS).fill(0);
  const v = new THREE.Vector3();
  for (let i = 0; i < points.length; i += 3) {
    v.fromArray(points, i).applyMatrix4(splats.matrixWorld);
    const a = Math.atan2(x - v.x, z - v.z);
    count[((Math.round((a / (2 * Math.PI)) * BINS) % BINS) + BINS) % BINS]++;
  }
  const sum = count.map((_, i) => [-2, -1, 0, 1, 2].reduce((n, d) => n + count[(i + d + BINS) % BINS], 0));
  return (sum.indexOf(Math.max(...sum)) * 2 * Math.PI) / BINS;
}

// 上から見た図に写す正方形の範囲
export function planBounds(r) {
  const cx = (r.xmin + r.xmax) / 2;
  const cz = (r.zmin + r.zmax) / 2;
  const half = (Math.max(r.xmax - r.xmin, r.zmax - r.zmin, 1e-3) / 2) * 1.25;
  return { xmin: cx - half, xmax: cx + half, zmin: cz - half, zmax: cz + half };
}

// 真上の高い位置から狭い画角で見下ろす。近いクリップ面を部屋の高さの半分に置いて、天井を切り取る。
// 画面の描画を止めないように、専用の SparkRenderer で別の画像に描く。
export async function renderTopView({ renderer, scene, bounds, ymax, withOnlySplats }) {
  const size = bounds.xmax - bounds.xmin;
  const H = Math.max(150, size * 22);
  const cut = Math.max(ymax, 0.02) * 0.5;
  const cam = new THREE.PerspectiveCamera((2 * Math.atan(size / 2 / H) * 180) / Math.PI, 1, H - cut, H + Math.max(0.6, size * 0.08));
  const cx = (bounds.xmin + bounds.xmax) / 2;
  const cz = (bounds.zmin + bounds.zmax) / 2;
  cam.position.set(cx, H, cz);
  cam.up.set(0, 0, -1);
  cam.lookAt(cx, 0, cz);
  cam.updateMatrixWorld();
  const spark = new SparkRenderer({ renderer, autoUpdate: false, target: { width: PX, height: PX } });
  try {
    await spark.update({ scene, camera: cam });
    withOnlySplats(() => spark.renderTarget({ scene, camera: cam }));
    const px = await spark.readTarget();
    const c = document.createElement("canvas");
    c.width = c.height = PX;
    const g = c.getContext("2d");
    const img = g.createImageData(PX, PX);
    // 読み出した画像は下の行から並ぶので、上下を入れ替える
    for (let y = 0; y < PX; y++) img.data.set(px.subarray((PX - 1 - y) * PX * 4, (PX - y) * PX * 4), y * PX * 4);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
    g.putImageData(img, 0, 0);
    return c;
  } finally {
    spark.target?.dispose();
    spark.dispose();
  }
}
