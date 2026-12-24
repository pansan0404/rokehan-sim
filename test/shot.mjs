// 使い方: node test/shot.mjs <出力png> [実行するJS式] [待ち時間ms]
import puppeteer from "puppeteer-core";
import { pathToFileURL } from "node:url";
const [out, script, wait = "2500"] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new", args: ["--window-size=1500,900", "--enable-unsafe-swiftshader", "--use-angle=metal", "--allow-file-access-from-files"], defaultViewport: { width: 1500, height: 900 } });
const page = await browser.newPage();
const logs = [];
page.on("console", (m) => logs.push(m.type() + ": " + m.text()));
page.on("pageerror", (e) => logs.push("PAGEERROR: " + e.message));
await page.goto(pathToFileURL(process.env.SIM_HTML || "dist/index.html").href + (process.env.SIM_QUERY ?? "?intro=0"));
await new Promise((r) => setTimeout(r, Number(wait)));
if (script) { const r = await page.evaluate(script); if (r !== undefined) console.log("RESULT", JSON.stringify(r)); await new Promise((r) => setTimeout(r, 1200)); }
await page.screenshot({ path: out });
console.log(logs.slice(0, 20).join("\n"));
await browser.close();
