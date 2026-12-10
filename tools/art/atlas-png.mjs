// Art review tool: loads js/palette.js + js/sprites.js in Node and writes PNGs.
//   node tools/art/atlas-png.mjs [outPrefix]
// Writes <prefix>atlas.png (raw albedo atlas), <prefix>sheet.png (6x contact sheet: assembled
// actors + parts, albedo row then a lit row using the generated normals), and <prefix>scene.png
// (3x: actors standing on each zone's floor/wall tiles, lit, to judge contrast at game scale).
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.argv[2] || path.join(ROOT, 'tools/art/');

globalThis.WD = {};
// eslint-disable-next-line no-eval
// optional 2nd/3rd args: alternative palette.js / sprites.js (e.g. the saved originals for before.png)
const PAL_SRC = process.argv[3] || path.join(ROOT, 'js/palette.js'), SPR_SRC = process.argv[4] || path.join(ROOT, 'js/sprites.js');
(0, eval)(fs.readFileSync(PAL_SRC, 'utf8'));
(0, eval)(fs.readFileSync(SPR_SRC, 'utf8'));
const At = WD.Atlas, A = At.regions;

// ------------------------------------------------------------------ PNG encoder
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function writePNG(file, w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
  console.log('wrote', file, w + 'x' + h);
}

// ------------------------------------------------------------------ compositor (mirrors renderer.quad anchors)
class Img {
  constructor(w, h, bg) {
    this.w = w; this.h = h;
    this.alb = new Float32Array(w * h * 3); this.nrm = new Float32Array(w * h * 3); this.em = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) { this.alb.set(bg, i * 3); this.nrm.set([0, 0, 1], i * 3); }
  }
  rectBg(x, y, w, h, col) { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (i >= 0 && j >= 0 && i < this.w && j < this.h) { const k = j * this.w + i; this.alb.set(col, k * 3); this.nrm.set([0, 0, 1], k * 3); this.em[k] = 0; } }
  quad(rg, x, y, o = {}) {
    if (typeof rg === 'string') { if (!A[rg]) throw new Error('missing region ' + rg); rg = A[rg]; }
    const flip = !!o.flip, tint = [o.r ?? 1, o.g ?? 1, o.b ?? 1];
    const ox = flip ? rg.w - 1 - rg.ox : rg.ox;
    const x0 = Math.round(x - ox), y0 = Math.round(y - rg.oy);
    for (let j = 0; j < rg.h; j++) for (let i = 0; i < rg.w; i++) {
      const sx = flip ? rg.w - 1 - i : i, si = ((rg.y + j) * At.W + rg.x + sx) * 4;
      if (At.albedo[si + 3] < 128) continue;
      const X = x0 + i, Y = y0 + j; if (X < 0 || Y < 0 || X >= this.w || Y >= this.h) continue;
      const k = Y * this.w + X;
      if (o.shadow) { for (let c = 0; c < 3; c++) this.alb[k * 3 + c] *= 0.55; continue; }
      for (let c = 0; c < 3; c++) this.alb[k * 3 + c] = At.albedo[si + c] / 255 * tint[c];
      let nx = At.normal[si] / 127.5 - 1; const ny = At.normal[si + 1] / 127.5 - 1, nz = At.normal[si + 2] / 127.5 - 1;
      if (flip) nx = -nx;
      this.nrm.set([nx, ny, nz], k * 3); this.em[k] = At.normal[si + 3] > 128 ? 1 : 0;
    }
  }
  // mode: 'albedo' | 'lit'
  out(scale, mode, lit = { amb: [0.42, 0.42, 0.46], L: [-0.55, -0.65, 0.75], col: [0.85, 0.82, 0.78] }) {
    const W = this.w * scale, H = this.h * scale, o = new Uint8ClampedArray(W * H * 4);
    const Ll = Math.hypot(...lit.L), L = lit.L.map(v => v / Ll);
    const px = new Float32Array(this.w * this.h * 3);
    for (let k = 0; k < this.w * this.h; k++) {
      let f = [1, 1, 1];
      if (mode === 'lit' && !this.em[k]) {
        const d = Math.max(0, this.nrm[k * 3] * L[0] + this.nrm[k * 3 + 1] * L[1] + this.nrm[k * 3 + 2] * L[2]);
        f = lit.amb.map((a, c) => Math.round((a + d * lit.col[c]) * 6) / 6); // 6-step quantize like the renderer
      }
      for (let c = 0; c < 3; c++) px[k * 3 + c] = Math.min(1, this.alb[k * 3 + c] * f[c]) * 255;
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const k = ((y / scale) | 0) * this.w + ((x / scale) | 0), d = (y * W + x) * 4;
      o[d] = px[k * 3]; o[d + 1] = px[k * 3 + 1]; o[d + 2] = px[k * 3 + 2]; o[d + 3] = 255;
    }
    return { W, H, o };
  }
}

// ------------------------------------------------------------------ actors (replicates game.js drawMoru / drawEnemy)
function tailChain(dirS, fx) {
  // steady state of the follow-through chain from game.js (time frozen at 0.6s)
  const tail = []; for (let i = 0; i < 5; i++) tail.push({ x: 0, y: -6 });
  const back = dirS === 's' ? -Math.sign(fx) : 0;
  for (let it = 0; it < 60; it++) {
    let ax = (dirS === 's' ? back * 3 : dirS === 'f' ? 3 : -1), ay = -5;
    for (let i = 0; i < tail.length; i++) {
      const s = tail[i], sway = Math.sin(0.6 * 2.6 - i * 0.8) * (0.4 + i * 0.35);
      const tx = ax + (dirS === 's' ? back * 2.2 : dirS === 'f' ? 1.6 + sway * 0.5 : -sway * 0.6), ty = ay - 1.7 + (dirS === 's' ? sway * 0.3 : 0);
      const k = 0.5 - i * 0.06; s.x += (tx - s.x) * k; s.y += (ty - s.y) * k;
      const dx = s.x - ax, dy = s.y - ay, dl = Math.hypot(dx, dy); if (dl > 2.5) { s.x = ax + dx / dl * 2.5; s.y = ay + dy / dl * 2.5; }
      ax = s.x; ay = s.y;
    }
  }
  return tail;
}
function drawMoru(img, x, y, dir, opt = {}) {
  const flip = dir === 's' && opt.left; const w = opt.w || 0, bob = w % 2 === 1 ? -1 : 0;
  const ex = opt.atk ? (flip ? -3 : 3) : 0, ey = 0;
  const tail = () => tailChain(dir, flip ? -1 : 1).forEach((s, i, a) => img.quad(i === a.length - 1 ? 'moru_tailtip' : 'moru_tail', Math.round(s.x + x), Math.round(s.y + y)));
  const whisk = () => {
    const col = { r: 0.9, g: 0.9, b: 0.95 }, hy = y - 11 + bob, P = (a, b) => img.quad('px', a, b, col);
    if (dir === 'f') { P(x - 6, hy); P(x - 7, hy); P(x + 6, hy); P(x + 7, hy); P(x - 6, hy + 2); P(x + 6, hy + 2); }
    else if (dir === 's') { const sx = flip ? -1 : 1; P(x + sx * 6, hy + 1); P(x + sx * 7, hy + 1); P(x + sx * 6, hy + 3); P(x + sx * 7, hy + 3); }
  };
  if (dir === 'f') {
    tail();
    img.quad('moru_leg', x - 2, y + (w === 1 ? -1 : 0)); img.quad('moru_leg', x + 2, y + (w === 3 ? -1 : 0));
    img.quad('moru_body_f', x, y - 3 + bob);
    img.quad('moru_arm', x - 4, y - 8 + bob + (w === 3 ? -1 : 0));
    img.quad('moru_arm', x + 4 + ex, y - 8 + bob + (w === 1 ? -1 : 0) + ey);
    img.quad(opt.blink ? 'moru_head_fb' : 'moru_head_f', x, y - 8 + bob);
    whisk();
  } else if (dir === 'b') {
    img.quad('moru_arm', x - 4, y - 9 + bob + (w === 1 ? -1 : 0)); img.quad('moru_arm', x + 4, y - 9 + bob + (w === 3 ? -1 : 0));
    img.quad('moru_leg', x - 2, y + (w === 3 ? -1 : 0)); img.quad('moru_leg', x + 2, y + (w === 1 ? -1 : 0));
    img.quad('moru_body_b', x, y - 3 + bob);
    img.quad('moru_head_b', x, y - 8 + bob);
    tail();
  } else {
    const sx = flip ? -1 : 1, st = [2, 0, -2, 0][w];
    tail();
    img.quad('moru_arm', x - sx * 1, y - 8 + bob, { r: 0.75, g: 0.75, b: 0.8 });
    img.quad('moru_leg', x - sx * st * 0.5 - sx, y + (w === 3 ? -1 : 0), { r: 0.8, g: 0.8, b: 0.85 });
    img.quad('moru_leg', x + sx * st * 0.5 + sx, y + (w === 1 ? -1 : 0));
    img.quad('moru_body_s', x, y - 3 + bob, { flip });
    img.quad('moru_head_s', x + sx, y - 8 + bob, { flip });
    img.quad('moru_arm', x + sx * 2 + ex, y - 8 + bob + ey);
    whisk();
  }
}
function drawEnemy(img, type, x, y, opt = {}) {
  const o = { flip: !!opt.left }; if (opt.elite) Object.assign(o, { r: 1.15, g: 0.92, b: 0.85 });
  const sx = opt.left ? -1 : 1, t = opt.t || 0.3, wind = opt.state === 'windup', atk = opt.state === 'attack', stun = opt.state === 'stun';
  const Q = (n, X, Y, extra) => img.quad(n, X, Y, Object.assign({}, o, extra || {}));
  switch (type) {
    case 'rat': case 'brute': {
      const big = type === 'brute', cr = wind ? 1 : 0;
      for (let i = 0; i < 4; i++) Q('rat_tail', x - sx * ((big ? 10 : 6) + i * 2), y - 3 - i + Math.round(Math.sin(t * 4 + i)));
      (big ? [-6, -2, 3, 6] : [-3, -1, 2, 4]).forEach(l => Q('rat_leg', x + sx * l, y + 1));
      Q(big ? 'brute_body' : 'rat_body', x, y - 1 + cr);
      Q(big ? 'brute_head' : 'rat_head', x + sx * ((big ? 7 : 5) + (atk ? 2 : 0)), y - (big ? 6 : 3) + cr);
      break;
    }
    case 'slime': Q('slime_' + (opt.f || 0), x, y); break;
    case 'moth': { const hy = y - 10, fr = opt.f || 0; Q('moth_wing' + fr, x - 1, hy, { flip: true }); Q('moth_wing' + fr, x + 1, hy, { flip: false }); Q('moth_body', x, hy); break; }
    case 'golem': {
      const arm = wind ? -5 : atk ? 2 : 0;
      Q('golem_arm', x - 9, y - 11 + arm); Q('golem_arm', x + 9, y - 11 + arm);
      Q('golem_body', x, y); Q('golem_head', x, y - 12); img.quad('golem_flame' + (opt.f || 0), x, y - 21); break;
    }
    case 'shade': Q('shade_' + (opt.f || 0), x, y); break;
    case 'sentinel': Q(wind || atk ? 'book_1' : 'book_0', x, y - 10); break;
    case 'boss': {
      const hy = y - 18, spread = wind || atk, wg = spread ? 'owl_wing1' : 'owl_wing0';
      Q(wg, x - (spread ? 30 : 15), hy - 20, { flip: false }); Q(wg, x + (spread ? 30 : 15), hy - 20, { flip: true });
      Q('owl_body', x, hy); Q(stun ? 'owl_head_shut' : 'owl_head', x, hy - 20); break;
    }
  }
}

// ------------------------------------------------------------------ 1) raw atlas (cropped to used height)
let maxY = 0; for (const r of Object.values(A)) maxY = Math.max(maxY, r.y + r.h);
{
  const H = maxY + 2, o = new Uint8ClampedArray(At.W * H * 4);
  for (let i = 0; i < At.W * H; i++) { const a = At.albedo[i * 4 + 3]; const bg = ((i % At.W >> 3) + ((i / At.W | 0) >> 3)) & 1 ? 90 : 110; for (let c = 0; c < 3; c++) o[i * 4 + c] = a ? At.albedo[i * 4 + c] : bg; o[i * 4 + 3] = 255; }
  writePNG(OUT + 'atlas.png', At.W, H, o);
}

// ------------------------------------------------------------------ 2) contact sheet (6x)
const GREY = [0.36, 0.36, 0.38];
const items = [
  // [w, h, draw(img, cx, footY)]
  [22, 26, (m, x, y) => drawMoru(m, x, y, 'f')],
  [22, 26, (m, x, y) => drawMoru(m, x, y, 'f', { w: 1 })],
  [22, 26, (m, x, y) => drawMoru(m, x, y, 'b')],
  [22, 26, (m, x, y) => drawMoru(m, x, y, 's')],
  [22, 26, (m, x, y) => drawMoru(m, x, y, 's', { w: 1, atk: 1 })],
  [22, 26, (m, x, y) => drawMoru(m, x, y, 's', { left: 1, w: 2 })],
  [24, 26, (m, x, y) => m.quad('moru_roll0', x, y - 5)],
  [24, 26, (m, x, y) => m.quad('moru_down', x, y)],
  [30, 26, (m, x, y) => drawEnemy(m, 'rat', x, y)],
  [30, 26, (m, x, y) => drawEnemy(m, 'rat', x, y, { state: 'attack', left: 1 })],
  [44, 30, (m, x, y) => drawEnemy(m, 'brute', x, y, { elite: 1 })],
  [22, 26, (m, x, y) => drawEnemy(m, 'slime', x, y, { f: 0 })],
  [22, 26, (m, x, y) => drawEnemy(m, 'slime', x, y, { f: 1 })],
  [22, 26, (m, x, y) => drawEnemy(m, 'slime', x, y, { f: 2 })],
  [26, 26, (m, x, y) => drawEnemy(m, 'moth', x, y, { f: 0 })],
  [26, 26, (m, x, y) => drawEnemy(m, 'moth', x, y, { f: 1 })],
  [36, 34, (m, x, y) => drawEnemy(m, 'golem', x, y)],
  [36, 34, (m, x, y) => drawEnemy(m, 'golem', x, y, { state: 'windup', f: 1 })],
  [22, 26, (m, x, y) => drawEnemy(m, 'shade', x, y, { f: 0 })],
  [22, 26, (m, x, y) => drawEnemy(m, 'shade', x, y, { f: 1 })],
  [26, 26, (m, x, y) => drawEnemy(m, 'sentinel', x, y)],
  [26, 26, (m, x, y) => drawEnemy(m, 'sentinel', x, y, { state: 'windup' })],
  [86, 70, (m, x, y) => drawEnemy(m, 'boss', x, y)],
  [104, 70, (m, x, y) => drawEnemy(m, 'boss', x, y, { state: 'windup' })],
  [60, 70, (m, x, y) => drawEnemy(m, 'boss', x, y, { state: 'stun' })],
  [18, 18, (m, x, y) => m.quad('owl_small', x, y)],
  [18, 18, (m, x, y) => m.quad('moonbell', x, y)],
];
function sheet(mode) {
  const COLS_W = 170; const rows = []; let row = [], rw = 0;
  for (const it of items) { if (rw + it[0] + 2 > COLS_W) { rows.push(row); row = []; rw = 0; } row.push(it); rw += it[0] + 2; }
  rows.push(row);
  const H = rows.reduce((s, r) => s + Math.max(...r.map(i => i[1])) + 2, 2);
  const img = new Img(COLS_W, H, GREY);
  let yy = 2;
  for (const r of rows) {
    const rh = Math.max(...r.map(i => i[1])); let xx = 1;
    for (const [w, h, f] of r) { img.rectBg(xx, yy, w, rh, [0.4, 0.4, 0.42]); f(img, xx + (w >> 1), yy + rh - 3); xx += w + 2; }
    yy += rh + 2;
  }
  return img.out(6, mode);
}
{
  const a = sheet('albedo'), b = sheet('lit');
  writePNG(OUT + 'sheet.png', a.W, a.H, a.o); globalThis.__sheet = a;
  writePNG(OUT + 'sheet_lit.png', b.W, b.H, b.o);
}

// ------------------------------------------------------------------ 3) tiles sheet (4x): floors / walls / props per zone
{
  const T = 16, cols = 12, Z = 3, H = Z * (T * 2 + 4) + 2;
  const img = new Img(cols * (T + 1) + 1, H, GREY);
  for (let z = 0; z < Z; z++) {
    const y0 = 1 + z * (T * 2 + 4); const n = [`floor${z}_0`, `floor${z}_1`, `floor${z}_2`, `floor${z}_3`, `corr${z}`, `water${z}_0`, `wface${z}_0`, `wface${z}_1`, `wface${z}_2`, `wcap${z}`];
    n.forEach((k, i) => img.quad(k, 1 + i * (T + 1), y0));
    img.quad(`wlip${z}`, 1 + 9 * (T + 1), y0);
    img.quad(`pillar${z}`, 1 + 10 * (T + 1) + 8, y0 + 27);
    // a 6x1 strip of tiled floor using game.js variant pick so seams/tiling are visible
    for (let i = 0; i < 12; i++) { const h = (i * 7919 + z * 31) >>> 0; img.quad(`floor${z}_${h % 7 < 4 ? 0 : 1 + h % 3}`, 1 + i * T, y0 + T + 2); }
  }
  const o = img.out(4, 'lit');
  writePNG(OUT + 'tiles.png', o.W, o.H, o.o);
}

// ------------------------------------------------------------------ 4) in-context scene per zone (3x, lit)
{
  const T = 16, RW = 14, RH = 6;
  const img = new Img(RW * T, 3 * RH * T, [0, 0, 0]);
  const hsh = (x, y) => { let h = (x * 73856093) ^ (y * 19349663); h = Math.imul(h ^ (h >>> 13), 1274126177); return (h ^ (h >>> 16)) >>> 0; };
  const cast = [['rat', 'slime'], ['golem', 'moth', 'brute'], ['shade', 'sentinel', 'moth']];
  for (let z = 0; z < 3; z++) {
    const Y0 = z * RH * T;
    for (let ty = 0; ty < RH; ty++) for (let tx = 0; tx < RW; tx++) {
      const x = tx * T, y = Y0 + ty * T, h = hsh(tx, ty + z * 50);
      if (ty === 0) img.quad(`wcap${z}`, x, y);
      else if (ty === 1) img.quad(`wface${z}_${h % 5 < 3 ? 0 : 1 + h % 2}`, x, y);
      else img.quad(`floor${z}_${h % 7 < 4 ? 0 : 1 + h % 3}`, x, y);
    }
    if (z === 0) { img.quad('water0_0', 11 * T, Y0 + 4 * T); img.quad('water0_0', 12 * T, Y0 + 4 * T); img.quad('moss', 30, Y0 + 80); img.quad('crystal', 200, Y0 + 44); }
    if (z === 1) { img.quad('anvil', 205, Y0 + 50); img.quad('candlepile', 20, Y0 + 50); }
    if (z === 2) { img.quad('bookpile', 20, Y0 + 50); img.quad('candle', 205, Y0 + 46); }
    const fy = Y0 + RH * T - 12;
    img.quad('shadow', 26, fy, { shadow: 1 }); drawMoru(img, 26, fy, 's');
    img.quad('shadow', 48, fy, { shadow: 1 }); drawMoru(img, 48, fy, 'f');
    cast[z].forEach((e, i) => { img.quad(e === 'golem' || e === 'brute' ? 'shadowL' : 'shadow', 90 + i * 40, fy, { shadow: 1 }); drawEnemy(img, e, 90 + i * 40, fy, { left: 1, elite: e === 'brute' }); });
  }
  const o = img.out(3, 'lit', { amb: [0.45, 0.45, 0.5], L: [-0.4, -0.7, 0.8], col: [0.75, 0.72, 0.68] });
  writePNG(OUT + 'scene.png', o.W, o.H, o.o); globalThis.__scene = o;
}

// ------------------------------------------------------------------ 5) contact.png = sheet (albedo, 6x) | scene (lit, 3x)
{
  const a = globalThis.__sheet, b = globalThis.__scene, G = 8, W = a.W + G + b.W, H = Math.max(a.H, b.H);
  const o = new Uint8ClampedArray(W * H * 4).fill(40);
  for (let i = 3; i < o.length; i += 4) o[i] = 255;
  const put = (src, X) => { for (let y = 0; y < src.H; y++) o.set(src.o.subarray(y * src.W * 4, (y + 1) * src.W * 4), (y * W + X) * 4); };
  put(a, 0); put(b, a.W + G);
  writePNG(OUT + 'contact.png', W, H, o);
}
