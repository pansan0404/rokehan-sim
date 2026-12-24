// 使い方: node tools/floorplan.mjs <meta.json> <出力png>
// 組み込み済みの dist/index.html を開き、真上の高い位置から狭い画角で見下ろして「上から見た図」を作る。
// 近いクリップ面を天井の下に置いて、天井を切り取る。meta.json の floorplan_bounds も書き換える。
import puppeteer from "puppeteer-core";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
const [metaPath, out, html = "dist/index.html"] = process.argv.slice(2);
const meta = JSON.parse(readFileSync(metaPath, "utf8"));
const xs = meta.camera_path.map((c) => c[0]);
const zs = meta.camera_path.map((c) => c[2]);
const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) + 3.0;
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new", args: ["--use-angle=metal", "--allow-file-access-from-files"], defaultViewport: { width: 1400, height: 1000 } });
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR: " + e.message));
await page.goto(pathToFileURL(html).href + "?intro=0"); // 起動の演出を止めて開く
await page.waitForFunction(() => document.getElementById("loading").hidden, { timeout: 120000 });
await new Promise((r) => setTimeout(r, 3000));
const url = await page.evaluate(async ({ cx, cz, size }) => {
  const { renderer, scene, camera } = window.__sim;
  renderer.setAnimationLoop(null);
  const H = 150, CUT = 1.15, PX = 900;
  renderer.setPixelRatio(1);
  renderer.setSize(PX, PX, false);
  const cam = camera.clone();
  cam.rotation.order = "XYZ";
  cam.fov = (2 * Math.atan(size / 2 / H) * 180) / Math.PI;
  cam.aspect = 1;
  cam.near = H - CUT;
  cam.far = H + 0.6;
  cam.position.set(cx, H, cz);
  cam.up.set(0, 0, -1);
  cam.lookAt(cx, 0, cz);
  cam.updateProjectionMatrix();
  for (let i = 0; i < 12; i++) {
    renderer.render(scene, cam);
    await new Promise((r) => setTimeout(r, 400));
  }
  renderer.render(scene, cam);
  return renderer.domElement.toDataURL("image/png");
}, { cx, cz, size });
writeFileSync(out, Buffer.from(url.split(",")[1], "base64"));
meta.floorplan_bounds = { xmin: cx - size / 2, xmax: cx + size / 2, zmin: cz - size / 2, zmax: cz + size / 2 };
writeFileSync(metaPath, JSON.stringify(meta));
console.log("floorplan", out, meta.floorplan_bounds);
await browser.close();
