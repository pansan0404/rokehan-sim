// 使い方: node make-data.mjs <splatファイル> <meta.json> <floorplan.png> [出力先]
// 3Dモデルと付帯情報を、file:// でも読める scene-data.js に埋め込む。
import { readFileSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
const [splat, metaPath, plan, out = "dist/scene-data.js"] = process.argv.slice(2);
const buf = readFileSync(splat);
const CH = 12 * 1024 * 1024; // 3の倍数にして、分割したbase64をそのまま連結できるようにする
const chunks = [];
for (let o = 0; o < buf.length; o += CH) chunks.push(buf.subarray(o, o + CH).toString("base64"));
const data = {
  meta: JSON.parse(readFileSync(metaPath, "utf8")),
  fileType: extname(splat).slice(1),
  floorplan: "data:image/png;base64," + readFileSync(plan).toString("base64"),
  splatB64: chunks,
};
writeFileSync(out, "window.SCENE_DATA=" + JSON.stringify(data) + ";\n");
console.log(out, (buf.length / 1e6).toFixed(1) + "MB", chunks.length, "chunks");
