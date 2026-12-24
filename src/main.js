import * as THREE from "three";
import { SparkRenderer, SplatMesh } from "@sparkjsdev/spark";
import { buildPerson, PERSON_COLORS } from "./person.js";
import { createEffects, INTRO_SEC } from "./effects.js";
import { loadModel, saveModel } from "./library.js";
import { busiestYaw, measureRange, planBounds, renderTopView, samplePoints, viewRadius } from "./topview.js";

// ページに埋め込んだモデル。埋め込みがないときは null になる。
const DATA = window.SCENE_DATA ?? null;
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const deg = (r) => (r * 180) / Math.PI;
// 保存先はモデルごとに分ける。別のモデルで保存したカメラ位置を持ち込まないためである。
const PREFIX = "rokehan-sim:";
const SETTINGS_KEY = PREFIX + "settings";
// 同じブラウザで複数のページを使うことがあるので、「前回開いていたモデル」はページごとに覚える
const ACTIVE_KEY = PREFIX + "active:" + location.pathname;

function readJson(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || null;
  } catch {
    return null;
  }
}
function writeJson(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 容量超過などで保存できないときは、保存をあきらめて続ける
  }
}
// 保存データを読む。以前の版は「<名前>-sim:<モデルの識別子>」のキーに保存していたので、あれば引き継ぐ。
function readSaved(id) {
  const now = readJson(PREFIX + id);
  if (now) return now;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key.startsWith(PREFIX) || !key.endsWith("-sim:" + id)) continue;
      const old = readJson(key);
      if (old?.cam && old.sensor && old.aspect) {
        writeJson(PREFIX + id, old);
        return old;
      }
    }
  } catch {
    // localStorage が使えないときは、保存データがないものとして扱う
  }
  return {};
}
const settings = { intro: true, ...readJson(SETTINGS_KEY) };
// ?intro=0 を付けて開くと、保存した設定を変えずに起動の演出を止められる
const introBlocked = new URLSearchParams(location.search).get("intro") === "0";

const FOCAL_MIN = 14;
const FOCAL_MAX = 200;
const PRESETS = [14, 24, 35, 50, 85, 135, 200];
const SENSORS = [
  { id: "ff", name: "フルサイズ", w: 36, h: 24 },
  { id: "apsc", name: "APS-C", w: 23.5, h: 15.6 },
  { id: "mft", name: "マイクロフォーサーズ", w: 17.3, h: 13 },
];
const ASPECTS = [
  { id: "16:9", v: 16 / 9 },
  { id: "2.39:1", v: 2.39 },
  { id: "3:2", v: 3 / 2 },
  { id: "4:3", v: 4 / 3 },
  { id: "1:1", v: 1 },
  { id: "9:16", v: 9 / 16 },
];

// もやを減らす設定の既定値。HAZE_NEEDLE_OFF は、細長さのフィルタを使わないことを表す。
// 0.05 は、よく撮れている方向に穴が空かない範囲で、もやが薄くなる値である。
const HAZE_NEEDLE_OFF = 11;
const HAZE_DEFAULT = { minOpacity: 0.05, needle: HAZE_NEEDLE_OFF };
const freshXform = () => ({ q: [0, 0, 0, 1], s: 1, t: [0, 0, 0] });

const state = {
  focal: 35,
  sensor: "ff",
  aspect: "16:9",
  cam: { x: 0, y: 1.4, z: 0, yaw: 0, pitch: 0, roll: 0 },
  persons: [],
  shots: [],
  haze: { ...HAZE_DEFAULT },
  xform: freshXform(), // モデルの回転・縮尺・移動
  selected: null,
  mode: null, // "place-sit" | "place-stand" | "measure" | "floor"
  measure: [],
  floor: [],
};
let nextId = 1;

// いま開いているモデル。{ id, name, imported, meta, splats, points, range }
let model = null;
let homeCam = { ...state.cam };

// もやの設定は、カメラなどと別に保存する。同じ部屋を学習し直した別の版は、カメラの保存を共有するが、
// 粒の濃さが違うので、ちょうどよいしきい値も違うためである。
const hazeKey = () => PREFIX + "haze:" + model.id + (model.meta.version ? ":" + model.meta.version : "");

function persist() {
  if (!model) return;
  const { focal, sensor, aspect, cam, shots, haze, xform } = state;
  const persons = state.persons.map(({ group, ghost, ...p }) => p);
  writeJson(PREFIX + model.id, { focal, sensor, aspect, cam, persons, shots, ...(model.imported ? { xform } : {}) });
  writeJson(hazeKey(), haze);
}

// ---------- three.js ----------
const canvas = $("view");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x0b0c0e);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 200);
camera.rotation.order = "YXZ";
scene.add(new THREE.HemisphereLight(0xffffff, 0x9a8a78, 2.4));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(1.5, 4, 2);
scene.add(sun);

const spark = new SparkRenderer({ renderer });
scene.add(spark);

const effects = createEffects();
function decodeEmbedded(chunks) {
  const parts = chunks.map((c) => Uint8Array.from(atob(c), (ch) => ch.charCodeAt(0)));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function setHaze(minOpacity, maxNeedle = 1e6) {
  effects.haze.minOpacity.value = minOpacity;
  effects.haze.maxNeedle.value = maxNeedle;
  model?.splats.updateVersion();
}
function applyHaze() {
  const h = state.haze;
  $("haze-op").value = h.minOpacity;
  $("haze-op-out").textContent = h.minOpacity.toFixed(2);
  $("haze-needle").value = HAZE_NEEDLE_OFF - h.needle;
  $("haze-needle-out").textContent = h.needle >= HAZE_NEEDLE_OFF ? "消さない" : `${h.needle}倍より細長い粒を消す`;
  setHaze(h.minOpacity, h.needle >= HAZE_NEEDLE_OFF ? 1e6 : h.needle);
}

// 人物や計測の線など、モデル以外のもの。上から見た図を作るときにまとめて隠す。
const helpers = new THREE.Group();
scene.add(helpers);

// 基準テーブルの枠。モデルの付帯情報に四隅の座標があるときだけ使う。
const tableFrame = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x00e5ff, depthTest: false, transparent: true }));
tableFrame.renderOrder = 1000;
tableFrame.visible = false;
helpers.add(tableFrame);

// 計測の線
const measureLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
  new THREE.LineBasicMaterial({ color: 0xf2b441, depthTest: false, transparent: true }),
);
measureLine.renderOrder = 1001;
measureLine.visible = false;
helpers.add(measureLine);
const dotGeo = new THREE.SphereGeometry(0.012, 12, 8);
const dotMat = new THREE.MeshBasicMaterial({ color: 0xf2b441, depthTest: false, transparent: true });
const measureDots = [new THREE.Mesh(dotGeo, dotMat), new THREE.Mesh(dotGeo, dotMat)];
for (const d of measureDots) {
  d.visible = false;
  d.renderOrder = 1002;
  helpers.add(d);
}
// 床合わせでクリックした3点の印
const floorMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, depthTest: false, transparent: true });
const floorDots = [0, 1, 2].map(() => {
  const d = new THREE.Mesh(dotGeo, floorMat);
  d.visible = false;
  d.renderOrder = 1002;
  helpers.add(d);
  return d;
});

// 人物を家具より手前に透かして重ねるための別シーン。
// 3DGS のモデルは空中に薄いもやが残り、置いた人物がかすむ。重ね描きで人物の位置を見失わないようにする。
const overlay = new THREE.Scene();
overlay.add(new THREE.HemisphereLight(0xffffff, 0x9a8a78, 2.4));
const sun2 = sun.clone();
overlay.add(sun2);
const depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });
let ghostOn = true;
function renderAll() {
  helpers.visible = !intro.playing; // 演出の間は、人物や線を隠す
  renderer.render(scene, camera);
  if (intro.playing || !ghostOn || !state.persons.length) return;
  renderer.autoClear = false;
  renderer.clearDepth();
  overlay.overrideMaterial = depthOnly;
  renderer.render(overlay, camera);
  overlay.overrideMaterial = null;
  renderer.render(overlay, camera);
  renderer.autoClear = true;
}

// ---------- レンズ ----------
const sensorOf = () => SENSORS.find((s) => s.id === state.sensor);
const aspectOf = () => ASPECTS.find((a) => a.id === state.aspect).v;
function lens() {
  const s = sensorOf();
  const a = aspectOf();
  const effW = a >= s.w / s.h ? s.w : s.h * a;
  const effH = a >= s.w / s.h ? s.w / a : s.h;
  const vfov = 2 * Math.atan(effH / (2 * state.focal));
  const hfov = 2 * Math.atan(effW / (2 * state.focal));
  const crop = Math.hypot(36, 24) / Math.hypot(s.w, s.h);
  return { effW, effH, vfov, hfov, eq: state.focal * crop };
}
const focalToT = (f) => (1000 * Math.log(f / FOCAL_MIN)) / Math.log(FOCAL_MAX / FOCAL_MIN);
const tToFocal = (t) => Math.round(FOCAL_MIN * Math.pow(FOCAL_MAX / FOCAL_MIN, t / 1000));

function layout() {
  const stage = $("stage");
  const availW = stage.clientWidth - 32;
  const availH = stage.clientHeight - 32;
  const a = aspectOf();
  let w = availW;
  let h = w / a;
  if (h > availH) {
    h = availH;
    w = h * a;
  }
  w = Math.max(50, Math.floor(w));
  h = Math.max(50, Math.floor(h));
  $("frame").style.width = w + "px";
  $("frame").style.height = h + "px";
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  applyLens();
}
function applyLens() {
  const L = lens();
  camera.fov = deg(L.vfov);
  camera.updateProjectionMatrix();
  $("focal-out").textContent = state.focal;
  $("focal").value = focalToT(state.focal);
  const s = sensorOf();
  $("fov-info").innerHTML =
    `<dt>水平の画角</dt><dd>${deg(L.hfov).toFixed(1)}°</dd>` +
    `<dt>垂直の画角</dt><dd>${deg(L.vfov).toFixed(1)}°</dd>` +
    `<dt>使うセンサー範囲</dt><dd>${L.effW.toFixed(1)} × ${L.effH.toFixed(1)} mm</dd>` +
    (s.id === "ff" ? "" : `<dt>フルサイズ換算</dt><dd>${L.eq.toFixed(0)} mm 相当</dd>`);
  for (const b of $("presets").children) b.classList.toggle("on", Number(b.dataset.f) === state.focal);
}

// ---------- カメラ ----------
let camMaxY = 2.6;
let roomSize = 6; // モデルの横幅の目安（m）。大きいモデルで、移動の速さとクリックの届く距離を広げるために使う
function applyCam() {
  const c = state.cam;
  c.pitch = clamp(c.pitch, -1.5, 1.5);
  c.y = clamp(c.y, 0.05, camMaxY);
  camera.position.set(c.x, c.y, c.z);
  c.roll = clamp(c.roll || 0, -Math.PI / 4, Math.PI / 4);
  // roll は「右に傾ける」を正とする。three.js の z 回転は反時計回りが正なので符号を反転する
  camera.rotation.set(c.pitch, c.yaw, -c.roll);
  if (document.activeElement !== $("cam-roll")) $("cam-roll").value = deg(c.roll).toFixed(1);
  $("cam-roll-range").value = deg(c.roll);
  if (document.activeElement !== $("cam-h")) $("cam-h").value = c.y.toFixed(2);
  $("cam-h-range").value = c.y;
}
function lookAt(x, y, z) {
  const c = state.cam;
  const dx = x - c.x;
  const dy = y - c.y;
  const dz = z - c.z;
  c.yaw = Math.atan2(-dx, -dz);
  c.pitch = Math.atan2(dy, Math.hypot(dx, dz));
}

// ---------- 人物 ----------
function rebuild(p) {
  for (const g of [p.group, p.ghost]) {
    if (!g) continue;
    g.parent?.remove(g);
    g.traverse((o) => o.geometry?.dispose());
  }
  p.group = buildPerson(p, state.selected === p.id);
  p.ghost = buildPerson(p, false, 0.6);
  for (const g of [p.group, p.ghost]) {
    g.position.set(p.x, 0, p.z);
    g.rotation.y = (p.yaw * Math.PI) / 180;
    g.userData.personId = p.id;
  }
  helpers.add(p.group);
  overlay.add(p.ghost);
}
function movePerson(p, x, z) {
  p.x = x;
  p.z = z;
  p.group.position.set(x, 0, z);
  p.ghost.position.set(x, 0, z);
}
function removePerson(p) {
  helpers.remove(p.group);
  overlay.remove(p.ghost);
}
const personById = (id) => state.persons.find((p) => p.id === id);
const selected = () => personById(state.selected);
const eyeHeight = (p) => (p.pose === "sit" ? p.seat / 100 + 0.05 * (p.height / 100) + 0.41 * (p.height / 100) : p.base / 100 + 0.93 * (p.height / 100));

function addPerson(pose, x, z, seatCm, baseCm) {
  const p = {
    id: nextId++,
    pose,
    height: 165,
    seat: seatCm ?? 42,
    base: baseCm ?? 0,
    yaw: 0,
    x,
    z,
    color: PERSON_COLORS[state.persons.length % PERSON_COLORS.length],
  };
  // 置いた直後はカメラの方を向かせる
  p.yaw = Math.round(deg(Math.atan2(state.cam.x - x, state.cam.z - z)) + 360) % 360;
  state.persons.push(p);
  select(p.id);
  persist();
}
function select(id) {
  state.selected = id;
  for (const p of state.persons) rebuild(p);
  renderPersonPanel();
}
function renderPersonPanel() {
  const p = selected();
  $("person-edit").hidden = !p;
  const tabs = $("person-tabs");
  tabs.innerHTML = "";
  state.persons.forEach((q, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `人物${i + 1}`;
    b.style.borderLeft = `6px solid #${q.color.toString(16).padStart(6, "0")}`;
    b.classList.toggle("on", q.id === state.selected);
    b.onclick = () => select(q.id);
    tabs.appendChild(b);
  });
  if (!p) return;
  $("p-pose").value = p.pose;
  $("p-height").value = p.height;
  $("p-height-out").textContent = p.height;
  $("p-seat").value = p.seat;
  $("p-seat-out").textContent = p.seat;
  $("p-base").value = p.base;
  $("p-base-out").textContent = p.base;
  $("p-yaw").value = p.yaw;
  $("p-yaw-out").textContent = p.yaw;
  $("p-seat-row").hidden = $("p-seat").hidden = p.pose !== "sit";
}
function bindPerson(id, key, after) {
  $(id).addEventListener("input", (e) => {
    const p = selected();
    if (!p) return;
    p[key] = e.target.type === "range" ? Number(e.target.value) : e.target.value;
    rebuild(p);
    renderPersonPanel();
    after?.(p);
    persist();
  });
}

// ---------- レイキャスト ----------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function setRay(ev) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
}
function hitPerson() {
  const hits = raycaster.intersectObjects(
    state.persons.map((p) => p.group),
    true,
  );
  if (!hits.length) return null;
  let o = hits[0].object;
  while (o && o.userData.personId == null) o = o.parent;
  return o ? { person: personById(o.userData.personId), point: hits[0].point } : null;
}
// クリックした方向で、3Dモデルの表面までの距離を求める。
// 視線の上で各ガウシアンの不透明度を手前から積み上げ、合計が半分を超えた位置を表面とする。
// 手前に浮いた薄いもやを拾わないための方法で、描画と同じ考え方である。
const _q = new THREE.Quaternion();
const _d = new THREE.Vector3();
const _v = new THREE.Vector3();
// 視線をモデルの中の座標に直してから計算し、距離はメートルに戻す。
function hitScene() {
  if (!model) return null;
  const mesh = model.splats;
  mesh.updateMatrixWorld(true);
  const S = mesh.scale.x; // モデルの中の長さ1が、何メートルにあたるか
  const o = raycaster.ray.origin.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
  const d = raycaster.ray.direction.clone().applyQuaternion(mesh.quaternion.clone().invert()).normalize();
  const tMin = 0.1 / S;
  const sMin = 1e-4 / S;
  const ts = [];
  const as = [];
  mesh.forEachSplat((i, c, sc, q, op) => {
    if (op < 0.05 || !effects.keeps(op, sc.x * S, sc.y * S, sc.z * S)) return;
    const vx = c.x - o.x;
    const vy = c.y - o.y;
    const vz = c.z - o.z;
    const t = vx * d.x + vy * d.y + vz * d.z;
    if (t < tMin) return;
    const r = 3 * Math.max(sc.x, sc.y, sc.z);
    if (vx * vx + vy * vy + vz * vz - t * t > r * r) return;
    _q.copy(q).invert();
    _d.copy(d).applyQuaternion(_q);
    _v.set(vx, vy, vz).applyQuaternion(_q);
    const sx = Math.max(sc.x, sMin);
    const sy = Math.max(sc.y, sMin);
    const sz = Math.max(sc.z, sMin);
    const dx = _d.x / sx;
    const dy = _d.y / sy;
    const dz = _d.z / sz;
    const wx = _v.x / sx;
    const wy = _v.y / sy;
    const wz = _v.z / sz;
    const tt = (dx * wx + dy * wy + dz * wz) / (dx * dx + dy * dy + dz * dz);
    if (tt < tMin) return;
    const ex = wx - tt * dx;
    const ey = wy - tt * dy;
    const ez = wz - tt * dz;
    const a = Math.min(0.99, op * Math.exp(-0.5 * (ex * ex + ey * ey + ez * ez)));
    if (a < 0.02) return;
    ts.push(tt);
    as.push(a);
  });
  const order = ts.map((_, i) => i).sort((a, b) => ts[a] - ts[b]);
  let T = 1;
  let acc = 0;
  for (const i of order) {
    acc += T * as[i];
    T *= 1 - as[i];
    if (acc >= 0.5) return raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction, ts[i] * S);
  }
  return null;
}
function hitPlane(y) {
  const pl = new THREE.Plane(new THREE.Vector3(0, 1, 0), -y);
  const out = new THREE.Vector3();
  return raycaster.ray.intersectPlane(pl, out) ? out : null;
}

// ---------- 入力 ----------
const keys = new Set();
let drag = null;
function setMode(m) {
  state.mode = state.mode === m || !model ? null : m;
  state.floor = [];
  updateFloorDots();
  canvas.classList.toggle("placing", !!state.mode && state.mode.startsWith("place"));
  canvas.classList.toggle("measuring", state.mode === "measure" || state.mode === "floor");
  $("align-floor").classList.toggle("on", state.mode === "floor");
  $("add-sit").classList.toggle("on", state.mode === "place-sit");
  $("add-stand").classList.toggle("on", state.mode === "place-stand");
  $("measure").classList.toggle("on", state.mode === "measure");
}
canvas.addEventListener("pointerdown", (ev) => {
  canvas.setPointerCapture(ev.pointerId);
  setRay(ev);
  drag = { x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, moved: false, kind: "look" };
  if (!state.mode) {
    const h = hitPerson();
    if (h) {
      if (state.selected !== h.person.id) select(h.person.id);
      drag.kind = "person";
      drag.person = h.person;
      drag.planeY = h.point.y;
      drag.off = { x: h.person.x - h.point.x, z: h.person.z - h.point.z };
    }
  }
  canvas.classList.add("dragging");
});
canvas.addEventListener("pointermove", (ev) => {
  if (!drag) return;
  const dx = ev.clientX - drag.x;
  const dy = ev.clientY - drag.y;
  drag.x = ev.clientX;
  drag.y = ev.clientY;
  if (Math.hypot(ev.clientX - drag.x0, ev.clientY - drag.y0) > 4) drag.moved = true;
  if (!drag.moved) return;
  if (drag.kind === "person") {
    setRay(ev);
    const pt = hitPlane(drag.planeY);
    if (pt && pt.distanceTo(camera.position) < Math.max(30, roomSize * 3)) {
      movePerson(drag.person, pt.x + drag.off.x, pt.z + drag.off.z);
    }
  } else {
    // 画面上の動きと景色の動きが一致するように、画角に比例させる
    const k = lens().vfov / canvas.clientHeight;
    state.cam.yaw += dx * k;
    state.cam.pitch += dy * k;
  }
});
canvas.addEventListener("pointerup", (ev) => {
  canvas.classList.remove("dragging");
  const d = drag;
  drag = null;
  if (!d) return;
  if (d.moved) {
    persist();
    return;
  }
  setRay(ev);
  if (state.mode === "place-sit" || state.mode === "place-stand") {
    const sit = state.mode === "place-sit";
    const pt = hitScene();
    let x;
    let z;
    let seat;
    let base;
    if (pt && pt.y > -0.2 && pt.y < 1.2) {
      x = pt.x;
      z = pt.z;
      if (sit) seat = pt.y > 0.15 ? Math.round(clamp(pt.y, 0, 0.9) * 100) : 42;
      else base = pt.y > 0.04 && pt.y < 0.6 ? Math.round(pt.y * 100) : 0;
    } else {
      const f = hitPlane(sit ? 0.42 : 0);
      if (!f || f.distanceTo(camera.position) > Math.max(20, roomSize * 2)) return toast("床か座面が映っている場所をクリックしてください");
      x = f.x;
      z = f.z;
    }
    addPerson(sit ? "sit" : "stand", x, z, seat, base);
    setMode(null);
  } else if (state.mode === "measure") {
    const pt = hitScene();
    if (!pt) return toast("その場所は測れませんでした");
    if (state.measure.length >= 2) state.measure = [];
    state.measure.push(pt);
    updateMeasure();
    if (state.measure.length === 2) setMode(null);
  } else if (state.mode === "floor") {
    const pt = hitScene();
    if (!pt) return toast("その場所の面は見つかりませんでした。床が映っている場所をクリックしてください");
    state.floor.push(pt);
    updateFloorDots();
    if (state.floor.length === 3) alignFloor();
  }
});
canvas.addEventListener(
  "wheel",
  (ev) => {
    ev.preventDefault();
    move(0, -ev.deltaY * 0.0025);
    persist();
  },
  { passive: false },
);
function updateFloorDots() {
  floorDots.forEach((d, i) => {
    d.visible = !!state.floor[i];
    if (state.floor[i]) d.position.copy(state.floor[i]);
  });
  $("floor-help").textContent =
    state.mode === "floor"
      ? `床の上の離れた3か所をクリックしてください。いま ${state.floor.length} / 3 か所です。`
      : "床を3点クリックすると、その面が高さ0mの水平な床になる。カメラのある側が上になる。";
}
function move(right, fwd, up = 0) {
  const c = state.cam;
  const s = Math.sin(c.yaw);
  const co = Math.cos(c.yaw);
  c.x += -s * fwd + co * right;
  c.z += -co * fwd - s * right;
  c.y += up;
}
window.addEventListener("keydown", (ev) => {
  if (/INPUT|SELECT|TEXTAREA/.test(ev.target.tagName) && ev.target.type !== "range") return;
  if (ev.key === "Escape") setMode(null);
  keys.add(ev.code);
});
window.addEventListener("keyup", (ev) => keys.delete(ev.code));
window.addEventListener("blur", () => keys.clear());

function updateMeasure() {
  const m = state.measure;
  measureDots.forEach((d, i) => {
    d.visible = !!m[i];
    if (m[i]) d.position.copy(m[i]);
  });
  measureLine.visible = m.length === 2;
  if (m.length === 2) measureLine.geometry.setFromPoints(m);
  if (m.length < 2) $("measure-label").hidden = true;
  $("scale-row").hidden = !(model?.imported && m.length === 2);
}

// ---------- UI ----------
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), Math.max(2600, msg.length * 110));
}
for (const f of PRESETS) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = f;
  b.dataset.f = f;
  b.onclick = () => {
    state.focal = f;
    applyLens();
    persist();
  };
  $("presets").appendChild(b);
}
for (const s of SENSORS) $("sensor").add(new Option(`${s.name} ${s.w}×${s.h}mm`, s.id));
for (const a of ASPECTS) $("aspect").add(new Option(a.id === "9:16" ? "9:16 縦" : a.id, a.id));
$("sensor").value = state.sensor;
$("aspect").value = state.aspect;
$("focal").addEventListener("input", (e) => {
  state.focal = tToFocal(Number(e.target.value));
  applyLens();
  persist();
});
$("sensor").addEventListener("change", (e) => {
  state.sensor = e.target.value;
  applyLens();
  persist();
});
$("aspect").addEventListener("change", (e) => {
  state.aspect = e.target.value;
  layout();
  persist();
});
$("thirds").addEventListener("change", (e) => ($("guides").style.display = e.target.checked ? "block" : "none"));
$("show-horizon").addEventListener("change", (e) => (horizonOn = e.target.checked));
$("cam-h").addEventListener("change", (e) => {
  state.cam.y = Number(e.target.value) || state.cam.y;
  persist();
});
$("cam-roll").addEventListener("change", (e) => {
  const v = Number(e.target.value);
  if (Number.isFinite(v)) state.cam.roll = (v * Math.PI) / 180;
  persist();
});
$("cam-roll-range").addEventListener("input", (e) => {
  state.cam.roll = (Number(e.target.value) * Math.PI) / 180;
  persist();
});
$("cam-h-range").addEventListener("input", (e) => {
  state.cam.y = Number(e.target.value);
  persist();
});
$("level").onclick = () => {
  state.cam.pitch = 0;
  state.cam.roll = 0;
  persist();
};
$("reset-cam").onclick = () => {
  state.cam = { ...homeCam };
  persist();
};
$("add-sit").onclick = () => setMode("place-sit");
$("add-stand").onclick = () => setMode("place-stand");
$("measure").onclick = () => setMode("measure");
$("measure-clear").onclick = () => {
  state.measure = [];
  updateMeasure();
};
$("mini-toggle").onclick = () => {
  const w = $("mini-wrap");
  w.classList.toggle("closed");
  $("mini-toggle").textContent = w.classList.contains("closed") ? "上から見た図を開く" : "閉じる";
};
$("ghost").addEventListener("change", (e) => (ghostOn = e.target.checked));
$("show-table").addEventListener("change", (e) => (tableFrame.visible = e.target.checked));
bindPerson("p-pose", "pose");
bindPerson("p-height", "height");
bindPerson("p-seat", "seat");
bindPerson("p-base", "base");
bindPerson("p-yaw", "yaw");
$("p-face").onclick = () => {
  const p = selected();
  if (!p) return;
  p.yaw = Math.round(deg(Math.atan2(state.cam.x - p.x, state.cam.z - p.z)) + 360) % 360;
  rebuild(p);
  renderPersonPanel();
  persist();
};
$("p-look").onclick = () => {
  const p = selected();
  if (!p) return;
  lookAt(p.x, eyeHeight(p) - 0.12, p.z);
  persist();
};
$("p-del").onclick = () => {
  const p = selected();
  if (!p) return;
  removePerson(p);
  state.persons = state.persons.filter((q) => q !== p);
  select(state.persons.at(-1)?.id ?? null);
  persist();
};

// ---------- ショット ----------
function thumb() {
  renderAll();
  const c = document.createElement("canvas");
  c.width = 192;
  c.height = Math.round(192 / camera.aspect);
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.7);
}
function renderShots() {
  const ol = $("shots");
  ol.innerHTML = "";
  state.shots.forEach((s, i) => {
    const li = document.createElement("li");
    const img = new Image();
    img.src = s.thumb;
    img.alt = "";
    const mid = document.createElement("div");
    const name = document.createElement("input");
    name.value = s.name;
    name.setAttribute("aria-label", "ショット名");
    name.onclick = (e) => e.stopPropagation();
    name.onchange = () => {
      s.name = name.value;
      persist();
    };
    const sub = document.createElement("div");
    sub.className = "s";
    sub.textContent = `${s.focal}mm・${s.aspect}・高さ${s.cam.y.toFixed(2)}m`;
    mid.append(name, sub);
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "×";
    del.setAttribute("aria-label", "このショットを削除");
    del.onclick = (e) => {
      e.stopPropagation();
      state.shots.splice(i, 1);
      renderShots();
      persist();
    };
    li.append(img, mid, del);
    li.onclick = () => {
      state.focal = s.focal;
      state.sensor = s.sensor;
      state.aspect = s.aspect;
      state.cam = { ...s.cam };
      $("sensor").value = s.sensor;
      $("aspect").value = s.aspect;
      layout();
      persist();
    };
    ol.appendChild(li);
  });
}
$("shot-save").onclick = () => {
  state.shots.push({
    name: `ショット${state.shots.length + 1}`,
    focal: state.focal,
    sensor: state.sensor,
    aspect: state.aspect,
    cam: { ...state.cam },
    thumb: thumb(),
  });
  renderShots();
  persist();
};
function download(name, href) {
  const a = document.createElement("a");
  a.download = name;
  a.href = href;
  a.click();
}
function caption() {
  const L = lens();
  const s = sensorOf();
  return `${state.focal}mm　${s.name}　${state.aspect}　水平の画角 ${deg(L.hfov).toFixed(1)}°　カメラの高さ ${state.cam.y.toFixed(2)}m　カメラの傾き ${tiltText()}`;
}

// ---------- 水準器 ----------
// Sony のカメラの水準器に寄せた表示。中央の線が左右の傾き、両端の短い線が前後の傾きを示す。
// 傾きが LEVEL_TOL 度より小さい軸は緑になる。
let horizonOn = true;
const LEVEL_TOL = 0.5;
const PITCH_FULL = 20; // 前後の目盛りの端にあたる傾き（度）
function rollText() {
  const d = deg(state.cam.roll || 0);
  if (Math.abs(d) < 0.05) return "0.0°";
  return `${d > 0 ? "右" : "左"}に ${Math.abs(d).toFixed(1)}°`;
}
function pitchText() {
  const d = deg(state.cam.pitch);
  if (Math.abs(d) < 0.05) return "0.0°";
  return `${d > 0 ? "上向き" : "下向き"} ${Math.abs(d).toFixed(1)}°`;
}
const tiltText = () => `左右 ${rollText()}　前後 ${pitchText()}`;
function drawHorizon() {
  const ui = $("level-ui");
  ui.style.display = horizonOn ? "block" : "none";
  if (!horizonOn) return;
  const r = deg(state.cam.roll || 0);
  const p = deg(state.cam.pitch);
  const rollOk = Math.abs(r) < LEVEL_TOL;
  const pitchOk = Math.abs(p) < LEVEL_TOL;
  // 中央の線は実際の水平と平行になる。カメラを右に傾けると、画面の中では線の右端が上がる
  $("g-roll").style.transform = `rotate(${-r}deg)`;
  $("g-roll").classList.toggle("ok", rollOk);
  // 下を向くと水平は画面の上へ動くので、両端の線も上へ動く
  $("g-pitch").style.transform = `translateY(${clamp(p / PITCH_FULL, -1, 1) * 44}px)`;
  $("g-pitch").classList.toggle("ok", pitchOk);
  const num = $("gauge-num");
  num.textContent = tiltText();
  num.classList.toggle("ok", rollOk && pitchOk);
  num.style.marginTop = $("gauge").getBoundingClientRect().height / 2 + 6 + "px";
}
$("shot-png").onclick = () => {
  renderAll();
  const bar = Math.round(canvas.height * 0.06) + 24;
  const c = document.createElement("canvas");
  c.width = canvas.width;
  c.height = canvas.height + bar;
  const g = c.getContext("2d");
  g.fillStyle = "#111";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(canvas, 0, 0);
  g.fillStyle = "#eee";
  // 帯の文字が画像の幅に収まるように、長いときは文字を小さくする
  const setFont = (px) => (g.font = `${px}px "Hiragino Sans", sans-serif`);
  let px = Math.round(bar * 0.42);
  setFont(px);
  px = Math.max(8, Math.floor(px * Math.min(1, (c.width - 32) / g.measureText(caption()).width)));
  setFont(px);
  g.textBaseline = "middle";
  g.fillText(caption(), 16, canvas.height + bar / 2);
  const d = new Date();
  const ts = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;
  download(`${ts}_${state.focal}mm.png`, c.toDataURL("image/png"));
};
$("shot-export").onclick = () => {
  const body = JSON.stringify({ shots: state.shots, persons: state.persons.map(({ group, ghost, ...p }) => p) }, null, 1);
  download("shots.json", URL.createObjectURL(new Blob([body], { type: "application/json" })));
};
$("shot-import").onclick = () => $("shot-file").click();
$("shot-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    state.shots = j.shots ?? [];
    for (const p of state.persons) removePerson(p);
    state.persons = j.persons ?? [];
    nextId = 1 + Math.max(0, ...state.persons.map((p) => p.id));
    select(state.persons[0]?.id ?? null);
    renderShots();
    persist();
    toast("読み込みました");
  } catch {
    toast("読み込めないファイルでした");
  }
  e.target.value = "";
});

// ---------- 上から見た図 ----------
const mini = $("mini");
const mg = mini.getContext("2d");
let plan = null; // 上から見た図の画像。Image または canvas
let B = { xmin: -3, xmax: 3, zmin: -3, zmax: 3 };
function miniXf() {
  const W = mini.width;
  const sx = W / (B.xmax - B.xmin);
  const sz = W / (B.zmax - B.zmin);
  const s = Math.min(sx, sz);
  const ox = (W - s * (B.xmax - B.xmin)) / 2;
  const oz = (W - s * (B.zmax - B.zmin)) / 2;
  return { s, ox, oz, to: (x, z) => [ox + (x - B.xmin) * s, oz + (z - B.zmin) * s] };
}
function drawMini() {
  const W = mini.width;
  const t = miniXf();
  mg.fillStyle = "#101214";
  mg.fillRect(0, 0, W, W);
  if (plan && (plan.naturalWidth ?? plan.width)) mg.drawImage(plan, t.ox, t.oz, t.s * (B.xmax - B.xmin), t.s * (B.zmax - B.zmin));
  if (!model) return;
  // 目盛り。範囲が広いモデルでは、目盛りの長さを 10m や 100m に替える
  const bar = 10 ** Math.max(0, Math.ceil(Math.log10(30 / t.s)));
  mg.fillStyle = "#fff";
  mg.fillRect(14, W - 18, t.s * bar, 3);
  mg.font = "20px sans-serif";
  mg.fillText(`${bar}m`, 14, W - 24);
  // 人物
  for (const p of state.persons) {
    const [u, v] = t.to(p.x, p.z);
    const a = (p.yaw * Math.PI) / 180;
    mg.fillStyle = "#" + p.color.toString(16).padStart(6, "0");
    mg.strokeStyle = p.id === state.selected ? "#fff" : "#000";
    mg.lineWidth = 3;
    mg.beginPath();
    mg.arc(u, v, Math.max(4, 0.22 * t.s), 0, Math.PI * 2);
    mg.fill();
    mg.stroke();
    mg.beginPath();
    mg.moveTo(u, v);
    mg.lineTo(u + Math.sin(a) * 0.4 * t.s, v + Math.cos(a) * 0.4 * t.s);
    mg.stroke();
  }
  // カメラと画角
  const c = state.cam;
  const [u, v] = t.to(c.x, c.z);
  const h = lens().hfov / 2;
  const R = Math.max(3.0 * t.s, W * 0.2);
  const dir = (a) => [u - Math.sin(a) * R, v - Math.cos(a) * R];
  mg.fillStyle = "rgba(242,180,65,.28)";
  mg.strokeStyle = "#f2b441";
  mg.lineWidth = 2;
  mg.beginPath();
  mg.moveTo(u, v);
  mg.lineTo(...dir(c.yaw + h));
  mg.lineTo(...dir(c.yaw - h));
  mg.closePath();
  mg.fill();
  mg.stroke();
  mg.fillStyle = "#f2b441";
  mg.beginPath();
  mg.arc(u, v, 8, 0, Math.PI * 2);
  mg.fill();
}
mini.addEventListener("click", (ev) => {
  const r = mini.getBoundingClientRect();
  const t = miniXf();
  const k = mini.width / r.width;
  state.cam.x = B.xmin + ((ev.clientX - r.left) * k - t.ox) / t.s;
  state.cam.z = B.zmin + ((ev.clientY - r.top) * k - t.oz) / t.s;
  persist();
});

// ---------- ループ ----------
const tmp = new THREE.Vector3();
let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const sp = (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 3 : 1) * 1.2 * Math.max(1, roomSize / 12) * dt;
  let moved = false;
  const k = (code, fn) => {
    if (keys.has(code)) {
      fn();
      moved = true;
    }
  };
  k("KeyW", () => move(0, sp));
  k("KeyS", () => move(0, -sp));
  k("KeyA", () => move(-sp, 0));
  k("KeyD", () => move(sp, 0));
  k("KeyE", () => move(0, 0, sp * 0.6));
  k("KeyQ", () => move(0, 0, -sp * 0.6));
  const L0 = lens();
  const rs = L0.vfov * dt * 0.9;
  k("KeyZ", () => (state.cam.roll = (state.cam.roll || 0) - 0.35 * dt));
  k("KeyC", () => (state.cam.roll = (state.cam.roll || 0) + 0.35 * dt));
  k("ArrowLeft", () => (state.cam.yaw += rs));
  k("ArrowRight", () => (state.cam.yaw -= rs));
  k("ArrowUp", () => (state.cam.pitch += rs));
  k("ArrowDown", () => (state.cam.pitch -= rs));
  if (moved) persist();
  applyCam();
  stepIntro(now);
  // 計測の点は、遠くても見えるように、離れるほど大きく描く
  for (const d of [...measureDots, ...floorDots]) d.scale.setScalar(Math.max(1, d.position.distanceTo(camera.position) * Math.tan(L0.vfov / 2)));
  renderAll();

  const L = lens();
  let hud = `${state.focal}mm  ${sensorOf().name}  ${state.aspect}\n水平の画角 ${deg(L.hfov).toFixed(1)}°  カメラの高さ ${state.cam.y.toFixed(2)}m\nカメラの傾き ${tiltText()}`;
  const p = selected();
  if (p) hud += `\n選択中の人物まで ${Math.hypot(p.x - state.cam.x, eyeHeight(p) - state.cam.y, p.z - state.cam.z).toFixed(2)}m`;
  $("hud").textContent = hud;
  drawHorizon();

  if (state.measure.length === 2) {
    const [a, b] = state.measure;
    tmp.copy(a).add(b).multiplyScalar(0.5).project(camera);
    const lab = $("measure-label");
    lab.hidden = tmp.z > 1;
    lab.style.left = ((tmp.x + 1) / 2) * canvas.clientWidth + "px";
    lab.style.top = ((1 - tmp.y) / 2) * canvas.clientHeight + "px";
    lab.textContent = `${(a.distanceTo(b) * 100).toFixed(1)} cm`;
  }
  drawMini();
});

// ---------- 起動の演出 ----------
// 演出はモデルの粒の描き方だけを変える。カメラの状態は書き換えない。
const intro = { playing: false, t0: null, frames: 0, hold: null };
function startIntro() {
  if (!model) return;
  const u = effects.intro;
  u.cx.value = state.cam.x;
  u.cy.value = state.cam.y;
  u.cz.value = state.cam.z;
  applyCam();
  u.radius.value = viewRadius(model.points, model.splats, camera);
  u.time.value = 0;
  u.introOn.value = 1;
  Object.assign(intro, { playing: true, t0: null, frames: 0, hold: null });
  model.splats.updateVersion();
}
function finishIntro() {
  if (!intro.playing) return;
  intro.playing = false;
  effects.intro.introOn.value = 0;
  model?.splats.updateVersion();
}
function stepIntro(now) {
  if (!intro.playing) return;
  // 描画の準備で最初の数コマが止まるので、そのあとから時間を数える
  if (intro.frames++ < 4) {
    model.splats.updateVersion();
    return;
  }
  intro.t0 ??= now;
  const t = intro.hold ?? (now - intro.t0) / 1000;
  if (t >= INTRO_SEC) return finishIntro();
  effects.intro.time.value = t;
  model.splats.updateVersion();
}
for (const type of ["pointerdown", "keydown", "wheel"]) window.addEventListener(type, finishIntro, { capture: true, passive: true });

// ---------- モデルの読み込みと切り替え ----------
// 拡張子と、Spark に渡す形式の名前の対応
const FILE_TYPES = { ply: "ply", spz: "spz", splat: "splat", ksplat: "ksplat", sog: "pcsogszip", zip: "pcsogszip", rad: "rad" };
const FORMATS_TEXT = "PLY、SPZ、SPLAT、KSPLAT、SOG、RAD";
const extOf = (name) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

function applyXform() {
  const { q, s, t } = state.xform;
  const m = model.splats;
  m.quaternion.fromArray(q).normalize();
  m.scale.setScalar(s);
  m.position.fromArray(t);
  m.updateMatrixWorld(true);
}
// モデルの範囲を測り直し、カメラを動かせる範囲などを合わせる
function refreshRange() {
  const r = (model.range = measureRange(model.points, model.splats));
  roomSize = Math.max(r.xmax - r.xmin, r.zmax - r.zmin);
  camMaxY = model.imported ? Math.max(2.6, r.ymax) : 2.6;
  camera.near = model.imported ? clamp(roomSize / 100, 0.001, 0.05) : 0.05;
  camera.far = Math.max(200, roomSize * 10);
  camera.updateProjectionMatrix();
  $("cam-h").max = $("cam-h-range").max = camMaxY.toFixed(2);
}
function defaultCam() {
  const r = model.range;
  // 天井が低いモデルや、縮尺を合わせる前の小さいモデルでは、カメラが外へ出ないように高さを下げる
  const y = r.ymax > 1.6 ? 1.4 : Math.max(0.05, r.ymax * 0.6);
  const x = (r.xmin + r.xmax) / 2;
  const z = (r.zmin + r.zmax) / 2;
  return { x, y, z, yaw: busiestYaw(model.points, model.splats, x, z), pitch: 0, roll: 0 };
}

// 上から見た図。続けて呼ばれたときは、最後の1回だけを画面に出す
let planJob = 0;
async function refreshPlan() {
  const job = ++planJob;
  const { meta } = model;
  if (!model.imported && meta.floorplan_bounds && DATA.floorplan) {
    B = meta.floorplan_bounds;
    plan = new Image();
    plan.src = DATA.floorplan;
    return;
  }
  const bounds = planBounds(model.range);
  try {
    const c = await renderTopView({
      renderer,
      scene,
      bounds,
      ymax: model.range.ymax,
      withOnlySplats: (draw) => {
        helpers.visible = false;
        draw();
        helpers.visible = true;
      },
    });
    if (job !== planJob) return;
    B = bounds;
    plan = c;
  } catch (e) {
    console.warn("上から見た図を作れなかった", e);
    if (job !== planJob) return;
    B = bounds;
    plan = null;
  }
}

function showLoading(text) {
  $("toast").hidden = true;
  $("loading").textContent = text;
  $("loading").hidden = false;
}
function showStart() {
  $("loading").hidden = true;
  $("start").hidden = !!model;
  $("model-name").textContent = model ? model.name : "モデルを開いていない";
  $("model-builtin").hidden = !DATA || !model?.imported;
  $("align").hidden = !model?.imported;
}

let loadJob = 0;
// 新しいモデルを読み、読み終わってからいまのモデルと入れ替える。読めなかったときは例外を投げる。
async function openModel({ id, name, imported, meta, bytes, fileType, fileName }) {
  const job = ++loadJob;
  const splats = new SplatMesh({ fileBytes: bytes, fileType, fileName, worldModifier: effects.modifier });
  try {
    await splats.initialized;
    if (!splats.numSplats) throw new Error("モデルの中に粒がない");
  } catch (e) {
    splats.dispose();
    throw e;
  }
  if (job !== loadJob) {
    splats.dispose();
    return false;
  }
  finishIntro();
  setMode(null);
  if (model) {
    persist();
    scene.remove(model.splats);
    model.splats.dispose();
  }
  for (const p of state.persons) removePerson(p);

  model = { id, name, imported, meta, splats, points: samplePoints(splats), range: null };
  const saved = readSaved(id);
  state.xform = (imported && saved.xform) || freshXform();
  scene.add(splats);
  applyXform();
  refreshRange();
  if (imported && !saved.xform) {
    // 床の位置が分からないので、下の端を仮の床とする
    state.xform.t[1] -= model.range.ymin;
    applyXform();
    refreshRange();
  }
  homeCam = { ...(meta.initial_cam ?? defaultCam()) };
  state.focal = saved.focal ?? 35;
  state.sensor = saved.sensor ?? "ff";
  state.aspect = saved.aspect ?? "16:9";
  state.cam = saved.cam ?? { ...homeCam };
  state.shots = saved.shots ?? [];
  state.persons = saved.persons ?? [];
  state.haze = { ...HAZE_DEFAULT, ...readJson(hazeKey()) };
  state.measure = [];
  nextId = 1 + Math.max(0, ...state.persons.map((p) => p.id));

  $("sensor").value = state.sensor;
  $("aspect").value = state.aspect;
  const corners = meta.table_corners_m;
  $("table-row").hidden = !corners;
  $("show-table").checked = tableFrame.visible = false;
  if (corners) tableFrame.geometry.setFromPoints(corners.map((c) => new THREE.Vector3(...c)));
  $("scale-note").textContent = meta.note ?? (imported ? "読み込んだモデルの寸法は、「この長さを◯cmにする」で合わせるまで実物と一致しない。" : "");
  applyHaze();
  select(null);
  renderShots();
  updateMeasure();
  layout();
  applyCam();
  await refreshPlan();
  if (job !== loadJob) return false;
  showStart();
  if (settings.intro && !introBlocked) startIntro();
  return true;
}

async function openBuiltin() {
  showLoading("3Dモデルを読み込んでいます…");
  await new Promise((r) => setTimeout(r, 30)); // 案内の文字を先に描かせる
  const meta = DATA.meta ?? {};
  await openModel({
    id: meta.model_id ?? "default",
    name: meta.title ?? "最初のモデル",
    imported: false,
    meta,
    bytes: decodeEmbedded(DATA.splatB64),
    fileType: DATA.fileType,
    fileName: "scene." + DATA.fileType,
  });
}
async function openBlob(id, name, blob) {
  showLoading(`${name} を読み込んでいます…`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return openModel({ id, name, imported: true, meta: {}, bytes, fileType: FILE_TYPES[extOf(name)], fileName: name });
}

async function importFile(file) {
  if (!FILE_TYPES[extOf(file.name)]) return toast(`このファイルは読み込めません。対応する形式は ${FORMATS_TEXT} です`);
  const id = `file:${file.name}:${file.size}`;
  let opened;
  try {
    opened = await openBlob(id, file.name, file);
  } catch (e) {
    console.warn("モデルを読み込めなかった", e);
    showStart();
    return toast(`${file.name} を読み込めませんでした。ファイルが壊れているか、形式が違います`);
  }
  if (!opened) return;
  persist();
  try {
    await saveModel(id, file.name, file);
    if (model.id === id) writeJson(ACTIVE_KEY, { id });
  } catch (e) {
    console.warn("モデルを保存できなかった", e);
    if (model.id !== id) return;
    writeJson(ACTIVE_KEY, null);
    toast("ブラウザがモデルを保存できませんでした。ページを開き直すと、もう一度読み込む必要があります");
  }
}

$("model-open").onclick = $("start-open").onclick = () => $("model-file").click();
$("model-file").accept = Object.keys(FILE_TYPES).map((e) => "." + e).join(",");
$("model-file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) importFile(f);
  e.target.value = "";
});
for (const el of document.querySelectorAll(".formats")) el.textContent = FORMATS_TEXT;
$("model-builtin").onclick = async () => {
  persist();
  try {
    await openBuiltin();
    writeJson(ACTIVE_KEY, null);
  } catch (e) {
    console.warn("最初のモデルを読み込めなかった", e);
    showStart();
    toast("最初のモデルを読み込めませんでした");
  }
};
// ファイルを画面に落とせるようにする。ブラウザがファイルを開いてページを離れるのも防ぐ。
const hasFiles = (ev) => [...(ev.dataTransfer?.types ?? [])].includes("Files");
window.addEventListener("dragover", (ev) => {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  $("drop-hint").hidden = false;
});
window.addEventListener("dragleave", (ev) => {
  if (!ev.relatedTarget) $("drop-hint").hidden = true;
});
window.addEventListener("drop", (ev) => {
  if (!hasFiles(ev)) return;
  ev.preventDefault();
  $("drop-hint").hidden = true;
  if (ev.dataTransfer.files[0]) importFile(ev.dataTransfer.files[0]);
});

// ---------- 床合わせ・寸法合わせ ----------
// 変換 p' = s・R・p + t を、モデル、カメラ、人物、ショット、計測の点に同じように加える。
function transformAll(R, s, t, { level }) {
  const map = (v) => v.applyQuaternion(R).multiplyScalar(s).add(t);
  const x = state.xform;
  x.t = map(new THREE.Vector3().fromArray(x.t)).toArray();
  x.q = R.clone().multiply(new THREE.Quaternion().fromArray(x.q)).normalize().toArray();
  x.s *= s;
  const mapCam = (c) => {
    const pos = map(new THREE.Vector3(c.x, c.y, c.z));
    const dir = new THREE.Vector3(-Math.sin(c.yaw) * Math.cos(c.pitch), Math.sin(c.pitch), -Math.cos(c.yaw) * Math.cos(c.pitch)).applyQuaternion(R);
    Object.assign(c, { x: pos.x, y: pos.y, z: pos.z });
    if (!level) return;
    // 床が水平になったので、カメラの左右の傾きは0にそろえる
    c.yaw = Math.atan2(-dir.x, -dir.z);
    c.pitch = Math.asin(clamp(dir.y, -1, 1));
    c.roll = 0;
  };
  mapCam(state.cam);
  for (const shot of state.shots) mapCam(shot.cam);
  for (const p of state.persons) {
    const v = map(new THREE.Vector3(p.x, 0, p.z));
    const a = (p.yaw * Math.PI) / 180;
    const f = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)).applyQuaternion(R);
    p.x = v.x;
    p.z = v.z;
    if (level) p.yaw = Math.round(deg(Math.atan2(f.x, f.z)) + 360) % 360;
  }
  state.measure = state.measure.map(map);
}
function afterAlign() {
  applyXform();
  refreshRange();
  homeCam = defaultCam();
  for (const p of state.persons) rebuild(p);
  updateMeasure();
  renderPersonPanel();
  renderShots();
  applyCam();
  persist();
  refreshPlan();
}
function alignFloor() {
  const [a, b, c] = state.floor;
  const ab = b.clone().sub(a);
  const ac = c.clone().sub(a);
  const n = ab.clone().cross(ac);
  const longest = Math.max(ab.length(), ac.length(), b.distanceTo(c));
  // 3点がほぼ一直線に並ぶと、面の向きが決まらない
  if (!(n.length() > 0.1 * longest * longest)) {
    state.floor = [];
    updateFloorDots();
    return toast("3点が近すぎるか、一直線に並んでいます。離れた3か所をクリックし直してください");
  }
  n.normalize();
  if (camera.position.clone().sub(a).dot(n) < 0) n.negate();
  const R = new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 1, 0));
  const g = a.clone().add(b).add(c).divideScalar(3);
  const t = new THREE.Vector3(g.x, 0, g.z).sub(g.clone().applyQuaternion(R));
  transformAll(R, 1, t, { level: true });
  setMode(null);
  afterAlign();
  toast("床を高さ0mの水平な面に合わせました");
}
$("align-floor").onclick = () => setMode("floor");
$("align-flip").onclick = () => {
  if (!model?.imported) return;
  setMode(null);
  const r = model.range;
  const R = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  // 部屋の中央を軸に半回転させ、天井だった側を仮の床にする
  transformAll(R, 1, new THREE.Vector3(0, r.ymax, r.zmin + r.zmax), { level: true });
  state.measure = [];
  afterAlign();
  state.cam = { ...homeCam };
  applyCam();
  persist();
};
function applyScale() {
  const m = state.measure;
  const cm = Number($("scale-cm").value);
  if (!model?.imported || m.length !== 2) return;
  const now = m[0].distanceTo(m[1]) * 100;
  if (!(cm > 0) || !(now > 0)) return toast("実際の長さを、0より大きい数字で入れてください");
  transformAll(new THREE.Quaternion(), cm / now, new THREE.Vector3(), { level: false });
  afterAlign();
  toast(`計測した長さが ${cm}cm になるように、モデルの大きさを合わせました`);
}
$("scale-apply").onclick = applyScale;
$("scale-cm").addEventListener("keydown", (e) => {
  if (e.key === "Enter") applyScale();
});

// ---------- もや・演出の設定 ----------
$("haze-op").addEventListener("input", (e) => {
  state.haze.minOpacity = Number(e.target.value);
  applyHaze();
  persist();
});
$("haze-needle").addEventListener("input", (e) => {
  state.haze.needle = HAZE_NEEDLE_OFF - Number(e.target.value);
  applyHaze();
  persist();
});
$("haze-reset").onclick = () => {
  state.haze = { ...HAZE_DEFAULT };
  applyHaze();
  persist();
};
$("intro-on").checked = settings.intro;
$("intro-on").addEventListener("change", (e) => {
  settings.intro = e.target.checked;
  writeJson(SETTINGS_KEY, settings);
});
$("intro-play").onclick = startIntro;

// ---------- 起動 ----------
window.addEventListener("resize", layout);
renderPersonPanel();
renderShots();
updateFloorDots();
applyHaze();
layout();
applyCam();
window.__sim = {
  state,
  scene,
  camera,
  renderer,
  raycaster,
  hitScene,
  setRay,
  setHaze,
  intro,
  startIntro,
  finishIntro,
  get splats() {
    return model?.splats;
  },
  get model() {
    return model;
  },
};
(async () => {
  const active = readJson(ACTIVE_KEY);
  if (active?.id) {
    try {
      const rec = await loadModel(active.id);
      if (rec) {
        await openBlob(rec.id, rec.name, rec.blob);
        return;
      }
    } catch (e) {
      console.warn("前回のモデルを開けなかった", e);
    }
    writeJson(ACTIVE_KEY, null);
    toast("前回読み込んだモデルを開けませんでした");
  }
  if (DATA) {
    try {
      await openBuiltin();
      return;
    } catch (e) {
      console.warn("埋め込みのモデルを読み込めなかった", e);
      toast("埋め込みのモデルを読み込めませんでした");
    }
  }
  showStart();
})();
