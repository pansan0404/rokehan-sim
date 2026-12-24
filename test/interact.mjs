// 使い方: node test/interact.mjs <出力prefix> <手順JSON>
// 手順: [["click","#add-sit"],["canvas",0.5,0.7],["wait",800],["shot","a"],["eval","..."],["drag",x0,y0,x1,y1],["key","KeyW",500]]
import puppeteer from "puppeteer-core";
import { pathToFileURL } from "node:url";
const [prefix, stepsJson, w = "1500", h = "900"] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new", args: ["--use-angle=metal", "--allow-file-access-from-files"], defaultViewport: { width: Number(w), height: Number(h) } });
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(m.type() + ": " + m.text()); });
page.on("pageerror", (e) => console.log("PAGEERROR: " + e.message));
await page.goto(pathToFileURL(process.env.SIM_HTML || "dist/index.html").href);
await page.waitForFunction(() => document.getElementById("loading").hidden, { timeout: 120000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(Number(process.env.SIM_WAIT || 1500));
const cv = async (fx, fy) => { const b = await (await page.$("#view")).boundingBox(); return [b.x + b.width * fx, b.y + b.height * fy]; };
for (const [op, ...a] of JSON.parse(stepsJson)) {
  if (op === "click") await page.click(a[0]);
  else if (op === "canvas") { const [x, y] = await cv(a[0], a[1]); await page.mouse.click(x, y); }
  else if (op === "drag") { const [x0, y0] = await cv(a[0], a[1]); const [x1, y1] = await cv(a[2], a[3]); await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 5 }); await page.mouse.move(x1, y1, { steps: 5 }); await page.mouse.up(); }
  else if (op === "wait") await sleep(a[0]);
  else if (op === "key") { await page.keyboard.down(a[0]); await sleep(a[1]); await page.keyboard.up(a[0]); }
  else if (op === "eval") { const r = await page.evaluate(a[0]); if (r !== undefined) console.log("RESULT", JSON.stringify(r)); }
  else if (op === "set") { await page.$eval(a[0], (el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, a[1]); }
  else if (op === "shot") await page.screenshot({ path: `${prefix}_${a[0]}.png` });
}
await browser.close();
