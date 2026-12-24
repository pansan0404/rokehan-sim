// src/ を dist/ にまとめる。ダブルクリックで開けるように、モジュールではなく1本のスクリプトにする。
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync("dist", { recursive: true });
await build({ entryPoints: ["src/main.js"], bundle: true, format: "iife", minify: true, outfile: "dist/app.js", target: "es2022", legalComments: "none" });
for (const f of ["index.html", "style.css"]) copyFileSync(`src/${f}`, `dist/${f}`);
console.log("built");
