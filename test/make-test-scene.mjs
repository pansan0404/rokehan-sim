// 動作確認用の小さな部屋（床の格子と60cmの箱）を .splat 形式で作る
import { writeFileSync } from "node:fs";
import zlib from "node:zlib";
const rows = [];
const add = (x, y, z, s, r, g, b) => rows.push([x, y, z, s, r, g, b]);
for (let x = -3; x <= 3; x += 0.1) for (let z = -3; z <= 3; z += 0.1) { const c = (Math.round(x * 2) + Math.round(z * 2)) % 2 ? 200 : 120; add(x, 0, z, 0.05, c, c, 110); }
for (let x = -0.3; x <= 0.3; x += 0.05) for (let z = -0.3; z <= 0.3; z += 0.05) add(x, 0.43, z, 0.03, 230, 170, 60);
for (let y = 0; y <= 2.4; y += 0.1) for (let x = -3; x <= 3; x += 0.1) add(x, y, -3, 0.05, 220, 200, 180);
const buf = Buffer.alloc(rows.length * 32);
rows.forEach(([x, y, z, s, r, g, b], i) => {
  const o = i * 32;
  buf.writeFloatLE(x, o); buf.writeFloatLE(y, o + 4); buf.writeFloatLE(z, o + 8);
  buf.writeFloatLE(s, o + 12); buf.writeFloatLE(s * 0.2, o + 16); buf.writeFloatLE(s, o + 20);
  buf.set([r, g, b, 255, 255, 128, 128, 128], o + 24);
});
writeFileSync("test/test.splat", buf);
// 1x1 の灰色PNG
const crc = (b) => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } let r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; };
const chunk = (type, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(type), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
writeFileSync("test/plan.png", Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.from([0, 60, 60, 60]))), chunk("IEND", Buffer.alloc(0))]));
writeFileSync("test/meta.json", JSON.stringify({ initial_cam: { x: 0, y: 1.2, z: 2.5, yaw: 0, pitch: -0.15 }, table_corners_m: [[-0.3, 0.43, -0.3], [0.3, 0.43, -0.3], [0.3, 0.43, 0.3], [-0.3, 0.43, 0.3]], floorplan_bounds: { xmin: -3, xmax: 3, zmin: -3, zmax: 3 }, note: "テスト用の部屋" }));
console.log(rows.length, "splats");
