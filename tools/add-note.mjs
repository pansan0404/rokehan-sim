// 使い方: node tools/add-note.mjs <meta.json> <モデルの識別名> <注意書き>
// meta.json に、保存データを分けるための識別名と、右のパネルの下に出す注意書きを足す。
import { readFileSync, writeFileSync } from "node:fs";
const [p, modelId, note = ""] = process.argv.slice(2);
if (!p || !modelId) {
  console.error("使い方: node tools/add-note.mjs <meta.json> <モデルの識別名> <注意書き>");
  process.exit(1);
}
const m = JSON.parse(readFileSync(p, "utf8"));
m.model_id = modelId;
m.note = note;
writeFileSync(p, JSON.stringify(m));
