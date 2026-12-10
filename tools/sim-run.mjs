// Headless full-run simulation: node tools/sim-run.mjs [seedCount=12]
// Loads the real game logic (palette, dungeon, data, game) with a stub renderer/UI and a bot that
// WALKS tile paths (BFS over the game's own collision, gates included) to every room in order,
// fights with the real attack/dodge/pulse input, picks rewards, takes the stairs, kills the boss and
// rings the bell. Verifies: map validity, reachability via actual movement, room lock/unlock,
// zone transitions, determinism of layouts + enemy spawns + reward offers for the same seed.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ctx = { console, performance, Math, Date, setTimeout: (f) => f(), clearTimeout() {}, Set, Map, JSON };
ctx.globalThis = ctx; ctx.window = undefined;
vm.createContext(ctx);
for (const f of ['palette.js', 'dungeon.js', 'data.js', 'audio.js', 'game.js']) vm.runInContext(fs.readFileSync(path.join(root, 'js', f), 'utf8'), ctx, { filename: f });
const WD = ctx.WD;
const TS = 16;

function makeGame(seed) {
  const R = { setOccupancy() {}, cam: [0, 0], VW: 384, VH: 216 };
  const g = new WD.Game(R);
  const picks = [];
  g.ui = {
    updateHud() {}, toast() {}, bossIntro() {}, showDeath() { g._dead = true; }, showVictory() { g._won = true; g.state = 'victory'; }, endingCutscene() { g._won = true; },
    zoneCard(z, cb) { cb(); }, fade(cb) { cb(); },
    showChoices(title, opts, cb) { picks.push(opts.map(o => o.title).join('|')); cb(0); },
  };
  g.newRun(seed); g.state = 'play';
  g.hits = [0, 0, 0]; const hp0 = g.hurtPlayer.bind(g); g.hurtPlayer = (...a) => { const p = g.player; if (p.roll.t <= 0 && g.time - (g._lastHit || -9) > 0.9) { g._lastHit = g.time; g.hits[g.zoneIndex]++; } return hp0(...a); };
  g.dev.god = true; // bot skill is not under test; traversal + systems are
  return { g, picks };
}

function bfsPath(g, tx, ty) {
  const W = g.W, H = g.H, p = g.player; const sx = Math.floor(p.x / TS), sy = Math.floor(p.y / TS);
  const ex = g.Z.rooms.find(r => r.stairs); const stairs = ex && !(ex.stairs.x === tx && ex.stairs.y === ty) ? ex.stairs : null;
  const prev = new Int32Array(W * H).fill(-1); const q = [sy * W + sx]; prev[sy * W + sx] = sy * W + sx;
  for (let h = 0; h < q.length; h++) {
    const i = q[h]; if (i === ty * W + tx) break; const x = i % W, y = (i / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue; const j = ny * W + nx;
      if (prev[j] !== -1 || g.blocked(nx, ny, false)) continue;
      if (stairs && nx === stairs.x && ny === stairs.y) continue; // don't descend by accident
      prev[j] = i; q.push(j);
    }
  }
  if (prev[ty * W + tx] === -1) return null;
  const out = []; let c = ty * W + tx; while (c !== sy * W + sx) { out.push(c); c = prev[c]; } return out.reverse();
}
function key(g, code, on) { g.input.keys[code] = on; }
function steerTo(g, x, y) {
  const p = g.player, dx = x - p.x, dy = y - p.y;
  key(g, 'KeyD', dx > 1.5); key(g, 'KeyA', dx < -1.5); key(g, 'KeyS', dy > 1.5); key(g, 'KeyW', dy < -1.5);
}
function release(g) { ['KeyA', 'KeyD', 'KeyW', 'KeyS'].forEach(k => key(g, k, false)); }

function fightTick(g, t) {
  const p = g.player; const es = g.entities.filter(e => !e.dead && e.state !== 'spawn');
  if (!es.length) return false;
  es.sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
  const e = es[0], d = Math.hypot(e.x - p.x, e.y - p.y);
  if (d > 16) {
    const path = bfsPath(g, Math.floor(e.x / TS), Math.floor(e.y / TS));
    if (path && path.length > 1) { const c = path[1]; steerTo(g, (c % g.W + 0.5) * TS, ((c / g.W) | 0) * TS + 8); } else steerTo(g, e.x, e.y);
  } else release(g);
  if (d < 34 && t % 6 === 0) { p.aimx = (e.x - p.x) / (d || 1); p.aimy = (e.y - p.y) / (d || 1); g.input.mouse.moved = 0; g.input.pressed.KeyJ = true; }
  if (es.some(o => o.state === 'windup') && p.pulse.cd <= 0) g.input.pressed.KeyL = true;
  return true;
}

function walkTo(g, tx, ty, maxTicks, report) {
  const z0 = g.zoneIndex;
  for (let t = 0; t < maxTicks; t++) {
    if (g.zoneIndex !== z0) { release(g); return 'zone-advanced'; }
    if (g.state === 'reward') continue;
    if (g.state !== 'play') return 'state:' + g.state;
    if (fightTick(g, t)) { g.update(); continue; }
    if (g.rooms.some(r => r.active)) { release(g); g.update(); continue; } // enemies still materialising
    // collect pickups in the current room first
    const pk = g.pickups.find(k => (k.kind === 'reward' || g.player.hp < g.player.maxHp) && Math.hypot(k.x - g.player.x, k.y - g.player.y) < 200);
    const gx = pk ? Math.floor(pk.x / TS) : tx, gy = pk ? Math.floor(pk.y / TS) : ty;
    const path = bfsPath(g, gx, gy);
    if (!path) { report.unreachable = (report.unreachable || 0) + 1; if (process.env.SIMDEBUG) { const p = g.player; console.log('NOPATH', 'z' + g.zoneIndex, 'g1', g.gate.filter(v => v === 1).length, 'g2', g.gate.filter(v => v === 2).length, 'curTile', g.Z.roomId[Math.floor(g.player.y/16)*g.W+Math.floor(g.player.x/16)], (p.x / 16).toFixed(1), (p.y / 16).toFixed(1), '->', gx, gy, 'room', g.curRoom, 'active', g.rooms.map((r, i) => r.active ? i : -1).filter(i => i >= 0), 'ents', g.entities.filter(e => !e.dead).map(e => e.type + ':' + e.state + '@' + (e.x / 16).toFixed(1) + ',' + (e.y / 16).toFixed(1) + ' tile' + g.tileAt(Math.floor(e.x / 16), Math.floor(e.y / 16))).join(' '), 'fx', g.fx.map(f => f.kind).join(','), 'gatesNear', (() => { const o = []; for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) { const X = Math.floor(p.x / 16) + x, Y = Math.floor(p.y / 16) + y; if (g.inb(X, Y) && g.gate[Y * g.W + X]) o.push(X + ',' + Y + ':' + g.gate[Y * g.W + X]); } return o.join(' '); })(), 'tilesAround', [-1, 0, 1].map(y => [-1, 0, 1].map(x => g.tileAt(Math.floor(p.x / 16) + x, Math.floor(p.y / 16) + y)).join('')).join('/')); } return 'nopath'; }
    if (path.length <= 1 && !pk) { release(g); return 'ok'; }
    const c = path[Math.min(1, path.length - 1)];
    steerTo(g, (c % g.W + 0.5) * TS, ((c / g.W) | 0) * TS + 8);
    g.update();
  }
  if (process.env.SIMDEBUG) { const p = g.player; console.log('TIMEOUT', (p.x / 16).toFixed(2), (p.y / 16).toFixed(2), '->', tx, ty, g.state, 'room', g.curRoom, 'ents', g.entities.filter(e => !e.dead).map(e => e.type + ':' + e.state + '@' + (e.x / 16).toFixed(1) + ',' + (e.y / 16).toFixed(1)).join(' '), 'pk', g.pickups.map(k => k.kind + '@' + (k.x / 16).toFixed(1) + ',' + (k.y / 16).toFixed(1)).join(' ')); }
  release(g); return 'timeout';
}

const N = Number(process.argv[2] || 12);
const seeds = []; for (let i = 1; i <= N; i++) seeds.push(i % 3 === 0 ? `cat-${i}` : i * 7919);
let fails = 0; const t0 = Date.now();
for (const seed of seeds) {
  const rep = { seed, zones: [] };
  const { g, picks } = makeGame(seed);
  // determinism probe: fresh game same seed -> identical zone 0 tiles, spawns, reward offers
  const { g: g2 } = makeGame(seed);
  const same = Buffer.from(g.Z.tiles).equals(Buffer.from(g2.Z.tiles)) && JSON.stringify(g.Z.rooms.map(r => r.spawns)) === JSON.stringify(g2.Z.rooms.map(r => r.spawns))
    && JSON.stringify(g.Z.rooms.map(r => g.rewardChoices(r, false).map(u => u.id))) === JSON.stringify(g2.Z.rooms.map(r => g2.rewardChoices(r, false).map(u => u.id)));
  rep.deterministic = same;
  let ok = same;
  for (let z = 0; z < 3; z++) {
    const Z = g.Z, zr = { zone: z, rooms: Z.rooms.length, valid: Z.valid, visited: 0, cleared: 0, results: {} };
    // visit rooms nearest-first (BFS order), exit/boss last
    const order = Z.rooms.filter(r => r.role !== 'start' && r.role !== 'exit' && r.role !== 'boss');
    const last = Z.rooms.find(r => r.role === 'exit' || r.role === 'boss');
    const todo = order.slice();
    while (todo.length) {
      todo.sort((a, b) => { const pa = bfsPath(g, a.cx, a.cy), pb = bfsPath(g, b.cx, b.cy); return (pa ? pa.length : 1e9) - (pb ? pb.length : 1e9); });
      const r = todo.shift();
      const [fx, fy] = g.nearestFloor((r.cx + 0.5) * TS, (r.cy + 0.5) * TS, r.id); r.cx2 = Math.floor(fx / TS); r.cy2 = Math.floor(fy / TS);
      const res = walkTo(g, r.cx2, r.cy2, 60 * 120, zr);
      zr.results[res] = (zr.results[res] || 0) + 1;
      // wait for room resolution (fight)
      for (let t = 0; t < 60 * 60 && !g.rooms[r.id].cleared; t++) { if (!fightTick(g, t)) steerTo(g, (r.cx + 0.5) * TS, (r.cy + 0.5) * TS); g.update(); }
      walkTo(g, r.cx2, r.cy2, 600, zr);
      if (g.rooms[r.id].visited) zr.visited++;
    }
    // final room
    const before = g.zoneIndex, rooms0 = g.rooms;
    const sc = () => { zr.cleared = rooms0.filter(r => r.cleared).length; zr.shortcutsOpened = g.shortcuts.filter(s => s.open).length + '/' + g.shortcuts.length; };
    sc();
    const lf = g.nearestFloor((last.cx + 0.5) * TS, (last.cy - 1.5) * TS, last.id).map(v => Math.floor(v / TS));
    const res = walkTo(g, lf[0], lf[1], 60 * 120, zr);
    zr.results['final:' + res] = 1;
    for (let t = 0; t < 60 * 240 && !rooms0[last.id].cleared && !g.bell; t++) { if (!fightTick(g, t)) steerTo(g, (last.cx + 0.5) * TS, (last.cy - 1.5) * TS); g.update(); }
    if (g.zoneIndex === before) { const k = g.pickups.find(q => q.kind === 'reward'); if (k) walkTo(g, Math.floor(k.x / TS), Math.floor(k.y / TS), 600, zr); sc(); } // grab the guardian's reward orb
    zr.cleared = rooms0.filter(r => r.cleared).length; zr.visited += 1;
    rep.zones.push(zr);
    if (z < 2) {
      const st = last.stairs;
      if (g.zoneIndex === before) walkTo(g, st.x, st.y, 60 * 30, zr);
      for (let t = 0; t < 30 && g.zoneIndex === before; t++) { steerTo(g, (st.x + 0.5) * TS, (st.y + 0.5) * TS); g.update(); }
      if (g.zoneIndex !== before + 1) { ok = false; zr.transition = 'FAILED'; break; }
      zr.transition = 'ok';
    } else {
      if (!g.bell) { ok = false; zr.boss = 'NOT KILLED'; break; }
      walkTo(g, Math.floor(g.bell.x / TS), Math.floor(g.bell.y / TS), 600, zr);
      for (let t = 0; t < 30 && !g.bell.rung; t++) { steerTo(g, g.bell.x, g.bell.y); g.update(); }
      zr.boss = g.bell.rung ? 'bell rung' : 'bell not reached';
      if (!g.bell.rung) ok = false;
    }
    if (zr.cleared < zr.rooms) ok = false;
    if (zr.unreachable) ok = false;
    delete zr.results;
  }
  rep.time = g.stats.time.toFixed(0) + 's'; rep.kills = g.stats.kills; rep.picks = picks.length; rep.upgrades = Object.keys(g.player.up).length;
  rep.hitsTakenPerZone = g.hits; rep.ok = ok; if (!ok) fails++;
  console.log(JSON.stringify(rep));
}
console.log(`\n${seeds.length - fails}/${seeds.length} full runs completed (${((Date.now() - t0) / 1000).toFixed(1)}s wall)`);
process.exit(fails ? 1 : 0);
