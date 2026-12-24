// src/ を dist/ にまとめる。ダブルクリックで開けるように、モジュールではなく1本のスクリプトにする。
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
await build({ entryPoints: ["src/main.js"], bundle: true, format: "iife", minify: true, outfile: "dist/app.js", target: "es2022", legalComments: "none" });
for (const f of ["index.html", "style.css"]) copyFileSync(`src/${f}`, `dist/${f}`);
// dist/scene-data-<名前>.js があるときは、それを読むページ dist/index_<名前>.html も作る。
// 同じ場所を別の条件で学習したモデルを、並べて見比べるために使う。
for (const f of readdirSync("dist")) {
  const m = f.match(/^scene-data-(.+)\.js$/);
  if (!m) continue;
  const html = readFileSync("src/index.html", "utf8");
  writeFileSync(`dist/index_${m[1]}.html`, html.replace("<title>", `<title>【${m[1]}】`).replace('src="scene-data.js"', `src="${f}"`));
}
console.log("built");
