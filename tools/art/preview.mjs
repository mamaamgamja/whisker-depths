// node tools/art/preview.mjs out.png name[,name...]  — quick nearest-neighbour contact sheet of atlas regions (5x)
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import vm from 'node:vm'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ctx = { Math }; ctx.globalThis = ctx; vm.createContext(ctx);
for (const f of ['palette.js', 'sprites.js']) vm.runInContext(fs.readFileSync(path.join(root, 'js', f), 'utf8'), ctx);
const A = ctx.WD.Atlas, S = 5, W = 1200, names = process.argv[3].split(',');
let x = 6, y = 6, row = 0; const at = [];
for (const n of names) { const r = A.regions[n]; if (!r) { console.log('missing', n); continue; } if (x + r.w * S + 6 > W) { x = 6; y += row + 8; row = 0; } at.push([r, x, y]); x += r.w * S + 8; row = Math.max(row, r.h * S); }
const H = y + row + 6, px = Buffer.alloc(W * H * 3, 88);
for (const [r, ox, oy] of at) for (let j = 0; j < r.h * S; j++) for (let i = 0; i < r.w * S; i++) { const s = ((r.y + (j / S | 0)) * A.W + r.x + (i / S | 0)) * 4; if (!A.albedo[s + 3]) continue; const d = ((oy + j) * W + ox + i) * 3; px[d] = A.albedo[s]; px[d + 1] = A.albedo[s + 1]; px[d + 2] = A.albedo[s + 2]; }
const raw = Buffer.alloc((W * 3 + 1) * H); for (let j = 0; j < H; j++) px.copy(raw, j * (W * 3 + 1) + 1, j * W * 3, (j + 1) * W * 3);
const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
const h = Buffer.alloc(13); h.writeUInt32BE(W, 0); h.writeUInt32BE(H, 4); h[8] = 8; h[9] = 2;
fs.writeFileSync(process.argv[2], Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
