// Verifies js/dungeon.js: node tools/verify-dungeon.mjs [seedCount]
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, '..', 'js', 'dungeon.js'), 'utf8');
if (/\bMath\.random\b/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''))) {
  console.error('FAIL: Math.random used in dungeon.js'); process.exit(1);
}
vm.runInThisContext(src, { filename: 'dungeon.js' });
const D = globalThis.WD.Dungeon;
const T = D.TILE;
const SEEDS = Number(process.argv[2] || 300);

const extraSeeds = ['whisker', 'depths', 'catnip', 'moonlit-library', 'forge', 'A', '', 'seed-42', 0, 4294967295, 2147483648];
const seeds = [];
for (let s = 1; s <= SEEDS; s++) seeds.push(s);
for (const s of extraSeeds) seeds.push(typeof s === 'string' ? D.hashSeed(s) : s);

let failures = 0;
const fail = (msg) => { failures++; if (failures <= 40) console.log('FAIL', msg); };

function serialize(z) {
  return JSON.stringify({ rooms: z.rooms, edges: z.edges, start: z.start, exit: z.exit, cl: z.corridorLights, W: z.W, H: z.H });
}

function checkZone(z, seed, zi) {
  const tag = `zone ${zi} seed ${seed}`;
  if (!z.valid || !z.report.ok) { fail(`${tag}: invalid ${JSON.stringify(z.report)}`); return; }
  const roles = {};
  for (const r of z.rooms) roles[r.role] = (roles[r.role] || 0) + 1;
  const NZ = D.ZONE_CFG.length;
  const need = zi === NZ - 1 ? 'boss' : 'exit';
  if (roles.start !== 1) fail(`${tag}: start count ${roles.start}`);
  if (roles[need] !== 1) fail(`${tag}: ${need} count ${roles[need]}`);
  if ((roles.combat || 0) < 4) fail(`${tag}: combat ${roles.combat}`);
  if (!roles.elite || roles.elite > 2) fail(`${tag}: elite ${roles.elite}`);
  if (!roles.treasure || roles.treasure > 2) fail(`${tag}: treasure ${roles.treasure}`);
  if (roles.heal !== 1) fail(`${tag}: heal ${roles.heal}`);
  if (roles.shop !== 1) fail(`${tag}: shop ${roles.shop}`);
  if ((roles.secret || 0) !== (z.secretWall ? 1 : 0)) fail(`${tag}: secret mismatch`);
  if (z.W > 180 || z.H > 180) fail(`${tag}: size ${z.W}x${z.H}`);
  const shortcuts = z.edges.filter(e => e.kind === 'shortcut');
  if (shortcuts.length > 2) fail(`${tag}: shortcuts ${shortcuts.length}`);
  const startId = z.rooms.find(r => r.role === 'start').id;
  for (const e of z.edges) {
    if (e.kind === 'shortcut') continue;
    const other = e.a === startId ? e.b : e.b === startId ? e.a : -1;
    if (other >= 0 && z.rooms[other].role === 'elite') fail(`${tag}: elite adjacent to start`);
  }
  for (const r of z.rooms) {
    if (r.role === 'elite' && !r.critical) fail(`${tag}: elite off path`);
    if ((r.role === 'treasure' || r.role === 'heal') && r.critical) fail(`${tag}: ${r.role} on path`);
    if (['start', 'heal', 'boss', 'exit', 'shop', 'secret'].includes(r.role) && r.traps.length) fail(`${tag}: traps in ${r.role}`);
    if (r.role === 'treasure' && (r.traps.length < 3 || r.traps.length > 5)) fail(`${tag}: treasure traps ${r.traps.length}`);
    if (r.role === 'secret') continue;
    if (r.props.length < 2 || r.props.length > 6) fail(`${tag}: room ${r.id} props ${r.props.length}`);
    if (r.lights.length < 2) fail(`${tag}: room ${r.id} lights ${r.lights.length}`);
    if (r.role === 'combat' && r.spawns.length !== (r.difficulty < 0.4 ? 1 : 2)) fail(`${tag}: combat waves`);
    if (r.role === 'elite' && !(r.spawns.length === 1 && r.spawns[0].some(s => s.elite))) fail(`${tag}: elite wave`);
    if (r.role === 'exit' && !r.stairs) fail(`${tag}: no stairs`);
    for (const tr of r.traps) {
      for (const d of r.doors) if (Math.max(Math.abs(d.x - tr.x), Math.abs(d.y - tr.y)) <= 2) fail(`${tag}: trap near door`);
    }
    for (const w of r.spawns) for (const s of w) {
      if (s.type === 'boss') continue;
      let md = Infinity;
      for (const d of r.doors) md = Math.min(md, Math.max(Math.abs(d.x - s.x), Math.abs(d.y - s.y)));
      spawnDoorMin = Math.min(spawnDoorMin, md);
      if (md < 4) spawnRelaxed++;
    }
  }
  const t = z.tiles[z.exit.y * z.W + z.exit.x];
  if (t !== T.FLOOR) fail(`${tag}: exit tile ${t}`);
  for (const k in roles) roleTotals[zi][k] = (roleTotals[zi][k] || 0) + roles[k];
  shortTotals[zi] += shortcuts.length;
}

let spawnDoorMin = Infinity, spawnRelaxed = 0;
const roleTotals = D.ZONE_CFG.map(() => ({})), shortTotals = D.ZONE_CFG.map(() => 0);
const t0 = performance.now();
for (let zi = 0; zi < D.ZONE_CFG.length; zi++) {
  // warm-up
  for (let w = 0; w < 5; w++) D.generate(9999 + w, zi);
  const hist = {}, fails = {};
  let minW = Infinity, maxW = 0, minH = Infinity, maxH = 0, sumMs = 0, maxMs = 0, n = 0;
  for (const seed of seeds) {
    const a = performance.now();
    const z = D.generate(seed, zi);
    const ms = performance.now() - a;
    sumMs += ms; maxMs = Math.max(maxMs, ms); n++;
    hist[z.attempts] = (hist[z.attempts] || 0) + 1;
    for (const f of z.report.failures || []) fails[f] = (fails[f] || 0) + 1;
    minW = Math.min(minW, z.W); maxW = Math.max(maxW, z.W); minH = Math.min(minH, z.H); maxH = Math.max(maxH, z.H);
    checkZone(z, seed, zi);
    const z2 = D.generate(seed, zi);
    if (Buffer.compare(Buffer.from(z.tiles), Buffer.from(z2.tiles)) !== 0 || serialize(z) !== serialize(z2)) fail(`zone ${zi} seed ${seed}: nondeterministic`);
  }
  console.log(`zone ${zi}: ${n} seeds | attempts ${JSON.stringify(hist)} | retry reasons ${JSON.stringify(fails)} | W ${minW}-${maxW} H ${minH}-${maxH} | avg ${(sumMs / n).toFixed(2)}ms max ${maxMs.toFixed(2)}ms`);
  const avg = {};
  for (const k in roleTotals[zi]) avg[k] = (roleTotals[zi][k] / n).toFixed(2);
  console.log(`   avg roles ${JSON.stringify(avg)} | avg shortcuts ${(shortTotals[zi] / n).toFixed(2)}`);
  if (sumMs / n > 30) fail(`zone ${zi}: avg time ${(sumMs / n).toFixed(1)}ms > 30ms`);
}
console.log(`spawn min door distance ${spawnDoorMin}, spawns closer than 4 to a door: ${spawnRelaxed}`);
// zone seeds must differ
if (serialize(D.generate(1, 0)) === serialize(D.generate(2, 0))) fail('seed 1 and 2 identical');

function ascii(z) {
  const W = z.W, H = z.H, g = [];
  const ch = { [T.VOID]: ' ', [T.FLOOR]: '.', [T.WALL]: '#', [T.PILLAR]: 'o', [T.WATER]: '~', [T.CORRIDOR]: ',' };
  for (let y = 0; y < H; y++) { const row = []; for (let x = 0; x < W; x++) row.push(ch[z.tiles[y * W + x]]); g.push(row); }
  for (const e of z.edges) if (e.gate) for (const [x, y] of e.gate) g[y][x] = '+';
  const mark = { start: 'S', exit: 'E', boss: 'E', treasure: 'T', heal: 'H', elite: 'X', shop: '$', secret: '?' };
  if (z.secretWall) for (const [x, y] of z.secretWall.cells) g[y][x] = '%';
  for (const r of z.rooms) {
    for (const tr of r.traps) g[tr.y][tr.x] = '^';
    if (mark[r.role]) g[r.cy][r.cx] = mark[r.role];
  }
  return g.map(r => r.join('').replace(/\s+$/, '')).join('\n');
}
for (let zi = 0; zi < D.ZONE_CFG.length; zi++) {
  const z = D.generate(1, zi);
  console.log(`\n=== seed 1 zone ${zi} (${z.W}x${z.H}, attempts ${z.attempts}) ===`);
  console.log(ascii(z));
}
console.log(`\ntotal ${(performance.now() - t0).toFixed(0)}ms, failures: ${failures}`);
process.exit(failures ? 1 : 0);
