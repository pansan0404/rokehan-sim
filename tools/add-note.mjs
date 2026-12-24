// meta.json に、モデルの名前、版の名前、パネルのいちばん下に出す注意書きを足す。
// 使い方: node tools/add-note.mjs <meta.json> [--id 識別子] [--title 名前] [--version 版の名前] [--note 本文 | --note-file 本文のファイル]
// 渡さなかった項目は書き換えない。識別子は保存データの置き場所になるので、同じモデルでは変えない。
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
const str = { type: "string" };
const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { id: str, title: str, version: str, note: str, "note-file": str } });
const path = positionals[0];
if (!path) {
  console.error("使い方: node tools/add-note.mjs <meta.json> [--id 識別子] [--title 名前] [--version 版の名前] [--note 本文 | --note-file 本文のファイル]");
  process.exit(1);
}
const m = JSON.parse(readFileSync(path, "utf8"));
if (v.id) m.model_id = v.id;
if (v.title) m.title = v.title;
if (v.version) m.version = v.version;
const body = v["note-file"] ? readFileSync(v["note-file"], "utf8").trim() : v.note;
if (body != null) m.note = (m.version ? `モデルの版: ${m.version}。` : "") + body;
writeFileSync(path, JSON.stringify(m));
