// モデルの読み込み、床合わせ、寸法合わせ、保存を通しで確かめる。
// 使い方: node build.mjs のあとに  node test/import.mjs [画面の撮影結果を置くフォルダ]
// dist/ の3ファイルを一時フォルダに写して使うので、dist/ の中の埋め込みデータには触らない。
import puppeteer from "puppeteer-core";
import * as THREE from "three";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tmp = mkdtempSync(join(tmpdir(), "rokehan-sim-test-"));

// .splat（1粒32バイト: 位置、大きさ、色、回転）を、3D Gaussian Splatting の PLY に書き直す
function splatToPly(buf) {
  const n = Math.floor(buf.length / 32);
  const names = ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const head = Buffer.from(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${names.map((k) => `property float ${k}\n`).join("")}end_header\n`);
  const body = Buffer.alloc(n * names.length * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 32;
    const v = [];
    for (let k = 0; k < 3; k++) v.push(buf.readFloatLE(o + k * 4));
    v.push(0, 0, 0);
    for (let k = 0; k < 3; k++) v.push((buf[o + 24 + k] / 255 - 0.5) / 0.28209479);
    const a = Math.min(0.999, Math.max(0.001, buf[o + 27] / 255));
    v.push(Math.log(a / (1 - a)));
    for (let k = 0; k < 3; k++) v.push(Math.log(Math.max(1e-6, buf.readFloatLE(o + 12 + k * 4))));
    for (let k = 0; k < 4; k++) v.push((buf[o + 28 + k] - 128) / 128);
    v.forEach((x, k) => body.writeFloatLE(x, (i * names.length + k) * 4));
  }
  return Buffer.concat([head, body]);
}
const shots = process.argv[2] ?? join(tmp, "shots");
mkdirSync(shots, { recursive: true });
for (const d of ["empty", "embedded"]) {
  mkdirSync(join(tmp, d));
  for (const f of ["index.html", "app.js", "style.css"]) copyFileSync(`dist/${f}`, join(tmp, d, f));
}
execFileSync("node", ["make-data.mjs", "test/test.splat", "test/meta.json", "test/plan.png", join(tmp, "embedded/scene-data.js")]);

// テスト用の部屋を、上下逆・7度傾き・3.7倍・ずれありに変換したモデルを作る
const S = 3.7;
const Q = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI + 0.12, 0.4, 0.05));
const T = new THREE.Vector3(1.3, -2.1, 0.7);
const warp = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(Q).multiplyScalar(S).add(T);
const src = readFileSync("test/test.splat");
const out = Buffer.from(src);
for (let o = 0; o < src.length; o += 32) {
  const p = warp(src.readFloatLE(o), src.readFloatLE(o + 4), src.readFloatLE(o + 8));
  [p.x, p.y, p.z].forEach((v, i) => out.writeFloatLE(v, o + i * 4));
  for (let i = 0; i < 3; i++) out.writeFloatLE(src.readFloatLE(o + 12 + i * 4) * S, o + 12 + i * 4);
  [Q.w, Q.x, Q.y, Q.z].forEach((v, i) => (out[o + 28 + i] = Math.max(0, Math.min(255, Math.round(v * 128 + 128)))));
}
const warped = join(tmp, "warped-room.splat");
writeFileSync(warped, out);
const broken = join(tmp, "broken.ply");
writeFileSync(broken, "ply\nこれは壊れたファイル");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "合格" : "不合格"}  ${name}  ${detail}`);
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new", args: ["--use-angle=metal", "--allow-file-access-from-files"], defaultViewport: { width: 1500, height: 900 } });
async function openPage(dir, before, query = "?intro=0") {
  const page = await browser.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  if (before) await page.evaluateOnNewDocument(before);
  await page.goto(pathToFileURL(join(tmp, dir, "index.html")).href + query);
  await ready(page);
  return page;
}
const ready = async (page) => {
  await page.waitForFunction(() => document.getElementById("loading").hidden, { timeout: 60000 });
  await sleep(700);
};
async function upload(page, path) {
  await (await page.$("#model-file")).uploadFile(path);
  await page.waitForFunction(() => !document.getElementById("loading").hidden, { timeout: 5000 }).catch(() => {});
  await ready(page);
}
const name = (page) => page.$eval("#model-name", (e) => e.textContent);
// 元の部屋の座標で場所を指定し、いまの画面でその場所が映っている点をクリックする
async function clickRoom(page, x, y, z, f = warp) {
  const p = f(x, y, z);
  const at = await page.evaluate((p) => {
    const { camera, splats } = window.__sim;
    camera.updateMatrixWorld();
    const v = camera.position.clone().set(...p).applyMatrix4(splats.matrixWorld).project(camera);
    const r = document.getElementById("view").getBoundingClientRect();
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height, v.x, v.y, v.z];
  }, p.toArray());
  if (Math.abs(at[2]) > 0.98 || Math.abs(at[3]) > 0.98 || at[4] > 1) throw new Error(`点 ${[x, y, z]} が画面の外にある: ${at}`);
  await page.mouse.click(at[0], at[1]);
  await sleep(80);
}
// カメラを、元の部屋の座標で指定した場所に置き、別の場所へ向ける
const aim = (page, from, to, f = warp) =>
  page.evaluate(
    async (a, b) => {
      const { splats, state, camera } = window.__sim;
      const p = camera.position.clone().set(...a).applyMatrix4(splats.matrixWorld);
      const q = camera.position.clone().set(...b).applyMatrix4(splats.matrixWorld);
      const d = q.sub(p);
      Object.assign(state.cam, { x: p.x, y: p.y, z: p.z, yaw: Math.atan2(-d.x, -d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)), roll: 0 });
      await new Promise((r) => setTimeout(r, 400));
    },
    f(...from).toArray(),
    f(...to).toArray(),
  );
async function measure(page, a, b, f) {
  await page.click("#measure");
  await clickRoom(page, ...a, f);
  await clickRoom(page, ...b, f);
  await sleep(120);
  return page.evaluate(() => {
    const [a, b] = window.__sim.state.measure;
    return { cm: a.distanceTo(b) * 100, label: document.getElementById("measure-label").textContent };
  });
}

try {
  // 1. 埋め込みデータがない状態
  let page = await openPage("empty");
  check("埋め込みなしで案内の画面が出る", await page.$eval("#start", (e) => !e.hidden), await name(page));
  await page.click("#measure");
  await page.click("#add-sit");
  await page.click("#haze-reset");
  await page.keyboard.press("w");
  await page.screenshot({ path: join(shots, "import_start.png") });
  check("案内の画面で操作してもエラーが出ない", page.errors.length === 0, page.errors.join(" / "));

  // 2. 壊れたファイルと、対応しない形式
  await upload(page, broken);
  check("壊れたファイルでは案内の画面に残る", await page.$eval("#start", (e) => !e.hidden), await page.$eval("#toast", (e) => e.textContent));

  // 3. 上下逆・傾き・3.7倍のモデル
  await upload(page, warped);
  check("モデルが開く", (await name(page)) === "warped-room.splat", await name(page));
  await page.screenshot({ path: join(shots, "import_raw.png") });
  await page.click("#align-flip");
  await sleep(1200);
  await page.evaluate(() => (document.querySelector('#presets [data-f="14"]').click()));
  await aim(page, [0, 1.7, 2.6], [0, 0, -0.4]);
  await page.screenshot({ path: join(shots, "import_flipped.png") });
  await page.click("#align-floor");
  await clickRoom(page, -1.5, 0, 0.5);
  await clickRoom(page, 1.5, 0, 0.5);
  await clickRoom(page, 1.2, 0, -2);
  await sleep(1500);
  const heights = await page.evaluate((pts) => {
    const { splats, camera } = window.__sim;
    return pts.map((p) => camera.position.clone().set(...p).applyMatrix4(splats.matrixWorld).y);
  }, [[-3, 0, -3], [3, 0, -3], [-3, 0, 3], [3, 0, 3]].map((p) => warp(...p).toArray()));
  check("床の四隅が高さ0mになる（まだ3.7倍）", heights.every((h) => near(h, 0, 0.06)), heights.map((h) => h.toFixed(3)).join(", "));

  await aim(page, [0, 1.7, 2.6], [0, 0, -0.4]);
  const raw = await measure(page, [-1, 0, -1], [1, 0, -1]);
  check("寸法合わせの前は 2.00m が約 7.4m と出る", near(raw.cm, 740, 8), raw.label);
  await page.$eval("#scale-cm", (e) => (e.value = "200"));
  await page.click("#scale-apply");
  await sleep(1500);
  const label = await page.$eval("#measure-label", (e) => e.textContent);
  check("寸法合わせの直後に、測った線が 200.0cm になる", label === "200.0 cm", label);
  const box = await measure(page, [-0.25, 0.43, 0], [0.25, 0.43, 0]);
  check("別の既知の長さ 50.0cm（箱の上面）", near(box.cm, 50, 1), box.label);
  const depth = await measure(page, [2, 0, 1], [2, 0, -2]);
  check("別の既知の長さ 300.0cm（床の奥行き）", near(depth.cm, 300, 3), depth.label);
  const up = await measure(page, [1.5, 0.5, -3], [1.5, 1.5, -3]);
  check("別の既知の長さ 100.0cm（奥の壁の縦）", near(up.cm, 100, 2), up.label);
  await page.screenshot({ path: join(shots, "import_scaled.png") });

  // 4. 人物が座る面の高さ
  await page.click("#add-sit");
  await clickRoom(page, 0, 0.43, 0);
  await sleep(200);
  const seat = await page.evaluate(() => window.__sim.state.persons.at(-1).seat);
  check("高さ43cmの箱に座った人の座面", near(seat, 43, 1), `${seat}cm`);

  // 5. もやのしきい値: クリックで見つかる面も同じ基準で消える
  const hit = async () => page.evaluate(() => {
    const { raycaster, camera, hitScene } = window.__sim;
    raycaster.setFromCamera({ x: 0, y: 0 }, camera);
    return !!hitScene();
  });
  const h0 = await hit();
  await page.evaluate(() => window.__sim.setHaze(1.1));
  const h1 = await hit();
  await page.evaluate(() => window.__sim.setHaze(0.05));
  check("しきい値で消えた粒は、クリックでも拾わない", h0 && !h1, `${h0} → ${h1}`);

  // 6. 保存と再読み込み
  await page.$eval("#haze-op", (e) => { e.value = "0.22"; e.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.click("#shot-save");
  const snap = () => page.evaluate(() => { const { xform, cam, haze, shots, persons } = window.__sim.state; return JSON.stringify({ xform, cam, haze, shots: shots.length, persons: persons.map(({ group, ghost, ...p }) => p) }); });
  const before = await snap();
  await page.reload();
  await ready(page);
  check("再読み込みしても同じモデルが、同じ設定で開く", (await name(page)) === "warped-room.splat" && (await snap()) === before);
  await page.screenshot({ path: join(shots, "import_reloaded.png") });
  check("ここまでエラーが出ない", page.errors.length === 0, page.errors.join(" / "));

  // 7. 画面へのドラッグ＆ドロップと、ほかの形式
  const drop = async (path, fileName) => {
    await page.evaluate((b64, fileName) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], fileName));
      window.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, cancelable: true }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, cancelable: true }));
    }, readFileSync(path).toString("base64"), fileName);
    await sleep(100);
    await ready(page);
  };
  // テスト用の部屋（.splat）から、3D Gaussian Splatting の標準の PLY と、圧縮形式の SPZ を作って落とす
  writeFileSync(join(tmp, "sample.ply"), splatToPly(readFileSync("test/test.splat")));
  execFileSync("node", ["tools/ply2spz.mjs", join(tmp, "sample.ply"), join(tmp, "sample.spz"), "0"], { stdio: "ignore" });
  for (const f of ["sample.spz", "sample.ply"]) {
    await drop(join(tmp, f), f);
    const n = await page.evaluate(() => window.__sim.splats.numSplats);
    check(`${f} をドロップして開ける`, (await name(page)) === f && n > 0, `${n}個`);
  }
  await drop("package.json", "memo.txt");
  check("対応しない形式では、いまのモデルが残る", (await name(page)) === "sample.ply", await page.$eval("#toast", (e) => e.textContent));
  await page.close();

  // 8. 埋め込みデータがある状態、古いキーの引き継ぎ
  page = await openPage("embedded", () => {
    if (!localStorage.getItem("seeded")) {
      localStorage.setItem("seeded", "1");
      localStorage.setItem("old-name-sim:default", JSON.stringify({ focal: 85, sensor: "ff", aspect: "4:3", cam: { x: 0.1, y: 1.1, z: 2, yaw: 0, pitch: 0 }, persons: [], shots: [] }));
    }
  });
  check("埋め込みのモデルが開く", (await name(page)) === "最初のモデル");
  check("古いキーの保存データを引き継ぐ", await page.evaluate(() => window.__sim.state.focal === 85 && window.__sim.state.cam.y === 1.1));
  check("基準の枠の欄は、四隅の情報があるときだけ出る", await page.$eval("#table-row", (e) => !e.hidden));
  await upload(page, warped);
  check("読み込んだモデルでは、基準の枠の欄が消える", await page.$eval("#table-row", (e) => e.hidden));
  await page.click("#model-builtin");
  await sleep(200);
  await ready(page);
  check("「最初のモデルに戻す」で戻る", (await name(page)) === "最初のモデル");
  await page.reload();
  await ready(page);
  check("戻したあとの再読み込みでも、最初のモデルが開く", (await name(page)) === "最初のモデル");
  check("エラーが出ない", page.errors.length === 0, page.errors.join(" / "));
  await page.close();

  // 9. IndexedDB が使えない場合
  for (const [dir, want] of [["embedded", "最初のモデル"], ["empty", "モデルを開いていない"]]) {
    page = await openPage(dir, () => { IDBFactory.prototype.open = () => { throw new Error("使えない"); }; });
    await upload(page, warped);
    const during = await name(page);
    await sleep(300);
    const toast = await page.$eval("#toast", (e) => e.textContent);
    await page.reload();
    await ready(page);
    check(`IndexedDB が使えないとき（${dir}）`, during === "warped-room.splat" && (await name(page)) === want && page.errors.length === 0, `${during} → ${await name(page)}、${toast}`);
    await page.close();
  }

  // 10. 起動の演出は、読み込みのたびに再生し、設定で止められる
  page = await openPage("embedded", null, "");
  check("演出つきで起動する", await page.evaluate(() => window.__sim.intro.playing));
  await page.waitForFunction(() => !window.__sim.intro.playing, { timeout: 8000 });
  await upload(page, warped);
  check("読み込んだモデルでも演出を再生する", await page.evaluate(() => window.__sim.intro.playing));
  await page.click("#intro-on");
  await page.reload();
  await ready(page);
  check("演出をオフにすると、次の起動では再生しない", !(await page.evaluate(() => window.__sim.intro.playing)));
} catch (e) {
  check("途中で止まらない", false, e.stack);
}
console.log(failed ? `不合格 ${failed}件` : "すべて合格");
await Promise.race([browser.close(), sleep(5000)]);
browser.process()?.kill("SIGKILL");
rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
