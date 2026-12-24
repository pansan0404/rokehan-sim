// 使い方: node tools/ply2spz.mjs <入力.ply> <出力.spz> [球面調和の最大次数 0-3]
// Spark 自身の変換器をヘッドレスの Chrome の中で動かし、3DGS の PLY を SPZ（圧縮形式）にする。
import puppeteer from "puppeteer-core";
import { build } from "esbuild";
import http from "node:http";
import { createReadStream, statSync, writeFileSync, createWriteStream } from "node:fs";
const [inp, out, maxSh = "3"] = process.argv.slice(2);
const js = (await build({ entryPoints: ["tools/spz-entry.js"], bundle: true, format: "iife", write: false, target: "es2022" })).outputFiles[0].text;
const server = http.createServer((req, res) => {
  if (req.url === "/") { res.setHeader("content-type", "text/html"); res.end("<script src='/t.js'></script>"); }
  else if (req.url === "/t.js") { res.setHeader("content-type", "text/javascript"); res.end(js); }
  else if (req.url === "/in.ply") { res.setHeader("content-length", statSync(inp).size); createReadStream(inp).pipe(res); }
  else if (req.url === "/out" && req.method === "POST") { const w = createWriteStream(out); req.pipe(w); w.on("finish", () => res.end("ok")); }
  else { res.statusCode = 404; res.end(); }
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: "new", args: ["--use-angle=metal"], protocolTimeout: 600000 });
const page = await browser.newPage();
page.on("console", (m) => console.log("[page]", m.text()));
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
await page.goto(base + "/");
const r = await page.evaluate(async (maxSh) => {
  const bytes = new Uint8Array(await (await fetch("/in.ply")).arrayBuffer());
  const t = await window.transcodeSpz({ inputs: [{ fileBytes: bytes, fileType: "ply", pathOrUrl: "in.ply" }], maxSh });
  await fetch("/out", { method: "POST", body: t.fileBytes });
  return { inBytes: bytes.length, outBytes: t.fileBytes.length, clipped: t.clippedCount };
}, Number(maxSh));
console.log(r);
await browser.close();
server.close();
