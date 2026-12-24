import * as THREE from "three";

export const PERSON_COLORS = [0x4f8fd9, 0xe07a5f, 0x5fb48a, 0xb98bd6, 0xd9b44f];

const Y = new THREE.Vector3(0, 1, 0);
const v = (x, y, z) => new THREE.Vector3(x, y, z);

function limb(a, b, r, mat) {
  const d = b.clone().sub(a);
  const len = d.length();
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len), 6, 14), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(Y, d.normalize());
  return m;
}

// 身長 H から各部の長さを決めた簡易の人体模型。原点は床の上、正面は +Z。
// p.pose: "sit" | "stand"、p.height: 身長cm、p.seat: 座面の高さcm、p.base: 足元の高さcm
export function buildPerson(p, isSelected, ghostOpacity = 0) {
  const H = p.height / 100;
  const base = p.base / 100;
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.85, metalness: 0 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe9c9a8, roughness: 0.9, metalness: 0 });
  if (isSelected) body.emissive = new THREE.Color(p.color).multiplyScalar(0.25);
  if (ghostOpacity) {
    // 重ね描き用。先に奥行きだけを描いてあるので、いちばん手前の面だけが1回だけ混ざる。
    for (const m of [body, skin]) {
      m.transparent = true;
      m.opacity = ghostOpacity;
      m.depthWrite = false;
      m.depthFunc = THREE.LessEqualDepth;
    }
  }

  const thigh = 0.245 * H;
  const shin = 0.246 * H;
  const torso = 0.288 * H;
  const ankle = 0.04 * H;
  const hipW = 0.055 * H;
  const shW = 0.112 * H;
  const sit = p.pose === "sit";

  let hip;
  let lean;
  const legs = [];
  if (sit) {
    const hy = Math.max(p.seat / 100, base) + 0.05 * H;
    hip = v(0, hy, 0);
    lean = -0.09;
    const drop = Math.max(0.02, hy - (base + ankle));
    for (const s of [-1, 1]) {
      const h = v(s * hipW, hy, 0);
      const knee = v(s * hipW * 1.3, hy, thigh);
      const foot = drop >= shin ? v(knee.x, hy - shin, knee.z) : v(knee.x, base + ankle, knee.z + Math.sqrt(shin * shin - drop * drop));
      legs.push([h, knee, foot]);
    }
  } else {
    const hy = base + 0.53 * H;
    hip = v(0, hy, 0);
    lean = 0;
    for (const s of [-1, 1]) legs.push([v(s * hipW, hy, 0), v(s * hipW, base + 0.285 * H, 0.005), v(s * hipW, base + ankle, 0)]);
  }
  const up = v(0, Math.cos(lean), Math.sin(lean));
  const chest = hip.clone().addScaledVector(up, torso);

  // 胴体
  const tr = limb(hip.clone().addScaledVector(up, 0.02 * H), chest.clone().addScaledVector(up, -0.05 * H), 0.075 * H, body);
  tr.scale.set(1.28, 1, 0.88);
  g.add(tr);
  // 脚と足
  for (const [h, knee, foot] of legs) {
    g.add(limb(h, knee, 0.048 * H, body));
    g.add(limb(knee, foot, 0.036 * H, body));
    g.add(limb(foot.clone().add(v(0, -0.015 * H, -0.02 * H)), foot.clone().add(v(0, -0.02 * H, 0.1 * H)), 0.022 * H, body));
  }
  // 腕
  for (const s of [-1, 1]) {
    const sh = chest.clone().add(v(s * shW, -0.03 * H, 0));
    let elbow;
    let hand;
    if (sit) {
      elbow = sh.clone().add(v(s * 0.02 * H, -0.175 * H, 0.03 * H));
      hand = v(s * hipW * 1.25, hip.y + 0.055 * H, thigh * 0.72);
    } else {
      elbow = sh.clone().add(v(s * 0.012 * H, -0.185 * H, -0.005 * H));
      hand = elbow.clone().add(v(s * 0.005 * H, -0.22 * H, 0.03 * H));
    }
    g.add(limb(sh, elbow, 0.026 * H, body));
    g.add(limb(elbow, hand, 0.021 * H, skin));
  }
  // 首と頭
  const headC = chest.clone().addScaledVector(up, 0.115 * H);
  g.add(limb(chest.clone().addScaledVector(up, -0.01 * H), headC, 0.03 * H, skin));
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.055 * H, 20, 14), skin);
  head.scale.set(1, 1.2, 1.08);
  head.position.copy(headC);
  g.add(head);
  // 顔の向きが分かるように鼻を付ける
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.012 * H, 0.03 * H, 8), skin);
  nose.rotation.x = Math.PI / 2;
  nose.position.copy(headC).add(v(0, -0.005 * H, 0.062 * H));
  g.add(nose);

  if (isSelected) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.3, 0.32, 40),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false, transparent: true }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = (sit ? hip.y - 0.05 * H : base) + 0.01;
    ring.renderOrder = 999;
    g.add(ring);
  }
  return g;
}
