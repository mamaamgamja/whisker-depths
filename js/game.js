// Core game: run state, fixed-step simulation, player, AI, combat, rooms, traps, boss, drawing.
(function (root) {
  const WD = (root.WD = root.WD || {});
  const TS = 16, DT = 1 / 60;
  const T = { VOID: 0, FLOOR: 1, WALL: 2, PILLAR: 3, WATER: 4, CORRIDOR: 5 };
  const TAU = Math.PI * 2;

  // ---------------------------------------------------------------- helpers
  function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function mix32(a, b) { let h = (a ^ Math.imul(b + 0x9e3779b9, 0x85ebca6b)) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x7feb352d); h = Math.imul(h ^ (h >>> 15), 0x846ca68b); return (h ^ (h >>> 16)) >>> 0; }
  function seedFromString(s) {
    s = String(s).trim(); if (/^\d+$/.test(s)) return Number(s) >>> 0;
    let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0;
  }
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const len = (x, y) => Math.hypot(x, y);
  const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; };
  function inSector(px, py, cx, cy, r, dir, half) { const dx = px - cx, dy = py - cy, d = len(dx, dy); if (d > r) return false; if (half >= Math.PI) return true; return d < 4 || Math.abs(angDiff(Math.atan2(dy, dx), dir)) <= half; }
  function inLine(px, py, ox, oy, dir, L, hw) { const dx = px - ox, dy = py - oy, c = Math.cos(dir), s = Math.sin(dir); const qx = dx * c + dy * s, qy = -dx * s + dy * c; return qx >= -hw && qx <= L && Math.abs(qy) <= hw; }

  class Game {
    constructor(R) {
      this.R = R; this.A = WD.Audio; this.ui = null;
      this.state = 'boot'; this.time = 0; this.tick = 0;
      this.dev = { hitbox: false, graph: false, anim: false, god: false, showTraps: false, oneHit: false };
      this.input = { keys: {}, pressed: {}, mouse: { x: 0, y: 0, down: false, rdown: false, moved: 0 } };
      this.camX = 0; this.camY = 0; this.pcamX = 0; this.pcamY = 0; this.shake = 0; this.hitstop = 0; this.flash = 0; this.flashCol = [1, 1, 1];
      this.stats = { rooms: 0, kills: 0, time: 0 };
      this.mapBig = false;
    }

    // ================================================================ run / zone
    newRun(seedStr) {
      this.seedStr = String(seedStr); this.seed = seedFromString(seedStr);
      this.player = this.makePlayer();
      this.stats = { rooms: 0, kills: 0, time: 0, deaths: 0 };
      this.loadZone(0);
      this.state = 'zonecard';
      this.ui && this.ui.zoneCard(0, () => { this.state = 'play'; });
      this.A.setMusic('zone', 0);
    }
    makePlayer() {
      return {
        x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, r: 5, fx: 0, fy: 1, aimx: 0, aimy: 1,
        hp: 5, maxHp: 5, up: {}, inv: 0, hurtT: 0, dead: false, deadT: 0, revived: false,
        shards: 0, shardsTotal: 0,
        atk: { cd: 0, combo: 0, window: 0, t: 9, hitAt: -1, dir: 0, lunge: 0 },
        roll: { t: 0, charges: 1, regen: 0, dx: 0, dy: 1, recent: 0, perfectUsed: false, trail: 0 },
        pulse: { cd: 0, t: 9, r: 0, parried: false }, critT: 0, huntT: 0,
        walkT: 0, moving: false, blinkT: 2, whisker: 0, senseCd: 0, idleT: 0,
        tail: [], anim: 'idle', slowT: 0,
      };
    }
    lvl(id) { return this.player.up[id] || 0; }
    loadZone(z) {
      this.zoneIndex = z;
      const zs = mix32(this.seed, 1000 + z);
      const t0 = performance.now();
      let Z = WD.Dungeon.generate(zs, z);
      for (let k = 1; (!Z.valid || !Z.rooms.length) && k < 6; k++) Z = WD.Dungeon.generate(mix32(zs, k), z);
      this.genMs = performance.now() - t0;
      this.Z = Z; this.theme = WD.ZONES[z];
      this.rng = mulberry32(mix32(zs, 0xabc));
      this.fxr = mulberry32(mix32(zs, 0xf00));
      const W = Z.W, H = Z.H; this.W = W; this.H = H;
      this.gate = new Uint8Array(W * H); // 1 = closed room door, 2 = closed shortcut
      // occupancy for light shadows (walls, pillars, void)
      const occ = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) { const t = Z.tiles[i]; occ[i] = (t === T.WALL || t === T.PILLAR || t === T.VOID) ? 255 : 0; }
      this.occ = occ;
      this.buildSecret(Z);
      this.R.setOccupancy(W, H, occ);
      // per-room runtime state
      this.rooms = Z.rooms.map(r => ({ def: r, cleared: !(r.spawns && r.spawns.length) || r.role === 'start' || r.role === 'treasure' || r.role === 'heal', active: false, wave: -1, visited: false, seen: false, rewardTaken: false, chestOpen: false, bowlUsed: false }));
      this.rooms.forEach(rs => { if (rs.def.role === 'start') rs.visited = rs.seen = true; });
      // shortcut gates
      this.shortcuts = Z.edges.filter(e => e.kind === 'shortcut' && e.gate && e.gate.length).map(e => ({ e, open: false }));
      this.shortcuts.forEach(s => s.e.gate.forEach(([x, y]) => this.gate[y * W + x] = 2));
      this.rooms.forEach((rs, i) => { if (rs.visited && rs.cleared) this.shortcuts.forEach(s => { if (s.e.gateRoom === i) { s.open = true; s.e.gate.forEach(([x, y]) => this.gate[y * W + x] = 0); } }); });
      // traps
      this.traps = [];
      Z.rooms.forEach(r => (r.traps || []).forEach(t => this.traps.push({ type: t.type, tx: t.x, ty: t.y, x: (t.x + 0.5) * TS, y: (t.y + 0.5) * TS, hidden: !!t.hidden, state: 'idle', t: 0, cd: 0, room: r.id, phase: (mix32(t.x * 31 + t.y, zs) % 1000) / 1000 * 3.4 })));
      // lights
      this.lightsStatic = [];
      const addL = (L, dim) => {
        const c = L.color || [1, 1, 1], k = (L.intensity || 1) * (dim || 1);
        const kind = L.kind || 'lamp';
        const z2 = kind === 'torch' ? 34 : kind === 'moonwindow' || kind === 'frostlamp' ? 40 : kind === 'candle' ? 18 : 26;
        this.lightsStatic.push({ x: L.x * TS, y: L.y * TS, z: z2, r: (L.radius || 6) * TS, col: [c[0] * k, c[1] * k, c[2] * k], base: [c[0] * k, c[1] * k, c[2] * k], kind, flick: kind === 'torch' || kind === 'candle', room: L.room });
      };
      Z.rooms.forEach(r => (r.lights || []).forEach(L => addL(Object.assign({ room: r.id }, L))));
      (Z.corridorLights || []).forEach(L => addL(L, 0.8));
      Z.rooms.forEach(r => { if (r.role === 'shop') addL({ x: r.cx + 0.5, y: r.cy + 0.9, color: [1, 0.76, 0.45], radius: 7, intensity: 0.95, kind: 'corridor', room: r.id }); if (r.role === 'secret') addL({ x: r.cx + 0.5, y: r.cy + 0.5, color: [0.85, 0.65, 1], radius: 5.5, intensity: 0.9, kind: 'corridor', room: r.id }); });
      this.entities = []; this.projs = []; this.parts = []; this.fx = []; this.clouds = []; this.pickups = []; this.texts = [];
      this.clones = []; this.boss = null; this.bell = null; this.darkness = 0; this.pulseGlow = 0;
      // place player
      const p = this.player;
      p.x = p.px = (Z.start.x + 0.5) * TS; p.y = p.py = (Z.start.y + 0.5) * TS + 6;
      p.tail = []; for (let i = 0; i < 5; i++) p.tail.push({ x: p.x, y: p.y - 6 });
      this.camX = this.pcamX = p.x; this.camY = this.pcamY = p.y;
      this.flow = new Int16Array(W * H); this.flowTick = -99;
      this.curRoom = -1;
      if (z > 0) p.hp = Math.min(p.maxHp, p.hp + 1);
      this.ui && this.ui.updateHud();
    }

    // Secret room: until the cracked wall falls, the room is drawn as solid wall/void and its lights stay off.
    buildSecret(Z) {
      const W = this.W, H = this.H; this.secret = null; this.hide = new Uint8Array(W * H);
      const s = Z.secretWall; if (!s) return;
      const S = Z.rooms[s.room]; const isCrack = i => s.cells.some(([x, y]) => y * W + x === i);
      s.cells.forEach(([x, y]) => { const i = y * W + x; this.gate[i] = 3; this.hide[i] = 2; this.occ[i] = 255; }); // 2 = drawn as wall
      for (let y = S.y - 1; y <= S.y + S.h; y++) for (let x = S.x - 1; x <= S.x + S.w; x++) {
        const i = y * W + x; if (isCrack(i)) continue;
        let seen = false; // a shared wall cell stays visible from the host side
        if (Z.roomId[i] !== s.room) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = i + dy * W + dx; if (this.walkable(x + dx, y + dy) && Z.roomId[j] !== s.room && !isCrack(j)) seen = true; }
        if (!seen) this.hide[i] = 1; // 1 = drawn as void
      }
      const c = s.cells, cx = (c[0][0] + c[1][0] + 1) * 8, cy = (c[0][1] + c[1][1] + 1) * 8;
      this.secret = { room: s.room, host: s.host, cells: c, x: cx, y: cy, open: false };
    }
    openSecret() {
      const s = this.secret; if (!s || s.open) return; s.open = true;
      s.cells.forEach(([x, y]) => { const i = y * this.W + x; this.gate[i] = 0; this.occ[i] = 0; this.burst((x + 0.5) * TS, (y + 0.5) * TS, [0.75, 0.68, 0.6], 14); });
      this.hide.fill(0); this.R.setOccupancy(this.W, this.H, this.occ); this.rooms[s.room].seen = true; this.flowTick = -99;
      this.shake = 6; this.A.sfx('crumble'); this.toast('벽이 무너졌다 — 비밀 방 발견!');
    }
    // tile as the player should SEE it (hidden secret room reads as wall/void)
    lookAt(tx, ty) { if (this.inb(tx, ty)) { const h = this.hide[ty * this.W + tx]; if (h === 1) return T.VOID; if (h === 2) return T.WALL; } return this.tileAt(tx, ty); }
    lookWalk(tx, ty) { const t = this.lookAt(tx, ty); return t === T.FLOOR || t === T.WATER || t === T.CORRIDOR; }

    // ================================================================ tiles / collision
    tileAt(tx, ty) { if (tx < 0 || ty < 0 || tx >= this.W || ty >= this.H) return T.VOID; return this.Z.tiles[ty * this.W + tx]; }
    walkable(tx, ty) { const t = this.tileAt(tx, ty); return t === T.FLOOR || t === T.WATER || t === T.CORRIDOR; }
    blocked(tx, ty, fly) {
      if (tx < 0 || ty < 0 || tx >= this.W || ty >= this.H) return true;
      if (this.gate[ty * this.W + tx]) return true;
      const t = this.Z.tiles[ty * this.W + tx];
      if (t === T.WALL || t === T.VOID) return true;
      if (t === T.PILLAR) return !fly;
      return false;
    }
    moveEnt(e, dx, dy) {
      const r = e.r, hy = r * 0.7; let hit = false;
      if (dx) {
        e.x += dx;
        const ty0 = Math.floor((e.y - hy) / TS), ty1 = Math.floor((e.y + hy) / TS);
        const tx = Math.floor((e.x + (dx > 0 ? r : -r)) / TS);
        for (let ty = ty0; ty <= ty1; ty++) if (this.blocked(tx, ty, e.fly)) { e.x = dx > 0 ? tx * TS - r - 0.01 : (tx + 1) * TS + r + 0.01; hit = true; break; }
      }
      if (dy) {
        e.y += dy;
        const tx0 = Math.floor((e.x - r) / TS), tx1 = Math.floor((e.x + r) / TS);
        const ty = Math.floor((e.y + (dy > 0 ? hy : -hy)) / TS);
        for (let tx = tx0; tx <= tx1; tx++) if (this.blocked(tx, ty, e.fly)) { e.y = dy > 0 ? ty * TS - hy - 0.01 : (ty + 1) * TS + hy + 0.01; hit = true; break; }
      }
      return hit;
    }
    roomAtPx(x, y) { const tx = Math.floor(x / TS), ty = Math.floor(y / TS); if (tx < 0 || ty < 0 || tx >= this.W || ty >= this.H) return -1; return this.Z.roomId[ty * this.W + tx]; }
    raycastLen(x, y, dir, max) { const c = Math.cos(dir), s = Math.sin(dir); for (let d = 0; d < max; d += 4) { if (this.blocked(Math.floor((x + c * d) / TS), Math.floor((y + s * d) / TS), true)) return Math.max(0, d - 8); } return max; }

    computeFlow() {
      const W = this.W, H = this.H, f = this.flow; f.fill(32767);
      const p = this.player; const sx = Math.floor(p.x / TS), sy = Math.floor(p.y / TS);
      const q = new Int32Array(W * H); let qh = 0, qt = 0;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
      f[sy * W + sx] = 0; q[qt++] = sy * W + sx;
      while (qh < qt) {
        const i = q[qh++], x = i % W, y = (i / W) | 0, d = f[i];
        if (d > 40) continue;
        const nb = [i - 1, i + 1, i - W, i + W], ok = [x > 0, x < W - 1, y > 0, y < H - 1];
        for (let k = 0; k < 4; k++) { if (!ok[k]) continue; const j = nb[k]; if (f[j] !== 32767) continue; const jx = j % W, jy = (j / W) | 0; if (this.blocked(jx, jy, false)) continue; f[j] = d + 1; q[qt++] = j; }
      }
    }
    flowDir(e) {
      const W = this.W, tx = Math.floor(e.x / TS), ty = Math.floor(e.y / TS);
      const here = this.flow[ty * W + tx]; let best = here, bx = 0, by = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nx = tx + dx, ny = ty + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= this.H) continue;
        if (dx && dy && (this.blocked(tx + dx, ty, false) || this.blocked(tx, ty + dy, false))) continue;
        const v = this.flow[ny * W + nx]; if (v < best) { best = v; bx = (nx + 0.5) * TS - e.x; by = (ny + 0.5) * TS - e.y; }
      }
      if (best >= here) return null; const L = len(bx, by) || 1; return [bx / L, by / L];
    }

    // ================================================================ update
    update() {
      this.time += DT; this.tick++;
      const st = this.state;
      if (st === 'title') { this.updateTitle(); return; }
      if (st !== 'play' && st !== 'dying' && st !== 'ending') { this.clearPressed(); return; }
      if (this.hitstop > 0) { this.hitstop -= DT; return; } // keep buffered presses through hit-stop
      this.stats.time += DT;
      const p = this.player;
      p.px = p.x; p.py = p.y; this.pcamX = this.camX; this.pcamY = this.camY;
      for (const e of this.entities) { e.px = e.x; e.py = e.y; }
      if (st === 'play') this.updatePlayer();
      else if (st === 'dying') { p.deadT += DT; if (p.deadT > 1.4 && !this.deathShown) { this.deathShown = true; this.ui && this.ui.showDeath(); } }
      if (this.tick - this.flowTick >= 10) { this.computeFlow(); this.flowTick = this.tick; }
      this.updateRooms();
      this.updateEnemies();
      this.updateProjectiles();
      this.updateTraps();
      this.updateFx();
      this.updateCamera();
      this.clearPressed();
    }
    clearPressed() { this.input.pressed = {}; }
    updateTitle() {
      this.pcamX = this.camX; this.pcamY = this.camY;
      const r = this.Z && this.Z.rooms[(Math.floor(this.time / 6)) % this.Z.rooms.length];
      if (r) { const tx = (r.cx + 0.5) * TS, ty = (r.cy + 0.5) * TS; this.camX += (tx - this.camX) * 0.01; this.camY += (ty - this.camY) * 0.01; }
      for (const e of this.entities) { e.px = e.x; e.py = e.y; }
      this.updateFx();
    }
    key(k) { return !!this.input.keys[k]; }
    press(...ks) { return ks.some(k => this.input.pressed[k]); }

    updatePlayer() {
      const p = this.player, I = this.input;
      // timers
      p.inv = Math.max(0, p.inv - DT); p.atk.cd -= DT; p.atk.window -= DT; p.atk.t += DT; p.pulse.cd -= DT; p.pulse.t += DT;
      p.critT -= DT; p.huntT -= DT; p.roll.recent -= DT; p.hurtT -= DT; p.senseCd -= DT; p.slowT -= DT;
      const maxCh = 1 + this.lvl('twinroll');
      if (p.roll.charges < maxCh) { p.roll.regen += DT * (1 + 0.35 * this.lvl('reflex')); if (p.roll.regen >= 0.6) { p.roll.regen = 0; p.roll.charges++; } }
      // input direction
      let mx = 0, my = 0;
      if (this.key('KeyA') || this.key('ArrowLeft')) mx -= 1; if (this.key('KeyD') || this.key('ArrowRight')) mx += 1;
      if (this.key('KeyW') || this.key('ArrowUp')) my -= 1; if (this.key('KeyS') || this.key('ArrowDown')) my += 1;
      const ml = len(mx, my); if (ml) { mx /= ml; my /= ml; }
      // aim: mouse if recently moved, else movement facing
      if (I.mouse.moved > 0) {
        I.mouse.moved -= DT;
        const wx = I.mouse.x + this.R.cam[0], wy = I.mouse.y + this.R.cam[1];
        const ax = wx - p.x, ay = wy - (p.y - 6), al = len(ax, ay) || 1; p.aimx = ax / al; p.aimy = ay / al;
      } else if (ml) { p.aimx = mx; p.aimy = my; }
      const haste = p.huntT > 0 ? 1.35 : 1;
      // roll
      if (p.roll.t > 0) {
        p.roll.t -= DT;
        const sp = 215;
        this.moveEnt(p, p.roll.dx * sp * DT, 0); this.moveEnt(p, 0, p.roll.dy * sp * DT);
        if (this.lvl('ghoststep')) for (const o of this.entities) if (!o.dead && !o.under && o.state !== 'spawn' && !p.roll.ghost.has(o) && len(o.x - p.x, o.y - p.y) < o.r + 9) {
          p.roll.ghost.add(o); this.damageEnemy(o, 3, p.roll.dx, p.roll.dy, 'ghost');
          if (!p.roll.refunded) { p.roll.refunded = true; p.roll.charges = Math.min(maxCh, p.roll.charges + 1); }
        }
        p.roll.trail -= DT;
        if (p.roll.trail <= 0) {
          p.roll.trail = 0.09;
          if (this.lvl('afterimage')) this.fx.push({ kind: 'after', x: p.x, y: p.y, t: 0, life: 0.35, dmg: 2, r: 18 });
          this.dust(p.x, p.y, 2);
        }
        if (p.roll.t <= 0) p.roll.recent = 0.4;
      } else {
        // attack
        if (this.press('KeyJ', 'KeyZ', 'Mouse0') && p.atk.cd <= 0) this.playerAttack();
        if (this.press('Space', 'KeyK', 'KeyX', 'ShiftLeft') && p.roll.charges > 0) {
          p.roll.charges--; p.roll.t = 0.3; p.roll.perfectUsed = false; p.roll.trail = 0;
          const dx = ml ? mx : p.aimx, dy = ml ? my : p.aimy; p.roll.dx = dx; p.roll.dy = dy; p.fx = dx; p.fy = dy;
          this.A.sfx('roll'); p.roll.ghost = new Set(); p.roll.refunded = false;
          if (this.lvl('shadowcat')) this.clones.push({ x: p.x, y: p.y, t: 2, cd: 0.15, fx: dx, fy: dy });
          if (this.lvl('catnip')) this.clouds.push({ x: p.x, y: p.y, r: 26, t: 2.2 });
        }
        // move
        if (p.roll.t <= 0) {
          let sp = 84 * (1 + 0.12 * this.lvl('swift')) * haste;
          if (this.tileAt(Math.floor(p.x / TS), Math.floor(p.y / TS)) === T.WATER) sp *= 0.7;
          if (p.atk.t < 0.16) sp *= 0.35;
          if (p.atk.lunge > 0) { p.atk.lunge -= DT; this.moveEnt(p, Math.cos(p.atk.dir) * 250 * DT, 0); this.moveEnt(p, 0, Math.sin(p.atk.dir) * 250 * DT); }
          this.moveEnt(p, mx * sp * DT, 0); this.moveEnt(p, 0, my * sp * DT);
          p.moving = ml > 0;
          if (ml) { p.fx = mx; p.fy = my; p.walkT += DT * (sp / 84); p.idleT = 0; } else { p.walkT = 0; p.idleT += DT; }
        }
      }
      // facing follows aim while attacking
      if (p.atk.t < 0.25) { p.fx = p.aimx; p.fy = p.aimy; }
      // scheduled hit
      if (p.atk.hitAt >= 0 && p.atk.t >= p.atk.hitAt) { p.atk.hitAt = -1; this.resolvePlayerHit(); }
      // pulse
      if (this.press('KeyL', 'KeyE', 'KeyC', 'Mouse2') && p.pulse.cd <= 0) this.whiskerPulse();
      // blink
      p.blinkT -= DT; if (p.blinkT < -0.1) p.blinkT = 2.5 + this.fxr() * 3;
      // whisker sense (passive)
      p.whisker = Math.max(0, p.whisker - DT);
      let best = 1e9, bt = null;
      for (const t of this.traps) { if (!t.hidden) continue; const d = len(t.x - p.x, t.y - p.y); if (d < best) { best = d; bt = t; } }
      if (bt && best < 3.5 * TS) {
        p.whisker = 0.2; p.senseTarget = bt;
        if (p.senseCd <= 0) { this.A.sfx('sense'); p.senseCd = 1.1; }
        if (best < 1.6 * TS) { bt.hidden = false; this.toast('수염이 함정을 찾아냈다!'); this.burst(bt.x, bt.y, [0.7, 1, 0.5], 8); }
      } else p.senseTarget = null;
      const sc = this.secret; // cracked wall: same twitch, warmer chime, gold marker
      this.secretNear = !!(sc && !sc.open && len(sc.x - p.x, sc.y - p.y) < 3.5 * TS && (this.curRoom === sc.host || this.curRoom < 0));
      if (this.secretNear) { p.whisker = 0.2; if (p.senseCd <= 0) { this.A.sfx('sense2'); p.senseCd = 1.3; if (!sc.hinted) { sc.hinted = true; this.toast('벽 너머에서 바람이 샌다… 수염 파동(우클릭)을 써 보자'); } } }
      p.hintCd = Math.max(0, (p.hintCd || 0) - DT);
      // tail follow-through chain
      const dirS = Math.abs(p.fx) > Math.abs(p.fy) * 1.2 ? 's' : p.fy > 0 ? 'f' : 'b';
      const back = dirS === 's' ? -Math.sign(p.fx) : 0;
      let ax = p.x + (dirS === 's' ? back * 3 : dirS === 'f' ? 3 : -1), ay = p.y - 5;
      for (let i = 0; i < p.tail.length; i++) {
        const s = p.tail[i];
        const sway = Math.sin(this.time * 2.6 - i * 0.8) * (0.4 + i * 0.35);
        // S-curve: base sweeps back, then the tail lifts and hooks (reads as a cat tail, not a stick)
        const lift = [0.6, 1.4, 2.0, 2.2, 2.0][i] || 2;
        const tx = ax + (dirS === 's' ? back * (2.0 - i * 0.45) + (i > 2 ? -back * 0.6 : 0) : dirS === 'f' ? 1.4 - i * 0.2 + sway * 0.5 : -sway * 0.6), ty = ay - lift + (dirS === 's' ? sway * 0.3 : 0);
        const k = 0.5 - i * 0.06; s.x += (tx - s.x) * k; s.y += (ty - s.y) * k;
        const dx = s.x - ax, dy = s.y - ay, dl = len(dx, dy); if (dl > 2.5) { s.x = ax + dx / dl * 2.5; s.y = ay + dy / dl * 2.5; }
        ax = s.x; ay = s.y;
      }
      // room tracking
      const rid = this.roomAtPx(p.x, p.y);
      if (rid !== this.curRoom) { this.curRoom = rid; this.ui && this.ui.updateHud(); }
      if (rid >= 0) { const rs = this.rooms[rid]; if (!rs.visited) { rs.visited = true; this.markSeen(rid); if (rs.cleared) this.openShortcuts(rid); } }
      // pickups / interactables
      this.updateInteract();
      // hazards: water slow cosmetic, catnip clouds tick
      for (const c of this.clones) {
        c.t -= DT; c.cd -= DT; if (c.cd > 0) continue;
        let best = null, bd = 40; for (const o of this.entities) if (!o.dead && !o.under && o.state !== 'spawn') { const q = len(o.x - c.x, o.y - c.y) - o.r; if (q < bd) { bd = q; best = o; } }
        if (best) { c.cd = 0.35; c.fx = best.x - c.x; c.fy = best.y - c.y; this.fx.push({ kind: 'slash', x: c.x, y: c.y - 3, dir: Math.atan2(c.fy, c.fx), t: 0, life: 0.15, R: 21 }); this.damageEnemy(best, 1.2 * (1 + 0.3 * this.lvl('sharp')), 0, 0, 'melee'); }
      }
      this.clones = this.clones.filter(c => c.t > 0);
      for (const c of this.clouds) c.t -= DT; this.clouds = this.clouds.filter(c => c.t > 0);
    }
    markSeen(rid) { this.rooms[rid].seen = true; this.Z.edges.forEach(e => { if (e.a === rid) this.rooms[e.b].seen = true; if (e.b === rid) this.rooms[e.a].seen = true; }); }

    playerAttack() {
      const p = this.player;
      p.atk.combo = p.atk.window > 0 && p.atk.combo < 3 ? p.atk.combo + 1 : 1;
      const haste = p.huntT > 0 ? 1.35 : 1;
      p.atk.cd = (p.atk.combo === 3 ? 0.42 : 0.24) / haste; p.atk.window = 0.55; p.atk.t = 0; p.atk.hitAt = 0.05;
      p.atk.dir = Math.atan2(p.aimy, p.aimx);
      p.atk.pounce = p.roll.recent > 0 && this.lvl('pounce') > 0;
      if (p.atk.pounce) { p.atk.lunge = 0.12; p.roll.recent = 0; }
      this.A.sfx(p.atk.combo === 3 ? 'swipe3' : 'swipe');
    }
    resolvePlayerHit() {
      const p = this.player, c = p.atk.combo;
      const spin = c === 3 && this.lvl('spin');
      const R = (spin ? 26 : 21) * (1 + 0.25 * this.lvl('longclaw'));
      const half = spin ? Math.PI : 1.15;
      let dmg = [1, 1, 2][c - 1] * (1 + 0.3 * this.lvl('sharp')) * (spin ? 1.5 : 1) * (c === 3 ? 1 + 0.5 * this.lvl('finisher') : 1);
      if (this.lvl('keen') && this.rng() < 0.12 * this.lvl('keen')) { dmg *= 2; this.burst(p.x + p.aimx * 14, p.y + p.aimy * 14 - 4, [1, 0.8, 0.3], 6); }
      if (p.critT > 0) dmg *= 2; if (p.atk.pounce) dmg *= 2;
      if (this.dev.oneHit) dmg = 999;
      const cx = p.x, cy = p.y - 3;
      this.fx.push({ kind: 'slash', x: cx, y: cy, dir: p.atk.dir, t: 0, life: 0.15, spin, big: c === 3, R });
      this.lastAttack = { x: cx, y: cy, R, dir: p.atk.dir, half, t: this.time };
      let hitAny = false;
      for (const e of this.entities) {
        if (e.dead || e.under || e.state === 'spawn') continue;
        if (inSector(e.x, e.y, cx, cy, R + e.r, p.atk.dir, half)) { this.damageEnemy(e, dmg, Math.cos(p.atk.dir), Math.sin(p.atk.dir), 'melee'); hitAny = true; }
      }
      if (c === 3 && this.lvl('yarn')) {
        const n = this.lvl('yarn');
        for (let i = 0; i < n; i++) { const a = p.atk.dir + (i - (n - 1) / 2) * 0.25; this.projs.push({ x: cx, y: p.y, vx: Math.cos(a) * 190, vy: Math.sin(a) * 190, r: 4, spr: 'proj_yarn', life: 1.2, dmg: 2, friendly: true, hits: new Set(), light: [1, 0.4, 0.6] }); }
      }
      if (this.lvl('endless')) this.projs.push({ x: cx, y: p.y, vx: Math.cos(p.atk.dir) * 185, vy: Math.sin(p.atk.dir) * 185, r: 4, spr: 'proj_yarn', life: 1.1, dmg: 1, friendly: true, bounce: 1, hits: new Set(), light: [1, 0.4, 0.6] });
      if (c === 3 && this.lvl('moonchime')) {
        this.fx.push({ kind: 'ring', x: p.x, y: p.y, t: 0, life: 0.35, R: 46, col: [1, 0.9, 0.5] }); this.A.sfx('chime');
        for (const o of this.entities) if (!o.dead && !o.under && o.state !== 'spawn' && len(o.x - p.x, o.y - p.y) < 46 + o.r && (o.chimeAt || -9) < this.time - 3) { o.chimeAt = this.time; this.stagger(o, 0.8); }
      }
      if (hitAny) { this.hitstop = 0.045; this.shake = Math.max(this.shake, 2); }
    }
    damageEnemy(e, dmg, kx, ky, src) {
      if (e.dead || e.under || e.state === 'spawn') return;
      if (e.state === 'stun' && this.lvl('startle')) dmg *= 1.75;
      e.hp -= dmg; e.flash = 0.1; e.lastHit = this.time;
      if (this.lvl('bleed') && (src === 'melee' || src === 'yarn')) e.bleed = { t: 2, dps: this.lvl('bleed') };
      const kb = e.def.ai === 'boss' || e.def.mini || e.elite ? 0.25 : e.def.ai === 'brute' ? 0.5 : 1;
      e.kx = (e.kx || 0) + kx * 140 * kb; e.ky = (e.ky || 0) + ky * 140 * kb;
      if (src !== 'bleed') { this.A.sfx('hit'); this.burst(e.x, e.y - 6, [1, 1, 1], 4); }
      if (e.hp <= 0) this.killEnemy(e);
    }
    killEnemy(e) {
      e.dead = true; this.stats.kills++;
      this.A.sfx('kill');
      this.burst(e.x, e.y - 6, e.def.light || [0.75, 0.85, 1], 14, true);
      if (e.def.ai === 'boss') this.bossDefeated(e);
      else {
        const E = WD.ECON; this.dropShards(e.x, e.y, e.def.mini ? E.mini : e.elite ? E.elite : e.summoned || this.rng() > E.dropChance ? 0 : E.drop, e.room);
        if (e.def.mini) { this.boss = null; this.shake = 9; this.flash = 0.5; this.flashCol = [1, 0.95, 0.8]; this.A.sfx('bossroar'); this.A.setMusic('zone', this.zoneIndex); this.toast(`${e.def.name}을(를) 쓰러뜨렸다!`.replace('대왕을(를)', '대왕을').replace('두목을(를)', '두목을').replace('거인을(를)', '거인을').replace('뻐꾸기을(를)', '뻐꾸기를')); this.ui && this.ui.updateHud(); }
      }
    }
    // interrupt an enemy; bosses and minibosses resist repeated staggers
    stagger(e, dur) {
      const big = e.def.ai === 'boss' || e.def.mini;
      if (big && e.stunResist > 0) return false;
      if (e.under) { e.under = false; }
      e.state = 'stun'; e.t = 0; e.stunT = dur; e.tele = null; e.hands = null; e.stunResist = big ? 7 : 0; return true;
    }
    dropShards(x, y, n, room) { for (let i = 0; i < n; i++) { const a = this.fxr() * TAU, s = 20 + this.fxr() * 45; this.pickups.push({ kind: 'shard', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, room }); } }
    gainShard(n) {
      const p = this.player; p.magpie = (p.magpie || 0) + 0.25 * this.lvl('magpie') * n; if (p.magpie >= 1) { n += Math.floor(p.magpie); p.magpie %= 1; }
      p.shards += n; const before = Math.floor(p.shardsTotal / 20); p.shardsTotal += n;
      if (this.lvl('dreameater') && Math.floor(p.shardsTotal / 20) > before && p.hp < p.maxHp) { p.hp++; this.A.sfx('heal'); this.toast('꿈 먹는 고양이: 체력 +1'); }
    }
    whiskerPulse() {
      const p = this.player, ws = this.lvl('widesense');
      p.pulse.cd = 7 - 1.5 * ws - (p.pulseBonus || 0); p.pulse.t = 0; p.pulse.r = 88 * (1 + 0.35 * ws); p.pulse.parried = false;
      this.A.sfx('pulse'); p.whisker = 0.6;
      this.fx.push({ kind: 'pulse', x: p.x, y: p.y - 4, t: 0, life: 0.45, R: p.pulse.r });
      // reveal hidden traps in this room (or radius*2 in corridors)
      const rid = this.curRoom; let n = 0;
      for (const t of this.traps) if (t.hidden && (rid >= 0 ? t.room === rid : len(t.x - p.x, t.y - p.y) < p.pulse.r * 2)) { t.hidden = false; n++; this.burst(t.x, t.y, [0.7, 1, 0.5], 5); }
      if (n) this.toast(`수염 파동: 숨은 함정 ${n}개 발견`);
      let parried = 0, pulled = false;
      if (this.secretNear) this.openSecret();
      if (this.lvl('thunder')) { // chain lightning hops to the nearest unhit enemy
        let fx = p.x, fy = p.y; const done = new Set();
        for (let h = 0; h < 6; h++) {
          let best = null, bd = h ? 90 : p.pulse.r;
          for (const o of this.entities) { if (o.dead || o.under || o.state === 'spawn' || done.has(o)) continue; const q = len(o.x - fx, o.y - fy); if (q < bd) { bd = q; best = o; } }
          if (!best) break; done.add(best); this.fx.push({ kind: 'bolt', x: fx, y: fy, dir: Math.atan2(best.y - fy, best.x - fx), len: bd, t: 0, life: 0.28 });
          fx = best.x; fy = best.y; this.damageEnemy(best, 5, 0, 0, 'bolt');
        }
        if (done.size) this.A.sfx('bolt');
      }
      for (const e of this.entities) {
        if (e.dead) continue; const d = len(e.x - p.x, e.y - p.y);
        if (d > p.pulse.r + e.r) continue;
        if (e.under) { e.stunResist = 0; this.stagger(e, 2.2); parried++; pulled = true; this.burst(e.x, e.y, [0.55, 0.42, 0.33], 18); this.toast('두더지 대왕을 땅에서 끌어냈다!'); }
        else if (e.state === 'windup' || e.state === 'blinkout') { if (this.stagger(e, e.def.ai === 'boss' || e.def.mini ? 1.5 : 1.2)) parried++; }
        if (this.lvl('shock')) this.damageEnemy(e, 3 * this.lvl('shock'), (e.x - p.x) / (d || 1), (e.y - p.y) / (d || 1));
      }
      for (const pr of this.projs) if (!pr.friendly && len(pr.x - p.x, pr.y - p.y) < p.pulse.r) { pr.life = 0; this.burst(pr.x, pr.y, [0.6, 1, 0.8], 3); }
      if (parried) {
        this.A.sfx('parry'); if (!pulled) this.toast(parried > 1 ? `깜짝 놀람! ×${parried}` : '깜짝 놀람!'); this.hitstop = 0.08;
        if (this.lvl('purr') && p.hp < p.maxHp) { p.hp++; this.texts.push({ x: p.x, y: p.y - 20, s: '+1', t: 1 }); this.A.sfx('heal'); }
      }
      if (this.lvl('hunt')) p.huntT = 3;
      if (this.darkness > 0) this.pulseGlow = 2.5;
    }
    hurtPlayer(dmg, sx, sy) {
      const p = this.player; if (this.state !== 'play') return false;
      if (p.roll.t > 0) {
        if (this.lvl('perfect') && !p.roll.perfectUsed) { p.roll.perfectUsed = true; p.pulse.cd -= 4; p.critT = 1.5; this.A.sfx('parry'); this.toast('아슬아슬!'); }
        return false;
      }
      if (p.inv > 0 || this.dev.god) return false;
      p.hp -= dmg; p.inv = 0.9 + 0.4 * this.lvl('fluff'); p.hurtT = 0.25;
      const dx = p.x - sx, dy = p.y - sy, d = len(dx, dy) || 1;
      this.moveEnt(p, dx / d * 8, 0); this.moveEnt(p, 0, dy / d * 8);
      this.shake = 5; this.hitstop = 0.07; this.flash = 0.25; this.flashCol = [0.8, 0.1, 0.15];
      this.A.sfx('hurt'); this.burst(p.x, p.y - 6, [1, 0.4, 0.5], 8);
      if (p.hp <= 0) {
        if (this.lvl('ninth') && !p.revived) { p.revived = true; p.hp = 3; p.inv = 2; this.toast('아홉째 목숨! 다시 일어났다'); this.flash = 0.6; this.flashCol = [1, 0.9, 0.6]; this.A.sfx('heal'); }
        else this.playerDie();
      }
      this.ui && this.ui.updateHud();
      return true;
    }
    playerDie() {
      const p = this.player; p.dead = true; p.deadT = 0; p.hp = 0; this.state = 'dying'; this.deathShown = false;
      this.stats.deaths++; this.A.sfx('death'); this.A.setMusic('silent', this.zoneIndex);
    }

    // ================================================================ rooms
    updateRooms() {
      const p = this.player; if (p.dead) return;
      const rid = this.curRoom;
      if (rid >= 0) {
        const rs = this.rooms[rid], r = rs.def;
        if (!rs.cleared && !rs.active) {
          // enter only once fully inside (away from doorways) so gates never close on the player
          const nearDoor = (r.doors || []).some(d => len((d.x + 0.5) * TS - p.x, (d.y + 0.5) * TS - p.y) < 26);
          if (!nearDoor) this.activateRoom(rid);
        }
      }
      for (let i = 0; i < this.rooms.length; i++) {
        const rs = this.rooms[i]; if (!rs.active) continue;
        const pending = this.entities.some(e => !e.dead && e.room === i) || this.fx.some(f => f.kind === 'spawn' && f.room === i);
        if (!pending) {
          const waves = rs.def.spawns || [];
          if (rs.wave + 1 < waves.length) this.spawnWave(i, rs.wave + 1);
          else this.clearRoom(i);
        }
      }
    }
    activateRoom(rid) {
      const rs = this.rooms[rid], r = rs.def; rs.active = true;
      (r.doors || []).forEach(d => this.gate[d.y * this.W + d.x] = 1);
      this.A.sfx('door');
      if (r.role === 'exit') { this.A.setMusic('boss', this.zoneIndex); this.toast(WD.ENEMIES[r.spawns[0][0].type].name); }
      if (r.role === 'boss') { this.A.setMusic('boss', this.zoneIndex); this.ui && this.ui.bossIntro(); }
      this.spawnWave(rid, 0);
    }
    spawnWave(rid, w) {
      const rs = this.rooms[rid]; rs.wave = w;
      const wave = rs.def.spawns[w] || [];
      wave.forEach((s, k) => this.fx.push({ kind: 'spawn', room: rid, x: (s.x + 0.5) * TS, y: (s.y + 0.5) * TS, t: -k * 0.08, life: 0.7, spec: s }));
    }
    makeEnemy(spec, rid) {
      const def = WD.ENEMIES[spec.type] || WD.ENEMIES.rat;
      const r = this.rooms[rid] ? this.rooms[rid].def : null;
      const diff = r ? (r.difficulty || 0) : 0;
      const scale = (1 + 0.34 * this.zoneIndex + 0.35 * diff) * (spec.elite ? 2.4 : 1);
      const hp = def.ai === 'boss' || def.mini ? def.hp : Math.round(def.hp * scale);
      const e = { type: spec.type, def, elite: !!spec.elite, x: (spec.x + 0.5) * TS, y: (spec.y + 0.5) * TS, px: 0, py: 0, r: def.r + (spec.elite ? 2 : 0), hp, maxHp: hp, fly: !!def.fly,
        state: 'spawn', t: 0, cd: 0.6 + this.rng() * 0.8, room: rid, flash: 0, ax: 0, ay: 1, kx: 0, ky: 0, tele: null, stunResist: 0, seed: this.rng(), z: def.fly ? 10 : 0 };
      e.px = e.x; e.py = e.y;
      if (def.ai === 'boss' || def.mini) { e.phase = 1; e.pattern = 0; e.z = def.fly ? 18 : 0; this.boss = e; this.ui && this.ui.updateHud(); }
      this.entities.push(e); return e;
    }
    clearRoom(rid) {
      const rs = this.rooms[rid], r = rs.def; rs.active = false; rs.cleared = true; this.stats.rooms++;
      (r.doors || []).forEach(d => this.gate[d.y * this.W + d.x] = 0);
      this.A.sfx('door');
      // shortcuts guarded by this room open
      this.openShortcuts(rid);
      this.entities = this.entities.filter(e => !e.dead);
      this.pickups.forEach(k => { if (k.kind === 'shard') k.pull = true; });
      if (r.role === 'boss') return;
      this.toast(r.role === 'exit' ? '수호자를 물리쳤다 — 계단이 열렸다' : '방을 정리했다');
      // reward: seeded candidates
      const rare = r.role === 'elite' || r.role === 'exit';
      const rng = mulberry32(r.rewardSeed >>> 0);
      const oy = r.role === 'exit' ? -3 * TS : 0;
      if (rng() < 0.3 || r.role === 'elite') { const [hx, hy] = this.nearestFloor((r.cx + 0.5) * TS + 16, (r.cy + 0.5) * TS + oy, rid); this.pickups.push({ kind: 'heart', x: hx, y: hy, t: 0, room: rid }); }
      if (r.role === 'combat' && r.difficulty >= 0.3 && rng() >= WD.ECON.choiceChance) { this.dropShards((r.cx + 0.5) * TS, (r.cy + 0.5) * TS, WD.ECON.roomBundle, rid); this.pickups.forEach(k => { if (k.kind === 'shard') k.pull = true; }); return; }
      { const [ox, oy2] = this.nearestFloor((r.cx + 0.5) * TS, (r.cy + 0.5) * TS + oy, rid); this.pickups.push({ kind: 'reward', x: ox, y: oy2, rare, room: rid, t: 0 }); }
    }
    // nearest walkable room tile centre to a pixel position (pickups must never sit in pillars/walls)
    nearestFloor(x, y, rid) {
      const tx0 = Math.floor(x / TS), ty0 = Math.floor(y / TS); let best = null, bd = 1e9;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const tx = tx0 + dx, ty = ty0 + dy, t = this.tileAt(tx, ty);
        if ((t !== T.FLOOR && t !== T.WATER) || this.Z.roomId[ty * this.W + tx] !== rid) continue;
        if (this.traps.some(q => q.tx === tx && q.ty === ty)) continue;
        const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = [(tx + 0.5) * TS, (ty + 0.5) * TS]; }
      }
      return best || [x, y];
    }
    openShortcuts(rid) { this.shortcuts.forEach(s => { if (!s.open && s.e.gateRoom === rid) { s.open = true; s.e.gate.forEach(([x, y]) => this.gate[y * this.W + x] = 0); this.toast('지름길 철창이 열렸다'); this.A.sfx('door'); } }); }
    // Seeded legendary roll for a room; null if the roll misses or every legend is owned.
    legendFor(room, chance, salt) {
      const rng = mulberry32(mix32(room.rewardSeed >>> 0, 900 + salt)); if (rng() >= chance) return null;
      const order = WD.LEGENDS.map(u => ({ u, k: rng() })).sort((a, b) => a.k - b.k).map(o => o.u);
      return order.find(u => !this.lvl(u.id)) || null;
    }
    // Shop stock is fixed by the room seed (maxed upgrades are skipped in seeded order) the first time you walk in.
    stockShop(rid) {
      const rs = this.rooms[rid], r = rs.def, g = 1 + WD.ECON.priceGrowth * this.zoneIndex; if (rs.stock) return;
      const P = Object.fromEntries(Object.entries(WD.ECON.price).map(([k, v]) => [k, Math.round(v * g)]));
      const rng = mulberry32(mix32(r.rewardSeed >>> 0, 55));
      const order = WD.UPGRADES.map(u => ({ u, k: rng() })).sort((a, b) => a.k - b.k).map(o => o.u).filter(u => this.lvl(u.id) < u.max);
      const take = f => { const i = order.findIndex(f); return i < 0 ? null : order.splice(i, 1)[0]; };
      const w = [], add = (u, price) => { if (u) w.push({ u, price }); };
      add(take(u => !u.rare), P.common); add(take(u => u.rare), P.rare); w.push({ heal: 2, price: P.heal });
      const L = this.legendFor(r, WD.ECON.legendShop, 3); if (L) add(L, P.legend); else add(take(u => u.rare), P.rare);
      const x0 = -(w.length - 1) / 2; rs.stock = w.map((it, i) => Object.assign(it, { x: (r.cx + 0.5 + (x0 + i) * 2) * TS, y: (r.cy + 1.5) * TS, sold: false, away: true }));
    }
    updateShop(rs) {
      const p = this.player, E = rs.def; this.stockShop(E.id);
      for (const it of rs.stock) {
        const d = len(it.x - p.x, it.y - p.y); if (d > 17) it.away = true;
        if (it.sold || !it.away || d > 12) continue;
        it.away = false; this.state = 'reward';
        const name = it.u ? it.u.name : '따뜻한 우유병', desc = it.u ? it.u.desc : '체력 2 회복.', short = it.price - p.shards;
        const full = !it.u && p.hp >= p.maxHp, own = it.u && this.lvl(it.u.id) >= it.u.max;
        const note = own ? ' (이미 최대 단계)' : full ? ' (체력이 가득 찼다)' : short > 0 ? ` (꿈조각 ${short}개 부족)` : '';
        this.ui.showChoices(`보리의 상점 — 꿈조각 ${p.shards}개`, [
          { title: `${name} · ${it.price}개`, desc: desc + note, cat: it.u ? it.u.cat : 'body', rare: it.u && it.u.rare && !it.u.legend, legend: it.u && it.u.legend },
          { title: '그만두기', desc: '진열대에서 물러난다.', cat: 'body' }], i => {
          this.state = 'play'; if (i) return;
          if (own || full) return this.toast(own ? '이미 최대 단계다' : '체력이 가득 찼다');
          if (p.shards < it.price) return this.toast(`꿈조각이 ${it.price - p.shards}개 모자라다`);
          p.shards -= it.price; it.sold = true; this.A.sfx('buy'); this.stats.bought = (this.stats.bought || 0) + 1;
          if (it.u) this.applyUpgrade(it.u); else p.hp = Math.min(p.maxHp, p.hp + it.heal);
          this.toast('보리: "좋은 꿈 꾸게나."'); this.ui.updateHud();
        });
        return;
      }
    }
    drawShop(r, rx, ry, sorted) {
      const R = this.R, A = WD.Atlas.regions, rs = this.rooms[r.id];
      sorted.push({ k: ry - 12, f: () => R.quad(A.bori, rx, ry - 12 - ((this.time % 3) < 0.6 ? 1 : 0)) });
      (rs.stock || []).forEach(it => sorted.push({ k: it.y, f: () => { R.quad(A.pedestal, it.x, it.y); if (!it.sold) R.quad(A[it.u ? 'ware_' + it.u.cat : 'ware_heal'], it.x, it.y - 9 - Math.round(Math.sin(this.time * 3 + it.x) + 1), it.u && it.u.legend ? { r: 1.3, g: 1.1, b: 0.7 } : null); } }));
    }
    rewardChoices(room, rare) {
      // Candidates come only from the room's seed: same seed => same offers. Maxed upgrades are skipped
      // in the same seeded order, so offers differ only when the build already owns the max level.
      const rng = mulberry32(mix32(room.rewardSeed >>> 0, 77));
      const order = WD.UPGRADES.map(u => ({ u, k: rng() })).sort((a, b) => a.k - b.k).map(o => o.u);
      const avail = order.filter(u => this.lvl(u.id) < u.max);
      const out = [];
      const take = (pred, n) => { for (const u of avail) { if (out.length >= 3 || n <= 0) break; if (!out.includes(u) && pred(u) && !out.some(o => o.cat === u.cat)) { out.push(u); n--; } } };
      if (rare) { take(u => u.rare, 2); take(() => true, 3); } else { take(u => !u.rare, 3); }
      for (const u of avail) { if (out.length >= 3) break; if (!out.includes(u)) out.push(u); }
      return out;
    }
    applyUpgrade(u) {
      const p = this.player; p.up[u.id] = (p.up[u.id] || 0) + 1;
      if (u.id === 'heart') { p.maxHp++; p.hp = Math.min(p.maxHp, p.hp + 1); }
      if (u.id === 'twinroll') p.roll.charges++;
      this.A.sfx('pick'); this.ui && this.ui.updateHud();
    }
    offerUpgrades(room, rare, title, legendChance) {
      const ch = this.rewardChoices(room, rare);
      const L = legendChance ? this.legendFor(room, legendChance, 1) : null;
      if (L) { if (ch.length >= 3) ch[2] = L; else ch.push(L); this.A.sfx('legend'); }
      if (!ch.length) { this.dropShards(this.player.x, this.player.y, 10, room.id); this.toast('더 받을 강화가 없어 꿈조각으로 바뀌었다'); return; }
      this.state = 'reward';
      this.ui.showChoices(title, ch.map(u => ({ title: u.name, desc: u.desc, cat: u.cat, lvl: this.lvl(u.id), max: u.max, rare: u.rare && !u.legend, legend: u.legend })), i => { this.applyUpgrade(ch[i]); this.state = 'play'; });
    }
    updateInteract() {
      const p = this.player;
      for (const k of this.pickups) {
        k.t += DT; if (k.taken) continue;
        const kd = len(k.x - p.x, k.y - p.y);
        if (k.kind === 'shard') {
          if (k.t > 0.35 && (k.pull || kd < 52 + 30 * this.lvl('magpie'))) { const v = Math.min(kd, (k.pull ? 230 : 170) * DT); k.x += (p.x - k.x) / (kd || 1) * v; k.y += (p.y - k.y) / (kd || 1) * v; if (kd < 10) { k.taken = true; this.gainShard(1); this.A.sfx('shard'); } }
          else if (k.vx || k.vy) { const nx = k.x + k.vx * DT, ny = k.y + k.vy * DT; if (!this.blocked(Math.floor(nx / TS), Math.floor(ny / TS), false)) { k.x = nx; k.y = ny; } k.vx *= 0.9; k.vy *= 0.9; }
          continue;
        }
        if (kd > 12) continue;
        if (k.kind === 'heart') { if (p.hp < p.maxHp) { p.hp++; k.taken = true; this.A.sfx('heal'); this.ui.updateHud(); } else if (p.hintCd <= 0) { p.hintCd = 2.5; this.toast('체력이 가득 찼다 — 하트는 남겨 두어도 된다'); } }
        else if (k.kind === 'reward') { k.taken = true; const r = this.rooms[k.room].def; this.offerUpgrades(r, k.rare, k.rare ? '꿈 조각 — 희귀 강화' : '꿈 조각 — 강화 선택', r.role === 'exit' ? WD.ECON.legendMini : 0); }
      }
      this.pickups = this.pickups.filter(k => !k.taken);
      const rid = this.curRoom; if (rid < 0) return;
      const rs = this.rooms[rid], r = rs.def; const cx = (r.cx + 0.5) * TS, cy = (r.cy + 0.5) * TS;
      if (r.role === 'treasure' && !rs.chestOpen && len(cx - p.x, cy - p.y) < 14) {
        rs.chestOpen = true; this.A.sfx('chest'); this.burst(cx, cy - 8, [1, 0.85, 0.3], 16, true);
        this.offerUpgrades(r, true, '보물 상자 — 희귀 강화');
      }
      if (r.role === 'secret' && !rs.chestOpen && len(cx - p.x, cy - p.y) < 14) {
        rs.chestOpen = true; this.A.sfx('chest'); this.burst(cx, cy - 8, [0.8, 0.65, 1], 18, true); this.dropShards(cx, cy, WD.ECON.secret, rid); this.stats.secrets = (this.stats.secrets || 0) + 1;
        this.offerUpgrades(r, true, '비밀 상자 — 잊힌 꿈', WD.ECON.legendSecret);
      }
      if (r.role === 'shop') { this.updateShop(rs); if (this.state !== 'play') return; }
      if (r.role === 'heal' && !rs.bowlUsed && len(cx - p.x, cy - p.y) < 14) {
        rs.bowlUsed = true; this.state = 'reward';
        this.ui.showChoices('따뜻한 우유 그릇', [
          { title: '우유 마시기', desc: `체력 3 회복 (현재 ${p.hp}/${p.maxHp}).`, cat: 'body' },
          { title: '그릇 핥기', desc: '최대 체력 +1 (회복은 없음).', cat: 'body' },
          { title: '수염 적시기', desc: '수염 파동 쿨다운 -1초 (이번 런 영구).', cat: 'ability' },
        ], i => {
          if (i === 0) p.hp = Math.min(p.maxHp, p.hp + 3); else if (i === 1) p.maxHp++; else { p.pulseBonus = (p.pulseBonus || 0) + 1; }
          this.A.sfx('heal'); this.state = 'play'; this.ui.updateHud();
        });
      }
      if (r.role === 'exit' && r.stairs && !rs.cleared && p.hintCd <= 0 && len((r.stairs.x + 0.5) * TS - p.x, (r.stairs.y + 0.5) * TS - p.y) < 14) { p.hintCd = 5; this.toast('수호자를 먼저 물리쳐야 계단이 열린다'); }
      if (r.role === 'exit' && r.stairs && rs.cleared && len((r.stairs.x + 0.5) * TS - p.x, (r.stairs.y + 0.5) * TS - p.y) < 20) {
        if (!this.pickups.some(k => k.kind === 'reward' && k.room === rid)) this.descend();
        else if (p.hintCd <= 0) { p.hintCd = 2.5; this.toast('빛나는 보상 구슬을 먼저 챙기세요 (계단 위쪽)'); }
      }
      if (this.bell && !this.bell.rung && len(this.bell.x - p.x, this.bell.y - p.y) < 14) this.ringBell();
    }
    descend() {
      if (this.state !== 'play') return;
      this.state = 'transition'; this.A.sfx('stairs');
      this.pickups.forEach(k => { if (k.kind === 'shard') this.player.shards++; }); // never lose dropped shards on the stairs
      this.ui.fade(() => {
        this.loadZone(this.zoneIndex + 1); this.A.setMusic('zone', this.zoneIndex);
        this.state = 'zonecard';
        this.ui.zoneCard(this.zoneIndex, () => { this.state = 'play'; });
      });
    }

    // ================================================================ enemies & AI
    tele(e, t) { e.tele = t; }
    updateEnemies() {
      const p = this.player;
      for (const e of this.entities) {
        if (e.dead) continue;
        e.t += DT; e.flash -= DT; e.cd -= DT; e.stunResist -= DT;
        if (e.bleed) { e.bleed.t -= DT; e.bleedTick = (e.bleedTick || 0) + DT; if (e.bleedTick >= 1) { e.bleedTick = 0; this.damageEnemy(e, e.bleed.dps, 0, 0, 'bleed'); this.burst(e.x, e.y - 4, [0.9, 0.2, 0.3], 2); } if (e.bleed.t <= 0) e.bleed = null; }
        if (e.dead) continue;
        // knockback
        if (e.kx || e.ky) { this.moveEnt(e, e.kx * DT, 0); this.moveEnt(e, 0, e.ky * DT); e.kx *= 0.82; e.ky *= 0.82; if (Math.abs(e.kx) + Math.abs(e.ky) < 2) e.kx = e.ky = 0; }
        let slow = 1; for (const c of this.clouds) if (len(c.x - e.x, c.y - e.y) < c.r) slow = 0.5;
        e.slow = slow;
        const dx = p.x - e.x, dy = p.y - e.y, d = len(dx, dy) || 1;
        if (e.state === 'spawn') { if (e.t > 0.35) { e.state = 'chase'; e.t = 0; } continue; }
        if (e.state === 'stun') { if (e.t > e.stunT) { e.state = 'chase'; e.t = 0; e.cd = 0.4; } continue; }
        const AI = AIS[e.def.ai] || AIS.lunger;
        AI.call(this, e, dx / d, dy / d, d, slow);
      }
      // separation
      const E = this.entities;
      for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) {
        const a = E[i], b = E[j]; if (a.dead || b.dead || a.under || b.under) continue;
        const dx = b.x - a.x, dy = b.y - a.y, d = len(dx, dy), m = a.r + b.r;
        if (d > 0 && d < m) { const push = (m - d) * 0.5; this.moveEnt(a, -dx / d * push * 0.5, -dy / d * push * 0.5); this.moveEnt(b, dx / d * push * 0.5, dy / d * push * 0.5); }
      }
      this.entities = this.entities.filter(e => !e.dead || e.def.ai === 'boss' && false);
    }
    chase(e, ux, uy, d, speed, keep) {
      let mx = ux, my = uy;
      if (!e.fly && d > 30) { const f = this.flowDir(e); if (f) { mx = f[0]; my = f[1]; } }
      if (keep && d < keep) { mx = -ux; my = -uy; }
      // strafe a little so groups don't stack
      const s = Math.sin(this.time * 1.7 + e.seed * 10) * 0.35; const sx = mx - my * s, sy = my + mx * s;
      this.moveEnt(e, sx * speed * DT, 0); this.moveEnt(e, 0, sy * speed * DT);
      e.moving = true;
      if (Math.abs(ux) > 0.1) e.ax = ux;
    }
    shoot(e, dir, spr, sp, extra) {
      this.projs.push(Object.assign({ x: e.x + Math.cos(dir) * 6, y: e.y + Math.sin(dir) * 6, vx: Math.cos(dir) * sp, vy: Math.sin(dir) * sp, r: 3, spr, life: 3, dmg: 1, friendly: false, light: spr === 'proj_ember' ? [1, 0.5, 0.2] : spr === 'proj_drop' ? [0.3, 0.9, 0.8] : spr === 'proj_feather' ? [1, 0.9, 0.5] : [0.4, 0.7, 1] }, extra || {}));
    }
    updateProjectiles() {
      const p = this.player;
      for (const pr of this.projs) {
        pr.life -= DT; if (pr.life <= 0) continue;
        const sl = pr.friendly ? 1 : this.clouds.some(c => len(c.x - pr.x, c.y - pr.y) < c.r) ? 0.5 : 1;
        pr.x += pr.vx * DT * sl; pr.y += pr.vy * DT * sl;
        if (pr.bounce > 0 && this.blocked(Math.floor(pr.x / TS), Math.floor(pr.y / TS), true)) {
          pr.bounce--; const ox = pr.x - pr.vx * DT * sl, oy = pr.y - pr.vy * DT * sl;
          if (this.blocked(Math.floor(pr.x / TS), Math.floor(oy / TS), true)) pr.vx = -pr.vx; else pr.vy = -pr.vy;
          pr.x = ox; pr.y = oy; pr.hits = new Set(); continue;
        }
        if (this.blocked(Math.floor(pr.x / TS), Math.floor(pr.y / TS), true)) { pr.life = 0; this.burst(pr.x, pr.y, pr.light || [1, 1, 1], 3); continue; }
        if (pr.friendly) {
          for (const e of this.entities) if (!e.dead && !e.under && e.state !== 'spawn' && !pr.hits.has(e) && len(e.x - pr.x, e.y - pr.y) < e.r + pr.r) { pr.hits.add(e); this.damageEnemy(e, pr.dmg * (1 + 0.3 * this.lvl('sharp')), pr.vx / 190, pr.vy / 190, 'yarn'); }
        } else if (len(p.x - pr.x, p.y - pr.y) < p.r + pr.r) { if (this.hurtPlayer(pr.dmg, pr.x, pr.y)) pr.life = 0; }
      }
      this.projs = this.projs.filter(p => p.life > 0);
    }
    updateTraps() {
      const blast = t => t.type === 'rune' || t.type === 'spore'; // area traps share one behaviour
      const p = this.player;
      const onTile = (t, x, y) => Math.floor(x / TS) === t.tx && Math.floor(y / TS) === t.ty;
      for (const t of this.traps) {
        t.t += DT; t.cd -= DT;
        const near = len(t.x - p.x, t.y - p.y) < 220; if (!near && t.state === 'idle') continue;
        if (t.type === 'vent') {
          // periodic: idle -> warn (0.8s, visible glow) -> fire (0.9s)
          const cyc = (this.time + t.phase) % 3.6;
          t.state = cyc < 1.9 ? 'idle' : cyc < 2.7 ? 'warn' : 'fire'; t.prog = cyc < 1.9 ? 0 : cyc < 2.7 ? (cyc - 1.9) / 0.8 : 1;
          if (t.state === 'fire') {
            if (t.hidden) t.hidden = false;
            if (!t.firing) { t.firing = true; if (near) this.A.sfx('slam'); }
            if (Math.abs(p.x - t.x) < 9 && p.y > t.y - 8 && p.y < t.y + 8) this.hurtPlayer(1, t.x, t.y + 10);
            for (const e of this.entities) if (!e.dead && !e.fly && onTile(t, e.x, e.y) && (e.trapCd || 0) < this.time) { e.trapCd = this.time + 0.8; this.damageEnemy(e, 3, 0, 1); }
          } else t.firing = false;
          continue;
        }
        if (t.state === 'idle') {
          if (t.cd > 0) continue;
          let trig = onTile(t, p.x, p.y) && p.roll.t <= 0;
          if (!trig) for (const e of this.entities) if (!e.dead && !e.fly && e.state !== 'spawn' && onTile(t, e.x, e.y)) trig = true;
          if (trig) { t.state = 'arm'; t.t = 0; this.A.sfx('trap'); if (t.hidden) { t.hidden = false; } }
        } else if (t.state === 'arm') {
          const at = blast(t) ? 0.55 : 0.4; t.prog = t.t / at;
          if (t.t >= at) {
            t.state = 'fire'; t.t = 0;
            const R = blast(t) ? 22 : 10;
            const hitP = blast(t) ? len(p.x - t.x, p.y - t.y) < R : onTile(t, p.x, p.y);
            if (hitP) this.hurtPlayer(1, t.x, t.y);
            for (const e of this.entities) if (!e.dead && !e.fly && (blast(t) ? len(e.x - t.x, e.y - t.y) < R : onTile(t, e.x, e.y))) this.damageEnemy(e, 4, 0, 0);
            if (blast(t)) { this.fx.push({ kind: 'ring', x: t.x, y: t.y, t: 0, life: 0.3, R, col: t.type === 'spore' ? [0.6, 1, 0.45] : [0.6, 0.8, 1] }); this.burst(t.x, t.y, t.type === 'spore' ? [0.7, 1, 0.5] : [0.6, 0.8, 1], 10, true); }
          }
        } else if (t.state === 'fire') { if (t.t > 0.6) { t.state = 'idle'; t.cd = blast(t) ? 3 : 0.8; } }
      }
    }

    // ================================================================ boss
    // shared strike helpers: damage always resolves where the telegraph was drawn
    slamAt(x, y, R, col) { const p = this.player; this.A.sfx('slam'); this.shake = 6; this.fx.push({ kind: 'ring', x, y, t: 0, life: 0.25, R, col }); this.dust(x, y, 12); if (len(p.x - x, p.y - y) < R + p.r) this.hurtPlayer(1, x, y); }
    spotsNear(e, n, r) { const out = []; for (let k = 0; k < 24 && out.length < n; k++) { const a = this.rng() * TAU, x = e.x + Math.cos(a) * r, y = e.y + Math.sin(a) * r; if (!this.blocked(Math.floor(x / TS), Math.floor(y / TS), false) && this.roomAtPx(x, y) === e.room) out.push([x, y]); } return out; }
    summon(type, q, room) { const m = this.makeEnemy({ type, x: Math.floor(q[0] / TS), y: Math.floor(q[1] / TS) }, room); m.summoned = true; return m; }
    aimCandle(e, p, rage) {
      if (e.atk === 'ring') { const n = rage ? 14 : 11, off = this.rng() * TAU; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: Array.from({ length: n }, (_, i) => off + i * TAU / n), len: 46, hw: 3, dur: e.volleys ? 0.6 : 0.85 }); }
      else if (e.atk === 'slam') this.tele(e, { type: 'circle', x: e.x, y: e.y, r: 46, dur: 0.85 });
      else { const pts = [[p.x, p.y]], n = rage ? 5 : 3; for (let i = 0; i < n; i++) { const a = i / n * TAU + this.rng() * 0.8, r = 34 + this.rng() * 26; pts.push([p.x + Math.cos(a) * r, p.y + Math.sin(a) * r]); } this.tele(e, { type: 'spots', pts: pts.filter(q => !this.blocked(Math.floor(q[0] / TS), Math.floor(q[1] / TS), false)), r: 17, dur: 0.9 }); }
    }
    bossDefeated(e) {
      this.A.sfx('bossroar'); this.shake = 10; this.flash = 0.8; this.flashCol = [1, 0.95, 0.8];
      this.darkness = 0; this.boss = null;
      this.entities.forEach(o => { if (o !== e && !o.dead) { o.dead = true; this.burst(o.x, o.y, [1, 1, 1], 6); } });
      this.projs = [];
      { const br = this.Z.rooms[e.room]; this.fx.push({ kind: 'sleepowl', x: (br.cx + 0.5) * TS, y: (br.cy - 1.5) * TS, t: 0, life: 1e9 }); }
      const br = this.Z.rooms[e.room]; this.bell = { x: (br.cx + 0.5) * TS, y: (br.cy + 0.5) * TS + 4, t: 0, rung: false };
      this.toast('노크턴이 달방울을 토해냈다!');
      this.A.setMusic('silent', this.zoneIndex);
    }
    ringBell() {
      this.bell.rung = true; this.state = 'ending'; this.A.sfx('bell'); this.A.setMusic('end', this.zoneIndex);
      this.endT = 0;
      this.fx.push({ kind: 'dawn', t: 0, life: 1e9 });
      setTimeout(() => this.ui && this.ui.endingCutscene(), 2400); // let the dawn wash in, then the ending panels
    }

    // ================================================================ fx / camera
    burst(x, y, col, n, up) {
      for (let i = 0; i < n; i++) { const a = this.fxr() * TAU, s = 30 + this.fxr() * 70; this.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - (up ? 40 : 0), life: 0.3 + this.fxr() * 0.5, col, g: up ? -30 : 60 }); }
    }
    dust(x, y, n) { for (let i = 0; i < n; i++) this.parts.push({ x: x + (this.fxr() - 0.5) * 6, y, vx: (this.fxr() - 0.5) * 20, vy: -10 - this.fxr() * 10, life: 0.35, col: [0.6, 0.6, 0.65], g: 20, dim: true }); }
    toast(s) { this.ui && this.ui.toast(s); }
    updateFx() {
      for (const q of this.parts) { q.life -= DT; q.x += q.vx * DT; q.y += q.vy * DT; q.vy += q.g * DT; q.vx *= 0.96; }
      this.parts = this.parts.filter(q => q.life > 0);
      for (const t of this.texts) { t.t -= DT; t.y -= 12 * DT; } this.texts = this.texts.filter(t => t.t > 0);
      for (const f of this.fx) {
        f.t += DT;
        if (f.kind === 'spawn' && f.t >= f.life && !f.done) { f.done = true; this.makeEnemy(f.spec, f.room); this.burst(f.x, f.y, [0.7, 0.6, 1], 6, true); }
        if (f.kind === 'after' && f.t >= f.life && !f.done) {
          f.done = true; this.burst(f.x, f.y - 4, [0.6, 0.9, 1], 6);
          for (const e of this.entities) if (!e.dead && len(e.x - f.x, e.y - f.y) < f.r + e.r) this.damageEnemy(e, f.dmg, 0, 0);
        }
      }
      this.fx = this.fx.filter(f => f.t < f.life);
      this.flash = Math.max(0, this.flash - DT * 2.5); this.shake = Math.max(0, this.shake - DT * 25);
      this.pulseGlow = Math.max(0, this.pulseGlow - DT);
    }
    updateCamera() {
      const p = this.player; if (!p) return;
      const tx = p.x + p.aimx * 18, ty = p.y - 8 + p.aimy * 14;
      const k = 1 - Math.exp(-DT * 7);
      this.camX += (tx - this.camX) * k; this.camY += (ty - this.camY) * k;
      if (this.boss && this.boss.state !== 'spawn') { // frame both boss and player
        this.camX += ((p.x + this.boss.x) / 2 - this.camX) * k * 0.35; this.camY += ((p.y + this.boss.y) / 2 - this.camY) * k * 0.35;
      }
    }

    // ================================================================ render
    render(alpha) {
      const R = this.R, VW = R.VW, VH = R.VH, Z = this.Z; if (!Z) return;
      R.time = this.time;
      const lerp = (a, b) => a + (b - a) * alpha;
      let cx = lerp(this.pcamX, this.camX) - VW / 2, cy = lerp(this.pcamY, this.camY) - VH / 2;
      if (this.shake > 0) { cx += Math.round((this.fxr() - 0.5) * this.shake); cy += Math.round((this.fxr() - 0.5) * this.shake); }
      R.beginFrame(cx, cy);
      const cam = R.cam, A = WD.Atlas.regions, zi = this.zoneIndex;
      const tx0 = Math.floor(cam[0] / TS) - 1, ty0 = Math.floor(cam[1] / TS) - 1, tx1 = tx0 + Math.ceil(VW / TS) + 2, ty1 = ty0 + Math.ceil(VH / TS) + 3;
      const W = this.W, tiles = Z.tiles;
      const hash = (x, y) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
      const sorted = [];
      // ---- floor & wall layer (unsorted; walls are 1-tile faces so they never overlap actors wrongly)
      for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
        const t = this.lookAt(tx, ty), x = tx * TS, y = ty * TS;
        if (t === T.FLOOR || t === T.PILLAR) R.quad(A[`floor${zi}_${hash(tx, ty) % 7 < 4 ? 0 : 1 + hash(tx, ty) % 3}`], x, y);
        else if (t === T.CORRIDOR) R.quad(A[`corr${zi}`], x, y);
        else if (t === T.WATER) R.quad(A[`water${zi}_${(Math.floor(this.time * 2 + (tx + ty) * 0.5)) % 2}`], x, y);
        else if (t === T.WALL) {
          if (this.lookWalk(tx, ty + 1) || this.lookAt(tx, ty + 1) === T.PILLAR) R.quad(A[`wface${zi}_${hash(tx, ty) % 5 < 3 ? 0 : 1 + hash(tx, ty) % 2}`], x, y);
          else { R.quad(A[`wcap${zi}`], x, y); if (this.lookWalk(tx, ty - 1)) R.quad(A[`wlip${zi}`], x, y); }
        }
        if (t === T.PILLAR) sorted.push({ k: y + TS, f: () => R.quad(A[`pillar${zi}`], x + 8, y + 15) });
        const gv = this.inb(tx, ty) ? this.gate[ty * W + tx] : 0;
        if (gv === 3) { if (this.secretNear) R.quad(A.crack, x, y); }
        else if (gv) sorted.push({ k: y + TS - 1, f: () => R.quad(A[gv === 2 ? 'gate_lock' : 'gate'], x, y + 6) });
      }
      const vis = (x, y, m) => x > cam[0] - m && x < cam[0] + VW + m && y > cam[1] - m && y < cam[1] + VH + m;
      // decor, fixtures
      for (const r of Z.rooms) {
        if (r.role === 'secret' && !this.secret.open) continue;
        const rx = (r.cx + 0.5) * TS, ry = (r.cy + 0.5) * TS;
        if (!vis(rx, ry, r.w * 10 + r.h * 10)) continue;
        for (const pr of r.props || []) {
          const rg = A[pr.type]; if (!rg) continue; const x = pr.x * TS, y = pr.y * TS;
          if (pr.type === 'moss' || pr.type === 'puddle' || pr.type === 'scroll') R.quad(rg, x, y);
          else sorted.push({ k: y, f: () => R.quad(rg, x, y) });
        }
        if (r.role === 'exit' && r.stairs) R.quad(A.stairs, (r.stairs.x + 0.5) * TS, (r.stairs.y + 0.5) * TS, this.rooms[r.id].cleared ? null : { r: 0.5, g: 0.5, b: 0.5 });
        if (r.role === 'start') sorted.push({ k: ry - 20, f: () => R.quad(A.cushion, rx, ry - 20) });
        if (r.role === 'shop') this.drawShop(r, rx, ry, sorted);
        if (r.role === 'treasure' || r.role === 'secret') sorted.push({ k: ry, f: () => R.quad(A[this.rooms[r.id].chestOpen ? 'chest_open' : 'chest'], rx, ry) });
        if (r.role === 'heal') sorted.push({ k: ry, f: () => R.quad(A[this.rooms[r.id].bowlUsed ? 'milkbowl_empty' : 'milkbowl'], rx, ry) });
      }
      for (const L of this.lightsStatic) {
        if (!vis(L.x, L.y, 20) || this.lightHidden(L)) continue;
        if (L.kind === 'torch') R.quad(A.torch, L.x, L.y + 4);
        else if (L.kind === 'moonwindow') R.quad(A.moonwindow, L.x, L.y + 6);
        else if (L.kind === 'frostlamp') R.quad(A.frostlamp, L.x, L.y + 2);
        else if (A[L.kind]) sorted.push({ k: L.y, f: () => R.quad(A[L.kind], L.x, L.y) });
        else if (L.kind !== 'corridor') sorted.push({ k: L.y, f: () => R.quad(A.lantern_c, L.x, L.y) });
      }
      // traps (revealed only — hidden ones are the whisker's job)
      for (const t of this.traps) {
        if (!vis(t.x, t.y, 16)) continue;
        if (t.hidden && !this.dev.showTraps) continue;
        const x = t.tx * TS, y = t.ty * TS;
        if (t.type === 'spike') R.quad(A[t.state === 'fire' ? 'spike_1' : 'spike_0'], x, y);
        else if (t.type === 'vent') { const cold = this.theme.id === 'clocktower'; R.quad(A[t.state === 'idle' ? 'vent_0' : 'vent_1'], x, y, cold ? { r: 0.6, g: 1, b: 1.6, em: t.prog || 1 } : t.state === 'warn' ? { em: t.prog } : null); if (t.state === 'fire') sorted.push({ k: y + 15, f: () => R.quad(A[`${cold ? 'steam' : 'fire'}${(this.tick >> 2) & 1}`], x + 8, y + 15) }); }
        else if (t.type === 'spore') R.quad(A[t.state === 'idle' ? 'spore_0' : 'spore_1'], x, y);
        else if (t.type === 'rune') R.quad(A[t.state === 'idle' ? 'rune_0' : 'rune_1'], x, y);
      }
      // contact shadows (darken albedo only)
      const shadow = (x, y, big, a) => R.quad(A[big ? 'shadowL' : 'shadow'], x, y, { shadow: 1, a: a || 0.45 });
      const p = this.player;
      const plx = lerp(p.px, p.x), ply = lerp(p.py, p.y);
      if (this.state !== 'title') shadow(plx, ply, false, 0.5);
      for (const e of this.entities) if (!e.dead && vis(e.x, e.y, 40) && !e.under) shadow(lerp(e.px, e.x), lerp(e.py, e.y), e.r > 8, e.fly ? 0.3 : 0.45);
      for (const pr of this.projs) shadow(pr.x, pr.y, false, 0.25);
      // actors
      if (this.state !== 'title') sorted.push({ k: ply, f: () => this.drawMoru(plx, ply) });
      for (const e of this.entities) { if (e.dead || !vis(e.x, e.y, 50)) continue; const ex = lerp(e.px, e.x), ey = lerp(e.py, e.y); sorted.push({ k: ey, f: () => this.drawEnemy(e, ex, ey) }); }
      for (const pr of this.projs) sorted.push({ k: pr.y, f: () => { const rg = A[pr.spr]; R.quad(rg, pr.x, pr.y - 6, { flip: pr.vx < 0 }); } });
      for (const c of this.clones) sorted.push({ k: c.y, f: () => this.drawClone(c) });
      for (const k of this.pickups) if (k.kind === 'shard') { if (vis(k.x, k.y, 10)) sorted.push({ k: k.y, f: () => R.quad(A.shard, k.x, k.y - Math.round(Math.sin(k.t * 5 + k.x) + 1)) }); } else sorted.push({ k: k.y, f: () => R.quad(A[k.kind === 'heart' ? 'heart_pickup' : 'glowpx'], k.x, k.y - 4 - Math.round(Math.sin(k.t * 4) * 2), k.kind === 'reward' ? { w: 1, h: 1 } : p.hp >= p.maxHp ? { r: 0.4, g: 0.36, b: 0.42, em: 0.15 } : null) });
      for (const f of this.fx) {
        if (f.kind === 'slash') { const fr = Math.min(2, Math.floor(f.t / f.life * 3)); const rg = A['slash' + fr];
          sorted.push({ k: f.y + 30, f: () => { if (f.spin) { for (let i = 0; i < 4; i++) this.quadRot(rg, f.x, f.y, f.dir + i * Math.PI / 2 + f.t * 20); } else this.quadRot(rg, f.x, f.y, f.dir); } }); }
        if (f.kind === 'flame') sorted.push({ k: f.y + 2, f: () => R.quad(A['fire' + ((this.tick >> 2) & 1)], f.x, f.y + 3) });
        if (f.kind === 'sleepowl') sorted.push({ k: f.y, f: () => R.quad(A.owl_small, f.x, f.y) });
      }
      if (this.bell && !this.bell.rung) sorted.push({ k: this.bell.y, f: () => R.quad(A.moonbell, this.bell.x, this.bell.y - 3 - Math.round(Math.sin(this.time * 2) * 2)) });
      sorted.sort((a, b) => a.k - b.k);
      for (const s of sorted) s.f();
      R.endGBuffer();

      // ---- lights
      const lights = [];
      const dark = this.darkness > 0 ? (this.pulseGlow > 0 ? 0.75 : 0.22) : 1;
      for (const L of this.lightsStatic) {
        if (this.lightHidden(L)) continue;
        let k = L.flick ? 0.88 + 0.12 * Math.sin(this.time * 9 + L.x) * Math.sin(this.time * 5.3 + L.y) : 1;
        if (this.boss && L.room === this.curRoom) k *= dark;
        lights.push({ x: L.x, y: L.y, z: L.z, r: L.r, col: [L.base[0] * k, L.base[1] * k, L.base[2] * k] });
      }
      if (this.state !== 'title') {
        const lr = this.darkness > 0 ? 95 : 72;
        lights.push({ x: plx, y: ply - 6, z: 22, r: lr, col: [0.55, 0.48, 0.36], shadow: true });
      }
      for (const e of this.entities) if (!e.dead && e.def.light) { const c = e.def.light, b = e.def.ai === 'boss' ? 1.1 : 0.55; lights.push({ x: e.x, y: e.y - 8, z: 16, r: e.def.ai === 'boss' ? 110 : 44, col: [c[0] * b, c[1] * b, c[2] * b], shadow: false }); }
      for (const pr of this.projs) if (pr.light) lights.push({ x: pr.x, y: pr.y - 6, z: 8, r: 34, col: pr.light.map(v => v * 0.7), shadow: false });
      for (const t of this.traps) if (t.type === 'vent' && t.state !== 'idle' && vis(t.x, t.y, 60)) lights.push({ x: t.x, y: t.y - 6, z: 14, r: t.state === 'fire' ? 70 : 40, col: this.theme.id === 'clocktower' ? [0.35, 0.65, 0.9] : [1 * (t.prog || 1), 0.45, 0.12] });
      for (const t of this.traps) if ((t.type === 'rune' || t.type === 'spore') && t.state !== 'idle' && !t.hidden) lights.push({ x: t.x, y: t.y, z: 6, r: 40, col: t.type === 'spore' ? [0.5, 1, 0.4] : [0.4, 0.6, 1] });
      for (const f of this.fx) if (f.kind === 'pulse') lights.push({ x: f.x, y: f.y, z: 10, r: f.R * (0.5 + f.t / f.life), col: [0.35, 0.7, 0.35].map(v => v * (1 - f.t / f.life)), shadow: false });
      if (this.bell && !this.bell.rung) lights.push({ x: this.bell.x, y: this.bell.y - 6, z: 16, r: 80, col: [1, 0.95, 0.6] });
      let amb = this.theme.ambient;
      if (this.darkness > 0) amb = amb.map(v => v * 0.45);
      const dawn = this.fx.find(f => f.kind === 'dawn');
      if (dawn) { const k = Math.min(1, dawn.t / 2.5); amb = amb.map((v, i) => v + ([1, 0.8, 0.6][i] - v) * k); }
      if (this.state === 'title') amb = amb.map(v => v * 1.2);
      R.lights(lights, amb);
      R.compose({ fog: this.theme.fog, flash: this.flash, flashCol: this.flashCol, bloom: 0.95 });

      // ---- overlay (unlit): telegraphs, readable markers, particles, HUD
      this.drawOverlay(plx, ply);
      R.flushOverlay();
      R.present();
    }
    lightHidden(L) { return this.secret && !this.secret.open && L.room === this.secret.room; }
    inb(x, y) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
    quadRot(rg, x, y, dir) {
      // pixel arcs authored facing right: choose nearest of 8 directions via flip + 90° composition
      const R = this.R; const a = ((dir % TAU) + TAU) % TAU;
      const oct = Math.round(a / (Math.PI / 4)) % 8;
      // emulate rotation by drawing the arc sprite's pixels rotated: cheap approach -> use 4 quadrant offsets
      const c = Math.cos(oct * Math.PI / 4), s = Math.sin(oct * Math.PI / 4);
      // draw as a fan of the slash pixels using 'glowpx' quads: precomputed pixel list per region
      if (!rg.pix) { rg.pix = []; const Al = WD.Atlas.albedo, Nm = WD.Atlas.normal; for (let yy = 0; yy < rg.h; yy++) for (let xx = 0; xx < rg.w; xx++) { const i = ((rg.y + yy) * WD.Atlas.W + rg.x + xx) * 4; if (Al[i + 3]) rg.pix.push([xx - rg.ox, yy - rg.oy, Al[i] / 255, Al[i + 1] / 255, Al[i + 2] / 255]); void Nm; } }
      const G = WD.Atlas.regions.glowpx;
      for (const [px, py, r, g, b] of rg.pix) R.quad(G, x + Math.round(px * c - py * s), y + Math.round(px * s + py * c), { r, g, b, em: 1.4 });
    }

    // ---------------------------------------------------------------- characters
    drawMoru(x, y) {
      const R = this.R, A = WD.Atlas.regions, p = this.player;
      x = Math.round(x); y = Math.round(y);
      const fl = p.hurtT > 0 || (p.inv > 0 && (this.tick >> 2) & 1) ? 0.7 : 0;
      if (p.inv > 0 && p.hurtT <= 0 && (this.tick >> 2) & 1 && !p.dead) return; // i-frame blink
      const o = { flash: fl };
      if (p.dead) { R.quad(A.moru_down, x, y, o); p.anim = 'dead'; return; }
      if (p.roll.t > 0) {
        const fr = Math.floor((0.3 - p.roll.t) / 0.3 * 8) % 4; p.anim = 'roll';
        R.quad(A['moru_roll' + (p.roll.dx < 0 ? (4 - fr) % 4 : fr)], x, y - 5, Object.assign({ flip: p.roll.dx < 0 }, o)); return;
      }
      const side = Math.abs(p.fx) > Math.abs(p.fy) * 1.2, dir = side ? 's' : p.fy > 0 ? 'f' : 'b', flip = side && p.fx < 0;
      const w = p.moving ? Math.floor(p.walkT * 9) % 4 : 0;
      const breath = !p.moving && (this.time % 2.6) < 0.5 ? -1 : 0;
      const bob = (w % 2 === 1 ? -1 : 0) + breath;
      const atk = p.atk.t < 0.16; const ex = atk ? Math.round(p.aimx * 3) : 0, ey = atk ? Math.round(p.aimy * 3) : 0;
      p.anim = atk ? 'attack' + p.atk.combo : p.moving ? 'walk' + w : 'idle';
      const tail = () => p.tail.forEach((s, i) => R.quad(A[i === p.tail.length - 1 ? 'moru_tailtip' : 'moru_tail'], Math.round(s.x - p.x + x), Math.round(s.y - p.y + y), o));
      const whisk = () => {
        const tw = p.whisker > 0 ? ((this.tick >> 1) & 1) : 0; const col = p.whisker > 0 ? { r: 0.85, g: 1, b: 0.7, em: 1 } : { r: 0.9, g: 0.9, b: 0.95 };
        const hy = y - 11 + bob;
        const W1 = (wx, wy, d) => { R.quad(A.px, wx, wy, col); R.quad(A.px, wx + d, wy + (d > 0 ? -tw : tw) * 0 - tw, col); };
        if (dir === 'f') { W1(x - 6, hy, -1); W1(x + 6, hy, 1); R.quad(A.px, x - 6, hy + 2, col); R.quad(A.px, x + 6, hy + 2, col); }
        else if (dir === 's') { const sx = flip ? -1 : 1; R.quad(A.px, x + sx * 6, hy + 1, col); R.quad(A.px, x + sx * 7, hy + 1 - tw, col); R.quad(A.px, x + sx * 6, hy + 3, col); R.quad(A.px, x + sx * 7, hy + 3 + tw, col); }
      };
      if (dir === 'f') {
        tail();
        R.quad(A.moru_leg, x - 2, y + (w === 1 ? -1 : 0), o); R.quad(A.moru_leg, x + 2, y + (w === 3 ? -1 : 0), o);
        R.quad(A.moru_body_f, x, y - 3 + bob, o);
        R.quad(A.moru_arm, x - 4 + (atk && p.aimx < 0 ? ex : 0), y - 8 + bob + (w === 3 ? -1 : 0) + (atk && p.aimx < 0 ? ey : 0), o);
        R.quad(A.moru_arm, x + 4 + (atk && p.aimx >= 0 ? ex : 0), y - 8 + bob + (w === 1 ? -1 : 0) + (atk && p.aimx >= 0 ? ey : 0), o);
        R.quad(A[p.blinkT < 0 ? 'moru_head_fb' : 'moru_head_f'], x, y - 8 + bob, o);
        whisk();
      } else if (dir === 'b') {
        R.quad(A.moru_arm, x - 4 + (atk ? ex : 0), y - 9 + bob + (w === 1 ? -1 : 0) + (atk ? ey : 0), o); R.quad(A.moru_arm, x + 4, y - 9 + bob + (w === 3 ? -1 : 0), o);
        R.quad(A.moru_leg, x - 2, y + (w === 3 ? -1 : 0), o); R.quad(A.moru_leg, x + 2, y + (w === 1 ? -1 : 0), o);
        R.quad(A.moru_body_b, x, y - 3 + bob, o);
        R.quad(A.moru_head_b, x, y - 8 + bob, o);
        tail();
      } else {
        const sx = flip ? -1 : 1, st = [2, 0, -2, 0][w];
        tail();
        R.quad(A.moru_arm, x - sx * 1, y - 8 + bob, Object.assign({ r: 0.75, g: 0.75, b: 0.8 }, o));
        R.quad(A.moru_leg, x - sx * st * 0.5 - sx, y + (w === 3 ? -1 : 0), Object.assign({ r: 0.8, g: 0.8, b: 0.85 }, o));
        R.quad(A.moru_leg, x + sx * st * 0.5 + sx, y + (w === 1 ? -1 : 0), o);
        R.quad(A.moru_body_s, x, y - 3 + bob, Object.assign({ flip }, o));
        R.quad(A.moru_head_s, x + sx, y - 8 + bob, Object.assign({ flip }, o));
        R.quad(A.moru_arm, x + sx * 2 + ex, y - 8 + bob + ey, o);
        whisk();
      }
    }
    drawClone(c) {
      const R = this.R, A = WD.Atlas.regions, x = Math.round(c.x), y = Math.round(c.y); if (c.t < 0.4 && (this.tick >> 1) & 1) return;
      const o = { r: 0.38, g: 0.32, b: 0.7, em: 0.5 }; R.quad(A.moru_leg, x - 2, y, o); R.quad(A.moru_leg, x + 2, y, o); R.quad(A.moru_body_f, x, y - 3, o); R.quad(A.moru_head_f, x, y - 8, { r: 0.45, g: 0.38, b: 0.85, em: 1.5 });
    }
    drawEnemy(e, x, y) {
      const R = this.R, A = WD.Atlas.regions; x = Math.round(x); y = Math.round(y);
      const o = { flash: e.flash > 0 ? 0.9 : 0, flip: e.ax < 0 };
      if (e.elite) { o.r = 1.15; o.g = 0.92; o.b = 0.85; }
      const t = this.time + e.seed * 5;
      const wind = e.state === 'windup', atk = e.state === 'attack', stun = e.state === 'stun';
      const shakeX = wind ? ((this.tick >> 1) & 1) : 0;
      if (e.state === 'spawn' && (this.tick & 1)) return;
      if (e.state === 'blinkout' && (this.tick & 2)) return;
      e.anim = e.state;
      const sx = e.ax < 0 ? -1 : 1;
      switch (e.type) {
        case 'rat': case 'brute': {
          const big = e.type === 'brute'; const body = A[big ? 'brute_body' : 'rat_body'], head = A[big ? 'brute_head' : 'rat_head'];
          const w = Math.floor(t * 10) % 2; const cr = wind ? 1 : 0;
          for (let i = 0; i < 4; i++) R.quad(A.rat_tail, x - sx * ((big ? 10 : 6) + i * 2), y - 3 - i + Math.round(Math.sin(t * 4 + i) * 1), o);
          const lx = big ? [-6, -2, 3, 6] : [-3, -1, 2, 4];
          lx.forEach((l, i) => R.quad(A.rat_leg, x + sx * l + ((i + w) % 2 && e.moving ? sx : 0), y + 1, o));
          R.quad(body, x + shakeX, y - 1 + cr, o);
          R.quad(head, x + sx * ((big ? 7 : 5) + (atk ? 2 : 0)) + shakeX, y - (big ? 6 : 3) + cr, o);
          break;
        }
        case 'shroom': R.quad(A['shroom_' + (wind || (Math.floor(t * 4) % 4 === 0 && e.moving) ? 1 : 0)], x + shakeX, y, o); break;
        case 'tickmouse': {
          const w = Math.floor(t * 12) % 2; [-3, 0, 3].forEach((l, i) => R.quad(A.rat_leg, x + sx * l + ((i + w) % 2 && e.moving ? sx : 0), y + 1, Object.assign({}, o, { r: 0.9, g: 0.8, b: 0.4 })));
          R.quad(A.tick_body, x + shakeX, y - 1, o); R.quad(A.tick_head, x + sx * (6 + (atk ? 2 : 0)) + shakeX, y - 2, o); R.quad(A['tick_key' + (Math.floor(t * (wind ? 16 : 6)) % 2)], x - sx * 2, y - 7, o); break;
        }
        case 'ratking': {
          const w = Math.floor(t * 8) % 2; for (let i = 0; i < 6; i++) R.quad(A.rat_tail, x - sx * (14 + i * 2), y - 4 - i + Math.round(Math.sin(t * 4 + i)), o);
          [-9, -4, 5, 10].forEach((l, i) => R.quad(A.rat_leg, x + sx * l + ((i + w) % 2 && e.moving ? sx : 0), y + 1, o));
          R.quad(A.king_body, x + shakeX, y - 1 + (wind ? 1 : 0), o); R.quad(A.king_head, x + sx * (11 + (atk ? 3 : 0)) + shakeX, y - 9 + (wind ? 2 : 0), o); break;
        }
        case 'mole': {
          if (e.under) { R.quad(A.molehill, x + ((this.tick >> 2) & 1), y + 2, { flip: (this.tick >> 3) & 1 }); break; }
          const rise = e.state === 'dig' ? Math.round(e.t / 0.45 * 14) : 0, arm = wind ? -7 : e.state === 'erupt' ? -9 : Math.round(Math.sin(t * 4) * 1.5);
          if (rise) R.quad(A.molehill, x, y + 2);
          R.quad(A.mole_body, x + shakeX, y + rise, o); R.quad(A.mole_head, x + shakeX, y - 14 + rise, o);
          R.quad(A.mole_claw, x - 16, y - 14 + arm + rise, Object.assign({}, o, { flip: false })); R.quad(A.mole_claw, x + 16, y - 14 + arm + rise, Object.assign({}, o, { flip: true })); break;
        }
        case 'candelabra': {
          const lift = wind ? -3 : 0; R.quad(A.candel_arm, x + 5, y - 12 + lift, Object.assign({}, o, { flip: false })); R.quad(A.candel_arm, x - 5, y - 12 + lift, Object.assign({}, o, { flip: true }));
          R.quad(A.candel_body, x + shakeX, y, o); const fl = 'golem_flame' + (Math.floor(t * 8) % 2), big = wind ? { em: 1.5 } : null;
          R.quad(A[fl], x, y - 25, big); R.quad(A[fl], x - 14, y - 24 + lift, big); R.quad(A[fl], x + 14, y - 24 + lift, big); break;
        }
        case 'cuckoo': {
          const hy = y - (e.z || 18) + Math.round(Math.sin(t * 2.4) * 2), flap = Math.round(Math.sin(t * 14) * 3);
          R.quad(A.cuckoo_wing, x + 13, hy - 14 + flap, Object.assign({}, o, { flip: false })); R.quad(A.cuckoo_wing, x - 13, hy - 14 + flap, Object.assign({}, o, { flip: true }));
          R.quad(A.cuckoo_body, x + shakeX, hy, o); R.quad(A.cuckoo_head, x + shakeX, hy - (wind || e.hands ? 28 : 24), o); break;
        }
        case 'slime': { const f = wind ? 1 : atk ? 2 : Math.floor(t * 3) % 3 === 2 ? 1 : 0; R.quad(A['slime_' + f], x + shakeX, y, o); break; }
        case 'moth': {
          const hy = y - 10 + Math.round(Math.sin(t * 5) * 2); const fr = Math.floor(t * 14) % 2;
          R.quad(A['moth_wing' + fr], x - 1, hy, Object.assign({}, o, { flip: true })); R.quad(A['moth_wing' + fr], x + 1, hy, Object.assign({}, o, { flip: false }));
          R.quad(A.moth_body, x, hy, o); break;
        }
        case 'golem': {
          const arm = wind ? -5 : atk ? 2 : Math.round(Math.sin(t * 3));
          R.quad(A.golem_arm, x - 9, y - 11 + arm, o); R.quad(A.golem_arm, x + 9, y - 11 + arm, o);
          R.quad(A.golem_body, x + shakeX, y, o); R.quad(A.golem_head, x + shakeX, y - 12, o);
          R.quad(A['golem_flame' + (Math.floor(t * 8) % 2)], x, y - 21, { em: 1 }); break;
        }
        case 'shade': R.quad(A['shade_' + (Math.floor(t * 6) % 2)], x + shakeX, y - Math.round(Math.sin(t * 2) * 1), o); break;
        case 'sentinel': { const hy = y - 10 + Math.round(Math.sin(t * 2.5) * 2); R.quad(A[wind || atk ? 'book_1' : 'book_0'], x + shakeX, hy, o); break; }
        case 'boss': {
          const hy = y - (e.z || 18) + Math.round(Math.sin(t * 2) * 2);
          const spread = wind || atk || e.state === 'dive';
          const wg = A[spread ? 'owl_wing1' : 'owl_wing0'];
          const flap = spread ? Math.round(Math.sin(t * 12) * 2) : 0;
          R.quad(wg, x - (spread ? 30 : 15), hy - 20 + flap, Object.assign({}, o, { flip: false }));
          R.quad(wg, x + (spread ? 30 : 15), hy - 20 + flap, Object.assign({}, o, { flip: true }));
          R.quad(A.owl_body, x + shakeX, hy, o);
          R.quad(A[stun ? 'owl_head_shut' : 'owl_head'], x + shakeX, hy - 20, o);
          break;
        }
      }
    }

    // ---------------------------------------------------------------- overlay
    drawOverlay(plx, ply) {
      const R = this.R, A = WD.Atlas.regions, cam = R.cam, p = this.player;
      if (!p) return;
      const RED = [1, 0.28, 0.18, 0.9], ORG = [1, 0.62, 0.2, 0.85], BOSS = [1, 0.25, 0.55, 0.95];
      // enemy telegraphs: fill progress == time to impact
      for (const e of this.entities) {
        if (e.dead || !e.tele) continue; const tl = e.tele, prog = clamp(e.t / (tl.dur || e.def.windup), 0, 1);
        const col = e.def.ai === 'boss' || e.def.mini ? BOSS : RED;
        if (tl.type === 'circle') R.shape(0, tl.x, tl.y, col, { rO: tl.r, rI: tl.rI || 0, fill: prog });
        else if (tl.type === 'sector') R.shape(1, tl.x, tl.y, col, { rO: tl.r, rI: 0, fill: prog, dir: tl.dir, half: tl.half });
        else if (tl.type === 'lines') tl.dirs.forEach(d => R.shape(2, tl.x, tl.y, col, { len: tl.len, hw: tl.hw, dir: d, fill: prog }));
        else if (tl.type === 'spots') tl.pts.forEach(q => R.shape(0, q[0], q[1], col, { rO: tl.r || 9, rI: 0, fill: prog }));
        if (tl.spin) tl.dirs.forEach(d => R.shape(1, tl.x, tl.y, [1, 0.6, 0.3, 0.5], { rO: 46, rI: 0, fill: prog, dir: d + tl.spin * 0.3, half: 0.3 })); // which way the hands will sweep
      }
      for (const e of this.entities) if (!e.dead && e.hands) e.hands.forEach(h => { R.shape(2, e.x, e.y, [0.7, 0.92, 1, 1], { len: h.len, hw: 4, dir: h.dir, fill: 1 }); R.shape(2, e.x, e.y, [1, 1, 1, 0.9], { len: h.len, hw: 1.5, dir: h.dir, fill: 1 }); });
      // active beams & rings from enemies
      for (const f of this.fx) {
        if (f.kind === 'beam') { const k = 1 - f.t / f.life; R.shape(2, f.x, f.y, [1, 0.95, 0.6, 1], { len: f.len, hw: f.hw * k + 1, dir: f.dir, fill: 1 }); }
        if (f.kind === 'bolt') { const j = (Math.floor(f.t * 60) % 2 ? 0.06 : -0.06); R.shape(2, f.x, f.y - 5, [0.75, 1, 0.55, 1 - f.t / f.life], { len: f.len, hw: 1.6, dir: f.dir + j, fill: 1 }); R.shape(2, f.x, f.y - 5, [1, 1, 1, 1 - f.t / f.life], { len: f.len, hw: 0.8, dir: f.dir, fill: 1 }); }
        if (f.kind === 'shock') { const r = f.R * (f.t / f.life); R.shape(0, f.x, f.y, [1, 0.35, 0.6, 0.95], { rO: Math.max(2, r), rI: Math.max(0, r - 9), fill: 1 }); }
        if (f.kind === 'ring') { const r = f.R * (0.4 + f.t / f.life); R.shape(0, f.x, f.y, f.col.concat([1 - f.t / f.life]), { rO: r, rI: r - 2, fill: 1 }); }
        if (f.kind === 'pulse') { const r = f.R * Math.min(1, f.t / (f.life * 0.6)); R.shape(0, f.x, f.y, [0.7, 1, 0.55, 1 - f.t / f.life], { rO: r, rI: r - 2, fill: 1 }); }
        if (f.kind === 'spawn') { const k = clamp(f.t / f.life, 0, 1); R.shape(0, f.x, f.y, [0.75, 0.6, 1, 0.7], { rO: 4 + 6 * k, rI: 0, fill: k }); }
        if (f.kind === 'after') R.shape(0, f.x, f.y, [0.5, 0.9, 1, 0.7], { rO: f.r, rI: 0, fill: f.t / f.life });
      }
      for (const c of this.clouds) R.shape(0, c.x, c.y, [0.55, 1, 0.55, 0.4], { rO: c.r, rI: 0, fill: 0 });
      // trap telegraphs (revealed or arming)
      for (const t of this.traps) {
        if (t.hidden && !this.dev.showTraps) continue;
        if (t.state === 'arm') R.shape(t.type !== 'spike' ? 0 : 2, t.type !== 'spike' ? t.x : t.x - 8, t.y, ORG, t.type !== 'spike' ? { rO: 22, rI: 0, fill: t.prog } : { len: 16, hw: 8, dir: 0, fill: t.prog });
        else if (t.type === 'vent' && t.state === 'warn') R.shape(2, t.x - 8, t.y, ORG, { len: 16, hw: 8, dir: 0, fill: t.prog });
        else if (!t.hidden || this.dev.showTraps) { // subtle corner marks keep revealed traps readable under any lighting
          const x = t.tx * 16, y = t.ty * 16, c = t.hidden ? { r: 1, g: 0, b: 1, a: 0.8 } : { r: 1, g: 0.7, b: 0.3, a: 0.55 };
          [[0, 0], [15, 0], [0, 15], [15, 15]].forEach(([a, b]) => R.quad(A.px, x + a, y + b, c));
        }
      }
      // whisker hint: twitching marker pointing to the sensed hidden trap
      if (this.secretNear && this.state === 'play' && (this.tick >> 3) & 1) {
        const a = Math.atan2(this.secret.y - ply, this.secret.x - plx);
        for (let i = 0; i < 3; i++) R.quad(A.px, plx + Math.round(Math.cos(a) * (13 + i * 2)), ply - 6 + Math.round(Math.sin(a) * (13 + i * 2)), { r: 1, g: 0.82, b: 0.3 });
      }
      if (p.senseTarget && this.state === 'play') {
        const a = Math.atan2(p.senseTarget.y - ply, p.senseTarget.x - plx);
        if ((this.tick >> 3) & 1) for (let i = 0; i < 3; i++) R.quad(A.px, plx + Math.round(Math.cos(a) * (13 + i)), ply - 6 + Math.round(Math.sin(a) * (13 + i)), { r: 0.75, g: 1, b: 0.55 });
      }
      // enemy HP bars, elite crowns, stun stars
      for (const e of this.entities) {
        if (e.dead || e.def.ai === 'boss' || e.def.mini && e.state !== 'stun') continue; const x = Math.round(e.x), top = Math.round(e.y - (e.fly ? 24 : 18) - e.r);
        if (e.hp < e.maxHp && !e.def.mini) { const w = e.elite ? 16 : 10; R.quad(A.px, x - w / 2, top, { w, h: 2, r: 0.1, g: 0.05, b: 0.1, a: 0.8 }); R.quad(A.px, x - w / 2, top, { w: Math.max(1, Math.round(w * e.hp / e.maxHp)), h: 2, r: 1, g: 0.35, b: 0.3 }); }
        if (e.elite) [[0, -3], [-2, -4], [2, -4], [0, -5]].forEach(([a, b]) => R.quad(A.px, x + a, top + b, { r: 1, g: 0.8, b: 0.2 }));
        if (e.state === 'stun') for (let i = 0; i < 3; i++) { const a = this.time * 6 + i * 2.1; R.quad(A.px, x + Math.round(Math.cos(a) * 6), top - 2 + Math.round(Math.sin(a) * 2), { r: 1, g: 1, b: 0.5 }); }
      }
      // particles
      for (const q of this.parts) { const k = Math.min(1, q.life * 3); R.quad(A.px, Math.round(q.x), Math.round(q.y), { r: q.col[0], g: q.col[1], b: q.col[2], a: q.dim ? k * 0.6 : k }); }
      // reward orb (unlit marker so it always reads)
      for (const k of this.pickups) if (k.kind === 'reward') { const yy = k.y - 8 - Math.round(Math.sin(k.t * 4) * 2); R.shape(0, k.x, yy, k.rare ? [1, 0.8, 0.3, 1] : [0.7, 0.85, 1, 1], { rO: 5, rI: 0, fill: 1 }); R.quad(A.px, k.x - 1, yy - 2, { w: 2, h: 2 }); }
      // dev: hitboxes / graph / anim states
      if (this.dev.hitbox) {
        R.shape(0, p.x, p.y, [0.3, 1, 0.3, 0.9], { rO: p.r, rI: p.r - 1, fill: 1 });
        for (const e of this.entities) if (!e.dead) R.shape(0, e.x, e.y, [1, 0.3, 0.3, 0.9], { rO: e.r, rI: e.r - 1, fill: 1 });
        const la = this.lastAttack; if (la && this.time - la.t < 0.25) R.shape(la.half >= Math.PI ? 0 : 1, la.x, la.y, [0.3, 0.8, 1, 0.9], { rO: la.R, rI: 0, fill: 1, dir: la.dir, half: la.half });
        for (const pr of this.projs) R.shape(0, pr.x, pr.y, [1, 1, 0.3, 0.9], { rO: pr.r, rI: 0, fill: 1 });
        for (let ty = Math.floor(cam[1] / 16); ty < cam[1] / 16 + 15; ty++) for (let tx = Math.floor(cam[0] / 16); tx < cam[0] / 16 + 25; tx++) if (this.inb(tx, ty) && this.gate[ty * this.W + tx]) R.shape(2, tx * 16, ty * 16 + 8, [1, 1, 0, 0.6], { len: 16, hw: 8, dir: 0, fill: 0 });
      }
      if (this.dev.graph) {
        const Z = this.Z;
        Z.edges.forEach(e => { const a = Z.rooms[e.a], b = Z.rooms[e.b]; const ax = (a.cx + 0.5) * 16, ay = (a.cy + 0.5) * 16, bx = (b.cx + 0.5) * 16, by = (b.cy + 0.5) * 16;
          R.shape(2, ax, ay, e.kind === 'main' ? [1, 0.9, 0.3, 0.9] : e.kind === 'shortcut' ? [1, 0.3, 1, 0.9] : [0.5, 0.8, 1, 0.8], { len: len(bx - ax, by - ay), hw: e.kind === 'main' ? 2 : 1, dir: Math.atan2(by - ay, bx - ax), fill: 1 }); });
        Z.rooms.forEach(r => { const c = WD.ROLE_COLOR[r.role] || [1, 1, 1]; R.shape(0, (r.cx + 0.5) * 16, (r.cy + 0.5) * 16, c.concat([1]), { rO: 7, rI: 0, fill: 1 }); });
      }
      this.drawHud();
    }
    drawHud() {
      const R = this.R, A = WD.Atlas.regions, cam = R.cam, p = this.player;
      if (this.state === 'title' || this.state === 'victory' || !p) return;
      const H = (rg, x, y, o) => R.quad(rg, cam[0] + x, cam[1] + y, o);
      const rect = (x, y, w, h, c) => R.quad(A.px, cam[0] + x, cam[1] + y, { w, h, r: c[0], g: c[1], b: c[2], a: c[3] == null ? 1 : c[3] });
      // hearts
      for (let i = 0; i < p.maxHp; i++) H(A[i < p.hp ? 'heart_full' : 'heart_empty'], 6 + i * 10, 6);
      // whisker pulse cooldown
      const pmax = 7 - 1.5 * this.lvl('widesense') - (p.pulseBonus || 0);
      const pk = p.pulse.cd <= 0 ? 1 : 1 - p.pulse.cd / pmax;
      H(A.whisker_icon, 6, 17, pk >= 1 ? null : { r: 0.45, g: 0.45, b: 0.5 });
      rect(22, 21, 30, 3, [0.1, 0.1, 0.15, 0.9]); rect(22, 21, Math.round(30 * pk), 3, pk >= 1 ? [0.7, 1, 0.5] : [0.4, 0.6, 0.4]);
      // roll charges
      const maxCh = 1 + this.lvl('twinroll');
      for (let i = 0; i < maxCh; i++) rect(56 + i * 6, 20, 4, 4, i < p.roll.charges ? [0.55, 0.85, 1] : [0.2, 0.25, 0.3]);
      if (p.critT > 0) rect(6, 40, Math.round(40 * p.critT / 1.5), 2, [1, 0.5, 0.3]);
      if (p.huntT > 0) rect(6, 43, Math.round(40 * p.huntT / 3), 2, [0.8, 1, 0.4]);
      const num = (n, x, y, o) => { for (const ch of String(n)) { H(A['d' + ch], x, y, o); x += 4; } return x; };
      H(A.shard, 10, 34); num(p.shards, 17, 30, { r: 0.88, g: 0.78, b: 1 });
      // shop price tags
      const cr = this.curRoom >= 0 ? this.rooms[this.curRoom] : null;
      if (cr && cr.def.role === 'shop' && cr.stock) cr.stock.forEach(it => { if (it.sold) return; const s = String(it.price), ok = p.shards >= it.price; num(s, Math.round(it.x - cam[0] - s.length * 2), Math.round(it.y - cam[1] + 3), ok ? { r: 1, g: 0.95, b: 0.7 } : { r: 0.75, g: 0.4, b: 0.45 }); });
      // way down: edge arrow towards the opened stairs
      const ex = this.Z.rooms.find(r => r.stairs);
      if (ex && this.rooms[ex.id].cleared && this.state === 'play') {
        const sx = (ex.stairs.x + 0.5) * 16 - cam[0], sy = (ex.stairs.y + 0.5) * 16 - cam[1], dx = sx - R.VW / 2, dy = sy - R.VH / 2;
        const k = Math.max(Math.abs(dx) / (R.VW / 2 - 14), Math.abs(dy) / (R.VH / 2 - 14)), on = k <= 1, b2 = (this.tick >> 4) & 1;
        const ax = on ? sx : R.VW / 2 + dx / k, ay = on ? sy - 24 - b2 * 2 : R.VH / 2 + dy / k, a = on ? Math.PI / 2 : Math.atan2(dy, dx);
        for (let i = 0; i < 6; i++) for (let j = -i; j <= i; j++) { const qx = 4 - i, qy = j * 0.8; rect(Math.round(ax + Math.cos(a) * qx - Math.sin(a) * qy), Math.round(ay + Math.sin(a) * qx + Math.cos(a) * qy), 1, 1, b2 ? [0.7, 0.9, 1] : [0.45, 0.7, 0.95]); }
      }
      // minimap
      this.drawMinimap(H, rect);
      // boss bar
      const b = this.boss;
      if (b && !b.dead && b.state !== 'spawn') {
        const w = 200, x = (R.VW - w) / 2, y = R.VH - 14;
        rect(x - 1, y - 1, w + 2, 6, [0.05, 0.03, 0.08, 0.95]); rect(x, y, Math.round(w * Math.max(0, b.hp) / b.maxHp), 4, b.phase === 2 ? [1, 0.3, 0.6] : [0.85, 0.7, 1]);
        rect(x + w / 2, y, 1, 4, [1, 1, 1, 0.6]);
      }
    }
    drawMinimap(H, rect) {
      const Z = this.Z, R = this.R, big = this.mapBig;
      const maxW = big ? 240 : 78, maxH = big ? 170 : 58;
      const s = Math.min(maxW / Z.W, maxH / Z.H);
      const ox = big ? Math.round((R.VW - Z.W * s) / 2) : R.VW - Math.round(Z.W * s) - 5, oy = big ? Math.round((R.VH - Z.H * s) / 2) : 5;
      rect(ox - 2, oy - 2, Math.round(Z.W * s) + 4, Math.round(Z.H * s) + 4, [0.02, 0.02, 0.05, big ? 0.85 : 0.55]);
      Z.edges.forEach(e => {
        if (!(this.rooms[e.a].visited || this.rooms[e.b].visited)) return;
        const sc = this.shortcuts.find(q => q.e === e);
        e.cells.forEach(([x, y], i) => { if (i % 2) return; rect(ox + Math.floor(x * s), oy + Math.floor(y * s), 1, 1, sc && !sc.open ? [0.8, 0.4, 0.9, 0.8] : [0.5, 0.5, 0.55, 0.8]); });
      });
      Z.rooms.forEach((r, i) => {
        const rs = this.rooms[i]; if (!rs.seen && !this.dev.graph) return;
        const c = WD.ROLE_COLOR[r.role] || [1, 1, 1]; const k = rs.visited ? 1 : 0.45;
        const showRole = rs.visited || r.role === 'exit' || r.role === 'boss';
        const col = showRole ? [c[0] * k, c[1] * k, c[2] * k, 0.9] : [0.4, 0.4, 0.45, 0.7];
        rect(ox + Math.floor(r.x * s), oy + Math.floor(r.y * s), Math.max(2, Math.round(r.w * s)), Math.max(2, Math.round(r.h * s)), rs.cleared || !rs.visited ? col : [1, 0.3, 0.25, 0.9]);
        if (i === this.curRoom) rect(ox + Math.floor((r.cx) * s), oy + Math.floor(r.cy * s), 1, 1, [1, 1, 1]);
      });
      if ((this.tick >> 4) & 1) { const p = this.player; rect(ox + Math.floor(p.x / 16 * s) - 1, oy + Math.floor(p.y / 16 * s) - 1, 3, 3, [1, 1, 1]); }
    }
  }

  // ==================================================================== AI behaviours (reusable by data "ai" key)
  const AIS = {
    lunger(e, ux, uy, d, slow) {
      const D = e.def;
      if (e.state === 'chase') {
        this.chase(e, ux, uy, d, D.speed * slow * (e.elite ? 1.2 : 1));
        if (d < D.range && e.cd <= 0) { e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); e.ax = ux; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: [e.dir], len: D.lunge * D.lungeT + 8, hw: e.r + 1 }); this.A.sfx('windup'); }
      } else if (e.state === 'windup') { e.tele.x = e.x; e.tele.y = e.y; if (e.t >= D.windup) { e.state = 'attack'; e.t = 0; e.tele = null; } }
      else if (e.state === 'attack') {
        const sp = D.lunge * DT; this.moveEnt(e, Math.cos(e.dir) * sp, 0); this.moveEnt(e, 0, Math.sin(e.dir) * sp);
        if (len(this.player.x - e.x, this.player.y - e.y) < e.r + this.player.r + 2) this.hurtPlayer(1, e.x, e.y);
        if (e.t >= D.lungeT) {
          if (D.chain && (e.chained || 0) < D.chain) { e.chained = (e.chained || 0) + 1; e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); e.ax = ux; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: [e.dir], len: D.lunge * D.lungeT + 8, hw: e.r + 1 }); this.A.sfx('windup'); }
          else { e.chained = 0; e.state = 'recover'; e.t = 0; }
        }
      } else if (e.state === 'recover') { if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (0.7 + this.rng() * 0.6); } }
    },
    brute(e, ux, uy, d, slow) {
      const D = e.def, R = D.slamR + (e.elite ? 8 : 0);
      if (e.state === 'chase') {
        this.chase(e, ux, uy, d, D.speed * slow);
        if (d < D.range && e.cd <= 0) { e.state = 'windup'; e.t = 0; this.tele(e, { type: 'circle', x: e.x, y: e.y, r: R, dur: D.windup * (e.elite ? 0.9 : 1) }); this.A.sfx('windup'); }
      } else if (e.state === 'windup') { e.kx = e.ky = 0; if (e.t >= e.tele.dur) {
        const cx = e.tele.x, cy = e.tele.y;
        e.state = 'attack'; e.t = 0; e.tele = null; this.A.sfx('slam'); this.shake = 6;
        this.fx.push({ kind: 'ring', x: cx, y: cy, t: 0, life: 0.25, R, col: [1, 0.6, 0.3] }); this.dust(cx, cy, 10);
        if (len(this.player.x - cx, this.player.y - cy) < R + this.player.r) this.hurtPlayer(1, cx, cy);
        if (e.elite) for (let i = 0; i < 8; i++) this.shoot(e, i * TAU / 8 + this.rng() * 0.2, e.type === 'golem' ? 'proj_ember' : 'proj_drop', 85);
      } }
      else if (e.state === 'attack') { if (e.t > 0.15) { e.state = 'recover'; e.t = 0; } }
      else if (e.state === 'recover') { if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd; } }
    },
    spitter(e, ux, uy, d, slow) {
      const D = e.def;
      if (e.state === 'chase') {
        if (d > D.range) this.chase(e, ux, uy, d, D.speed * slow); else if (d < 56) this.chase(e, ux, uy, d, D.speed * slow, 56); else e.moving = false;
        e.ax = ux;
        if (d < D.range + 20 && e.cd <= 0) { e.state = 'windup'; e.t = 0; const a = Math.atan2(uy, ux); const n = D.shots + (e.elite ? 2 : 0); e.dirs = []; for (let i = 0; i < n; i++) e.dirs.push(a + (i - (n - 1) / 2) * 0.32); this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: e.dirs, len: 70, hw: 3 }); this.A.sfx('windup'); }
      } else if (e.state === 'windup') { if (e.t >= D.windup) { e.state = 'recover'; e.t = 0; e.tele = null; e.dirs.forEach(a => this.shoot(e, a, D.proj, D.pspeed)); this.A.sfx('shoot'); } }
      else if (e.state === 'recover') { if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (0.8 + this.rng() * 0.4); } }
    },
    orbiter(e, ux, uy, d, slow) {
      const D = e.def;
      if (e.state === 'chase') {
        const want = 72, tang = Math.sin(e.seed * 7) > 0 ? 1 : -1;
        const rx = ux * (d - want) / want, ry = uy * (d - want) / want;
        let mx = rx - uy * tang, my = ry + ux * tang; const m = len(mx, my) || 1;
        this.moveEnt(e, mx / m * D.speed * slow * DT, 0); this.moveEnt(e, 0, my / m * D.speed * slow * DT); e.ax = ux;
        if (e.cd <= 0 && d < D.range + 40) { e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: e.elite ? [e.dir - 0.25, e.dir, e.dir + 0.25] : [e.dir], len: 80, hw: 3 }); }
      } else if (e.state === 'windup') { e.tele.x = e.x; e.tele.y = e.y; if (e.t >= D.windup) { e.state = 'recover'; e.t = 0; e.tele.dirs.forEach(a => this.shoot(e, a, D.proj, D.pspeed)); e.tele = null; this.A.sfx('shoot'); } }
      else if (e.state === 'recover') { if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (0.8 + this.rng() * 0.5); } }
    },
    blinker(e, ux, uy, d, slow) {
      const D = e.def, p = this.player;
      if (e.state === 'chase') {
        this.chase(e, ux, uy, d, D.speed * slow * 0.6, 40);
        if (e.cd <= 0) {
          e.dest = null;
          // pick a destination beside/behind the player; preview it with an ink pool
          for (let k = 0; k < 8; k++) {
            const a = Math.atan2(-p.aimy, -p.aimx) + (this.rng() - 0.5) * 1.6, r = 26 + this.rng() * 8;
            const tx = p.x + Math.cos(a) * r, ty = p.y + Math.sin(a) * r;
            if (!this.blocked(Math.floor(tx / TS), Math.floor(ty / TS), false) && this.roomAtPx(tx, ty) === e.room) { e.dest = [tx, ty]; break; }
          }
          if (e.dest) { e.state = 'blinkout'; e.t = 0; this.tele(e, { type: 'circle', x: e.dest[0], y: e.dest[1], r: 8, dur: 0.4 }); } else e.cd = 0.5;
        }
      } else if (e.state === 'blinkout') {
        if (e.t >= 0.4) { e.x = e.px = e.dest[0]; e.y = e.py = e.dest[1]; e.dest = null; const pdx = p.x - e.x, pdy = p.y - e.y; e.dir = Math.atan2(pdy, pdx); e.ax = Math.cos(e.dir);
          e.state = 'windup'; e.t = 0; this.tele(e, { type: 'sector', x: e.x, y: e.y, r: D.arcR + (e.elite ? 8 : 0), dir: e.dir, half: 1.0 }); this.A.sfx('windup'); }
      } else if (e.state === 'windup') { e.kx = e.ky = 0; if (e.t >= D.windup) {
        const ox = e.tele.x, oy = e.tele.y;
        e.state = 'attack'; e.t = 0; this.fx.push({ kind: 'slash', x: ox, y: oy - 3, dir: e.dir, t: 0, life: 0.15, R: D.arcR });
        if (inSector(p.x, p.y, ox, oy, D.arcR + (e.elite ? 8 : 0) + p.r, e.dir, 1.0)) this.hurtPlayer(1, e.x, e.y);
        e.tele = null; } }
      else if (e.state === 'attack') { if (e.t > 0.15) { e.state = 'recover'; e.t = 0; } }
      else if (e.state === 'recover') { if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (0.8 + this.rng() * 0.5); } }
    },
    beamer(e, ux, uy, d, slow) {
      const D = e.def, p = this.player;
      if (e.state === 'chase') {
        if (d > 130) this.chase(e, ux, uy, d, D.speed * slow); else if (d < 80) this.chase(e, ux, uy, d, D.speed * slow, 80);
        e.ax = ux;
        if (e.cd <= 0 && d < D.range) { e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); const ds = e.elite ? [e.dir - 0.45, e.dir, e.dir + 0.45] : [e.dir]; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: ds, len: this.raycastLen(e.x, e.y, e.dir, D.beamLen), hw: D.beamW + 2 }); this.A.sfx('windup'); }
      } else if (e.state === 'windup') {
        // tracks for the first 55% then locks: the lock is the cue to roll
        if (e.t < D.windup * 0.55) { const a = Math.atan2(p.y - e.y, p.x - e.x); const da = angDiff(a, e.dir); e.dir += clamp(da, -1.6 * DT, 1.6 * DT); e.tele.dirs = e.elite ? [e.dir - 0.45, e.dir, e.dir + 0.45] : [e.dir]; e.tele.len = this.raycastLen(e.x, e.y, e.dir, D.beamLen); }
        if (e.t >= D.windup) { e.state = 'attack'; e.t = 0; e.beams = e.tele.dirs.map(a => ({ dir: a, len: this.raycastLen(e.x, e.y, a, D.beamLen) })); e.tele = null; this.A.sfx('beam');
          e.beams.forEach(b => this.fx.push({ kind: 'beam', x: e.x, y: e.y, dir: b.dir, len: b.len, hw: D.beamW, t: 0, life: 0.35 })); }
      } else if (e.state === 'attack') {
        e.beams.forEach(b => { if (inLine(p.x, p.y, e.x, e.y, b.dir, b.len, D.beamW + p.r)) this.hurtPlayer(1, e.x, e.y); });
        if (e.t > 0.35) { e.state = 'recover'; e.t = 0; }
      } else if (e.state === 'recover') { if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (0.8 + this.rng() * 0.4); } }
    },
    // ---- minibosses: chase -> pick(pattern) -> windup(telegraph) -> strike -> recover
    ratking(e, ux, uy, d, slow) {
      const D = e.def, p = this.player, fast = e.hp < e.maxHp * 0.5 ? 0.85 : 1;
      if (e.state === 'chase') {
        this.chase(e, ux, uy, d, D.speed * slow);
        if (e.cd <= 0) {
          const adds = this.entities.filter(o => !o.dead && o !== e).length; let k = ['charge', 'slam', 'call', 'charge', 'slam'][e.pattern++ % 5];
          if (k === 'call' && adds >= 3) k = 'charge'; if (k === 'slam' && d > 60) k = 'charge';
          e.atk = k; e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); e.ax = ux; this.A.sfx('windup');
          if (k === 'slam') this.tele(e, { type: 'circle', x: e.x, y: e.y, r: D.slamR, dur: D.windup * fast });
          if (k === 'charge') { e.runLen = this.raycastLen(e.x, e.y, e.dir, 170); this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: [e.dir], len: e.runLen, hw: e.r + 2, dur: 0.8 * fast }); }
          if (k === 'call') this.tele(e, { type: 'spots', pts: this.spotsNear(e, 2, 46), r: 9, dur: 0.8 });
        }
      } else if (e.state === 'windup') {
        e.kx = e.ky = 0; if (e.t < e.tele.dur) return; const tl = e.tele; e.tele = null; e.t = 0;
        if (e.atk === 'slam') { this.slamAt(tl.x, tl.y, tl.r, [1, 0.6, 0.3]); e.state = 'recover'; }
        else if (e.atk === 'charge') { e.state = 'attack'; e.ran = 0; }
        else { tl.pts.forEach(q => this.summon('rat', q, e.room)); e.state = 'recover'; }
      } else if (e.state === 'attack') {
        const sp = 310 * DT; e.ran += sp; const hit = this.moveEnt(e, Math.cos(e.dir) * sp, 0) | this.moveEnt(e, 0, Math.sin(e.dir) * sp);
        if (len(p.x - e.x, p.y - e.y) < e.r + p.r) this.hurtPlayer(1, e.x, e.y); this.dust(e.x, e.y, 1);
        if (hit || e.ran >= e.runLen) { e.state = 'recover'; e.t = 0; if (hit) { this.shake = 5; this.A.sfx('slam'); } }
      } else if (e.t >= D.recover * fast) { e.state = 'chase'; e.t = 0; e.cd = D.cd * fast; }
    },
    // Mole King: untouchable underground, but a whisker pulse drags him out (whiskerPulse -> stagger)
    mole(e, ux, uy, d, slow) {
      const D = e.def, p = this.player, rage = e.hp < e.maxHp * 0.5;
      if (e.state === 'chase') {
        this.chase(e, ux, uy, d, D.speed * slow);
        if (e.cd <= 0) {
          if (e.pattern++ % 3 === 2) {
            e.atk = 'throw'; e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); const n = rage ? 7 : 5;
            this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: Array.from({ length: n }, (_, i) => e.dir + (i - (n - 1) / 2) * 0.27), len: 110, hw: 4, dur: 0.75 }); this.A.sfx('windup');
          } else { e.state = 'dig'; e.t = 0; e.burrows = rage ? 2 : 1; this.A.sfx('dig'); }
        }
      } else if (e.state === 'dig') { if ((this.tick & 3) === 0) this.burst(e.x, e.y, [0.5, 0.38, 0.3], 2); if (e.t >= 0.45) { e.state = 'burrow'; e.t = 0; e.under = true; e.kx = e.ky = 0; } }
      else if (e.state === 'burrow') {
        const sp = (rage ? 112 : 96) * slow * DT; if (d > 4) { this.moveEnt(e, ux * sp, 0); this.moveEnt(e, 0, uy * sp); }
        if ((this.tick % 5) === 0) { this.burst(e.x, e.y, [0.55, 0.42, 0.33], 1); if ((this.tick % 20) === 0) this.A.sfx('dig'); }
        if ((e.t > 0.7 && d < 14) || e.t > 2.4) { e.atk = 'erupt'; e.state = 'windup'; e.t = 0; this.tele(e, { type: 'circle', x: e.x, y: e.y, r: D.slamR, dur: D.windup }); this.A.sfx('windup'); }
      } else if (e.state === 'windup') {
        if (e.t < e.tele.dur) return; const tl = e.tele; e.tele = null; e.t = 0;
        if (e.atk === 'throw') { tl.dirs.forEach(a => this.shoot(e, a, 'proj_dirt', 120, { light: null, r: 4 })); this.A.sfx('shoot'); e.state = 'recover'; return; }
        this.slamAt(tl.x, tl.y, tl.r, [0.75, 0.55, 0.4]); this.burst(e.x, e.y, [0.55, 0.42, 0.33], 22, true);
        if (--e.burrows > 0) { e.state = 'burrow'; } else { e.under = false; e.state = 'recover'; }
      } else if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (rage ? 0.6 : 1); }
    },
    candelabra(e, ux, uy, d, slow) {
      const D = e.def, p = this.player, rage = e.hp < e.maxHp * 0.5;
      if (e.state === 'chase') {
        this.chase(e, ux, uy, d, D.speed * slow, 40);
        if (e.cd <= 0) {
          e.atk = ['ring', 'pillars', 'ring', 'pillars', 'slam'][e.pattern++ % 5]; if (e.atk === 'slam' && d > 56) e.atk = 'pillars';
          e.state = 'windup'; e.t = 0; this.A.sfx('windup'); this.aimCandle(e, p, rage);
        }
      } else if (e.state === 'windup') {
        e.kx = e.ky = 0; if (e.t < e.tele.dur) return; const tl = e.tele; e.tele = null; e.t = 0;
        if (e.atk === 'ring') { tl.dirs.forEach(a => this.shoot(e, a, 'proj_ember', 88)); this.A.sfx('shoot'); e.volleys = (e.volleys || 0) + 1; if (e.volleys < (rage ? 3 : 2)) { e.state = 'windup'; this.aimCandle(e, p, rage); return; } e.volleys = 0; }
        else if (e.atk === 'slam') this.slamAt(tl.x, tl.y, tl.r, [1, 0.6, 0.3]);
        else { this.A.sfx('slam'); this.shake = 4; tl.pts.forEach(q => { this.fx.push({ kind: 'flame', x: q[0], y: q[1], t: 0, life: 0.5 }); this.burst(q[0], q[1], [1, 0.6, 0.2], 8, true); }); if (tl.pts.some(q => len(p.x - q[0], p.y - q[1]) < tl.r + p.r * 0.5)) this.hurtPlayer(1, p.x, p.y + 1); }
        e.state = 'recover';
      } else if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (rage ? 0.6 : 1); }
    },
    cuckoo(e, ux, uy, d, slow) {
      const D = e.def, p = this.player, rage = e.hp < e.maxHp * 0.5;
      if (e.state === 'chase') {
        if (d > 95) this.chase(e, ux, uy, d, D.speed * slow); else if (d < 45) this.chase(e, ux, uy, d, D.speed * slow, 45); e.ax = ux;
        if (e.cd <= 0) {
          e.atk = ['hands', 'fan', 'hands', 'fan', 'dive'][e.pattern++ % 5]; e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux); this.A.sfx('windup');
          if (e.atk === 'hands') { const s = e.pattern % 4 < 2 ? 1 : -1, a0 = e.dir + s * 0.9, n = rage ? 3 : 2; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: Array.from({ length: n }, (_, i) => a0 + i * TAU / n), len: 150, hw: 6, spin: s, dur: D.windup }); }
          if (e.atk === 'fan') { const n = rage ? 7 : 5; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: Array.from({ length: n }, (_, i) => e.dir + (i - (n - 1) / 2) * 0.26), len: 120, hw: 4, dur: 0.85 }); }
          if (e.atk === 'dive') { e.runLen = this.raycastLen(e.x, e.y, e.dir, 190); this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: [e.dir], len: e.runLen, hw: e.r + 2, dur: 0.9 }); }
        }
      } else if (e.state === 'windup') {
        e.kx = e.ky = 0; if (e.t < e.tele.dur) return; const tl = e.tele; e.tele = null; e.t = 0;
        if (e.atk === 'fan') { tl.dirs.forEach(a => this.shoot(e, a, 'proj_feather', 150)); this.A.sfx('shoot'); e.state = 'recover'; }
        else if (e.atk === 'dive') { e.state = 'dive'; e.ran = 0; }
        else { e.state = 'sweep'; e.spin = tl.spin; e.hands = tl.dirs.map(a => ({ dir: a, len: 0 })); this.A.sfx('beam'); }
      } else if (e.state === 'sweep') {
        e.kx = e.ky = 0;
        e.hands.forEach(h => { h.dir += e.spin * (rage ? 1.05 : 0.85) * DT; h.len = this.raycastLen(e.x, e.y, h.dir, 150); if (inLine(p.x, p.y, e.x, e.y, h.dir, h.len, 3 + p.r)) this.hurtPlayer(1, e.x, e.y); });
        if (e.t >= 2.6) { e.hands = null; e.state = 'recover'; e.t = 0; }
      } else if (e.state === 'dive') {
        const sp = 300 * DT; e.ran += sp; e.z = 6; const hit = this.moveEnt(e, Math.cos(e.dir) * sp, 0) | this.moveEnt(e, 0, Math.sin(e.dir) * sp);
        if (len(p.x - e.x, p.y - e.y) < e.r + p.r) this.hurtPlayer(1, e.x, e.y);
        if (hit || e.ran >= e.runLen) { e.state = 'recover'; e.t = -0.6; this.shake = 4; }
      } else { if (e.t > 0) e.z += (18 - e.z) * 0.1; if (e.t >= D.recover) { e.state = 'chase'; e.t = 0; e.cd = D.cd * (rage ? 0.6 : 1); } }
    },
    boss(e, ux, uy, d, slow) {
      const D = e.def, p = this.player;
      if (e.phase === 1 && e.hp < e.maxHp * 0.5) {
        e.phase = 2; this.darkness = 1; this.A.sfx('bossroar'); this.shake = 8; this.toast('노크턴이 빛을 삼켰다 — 수염 파동으로 잠시 밝힐 수 있다');
        e.state = 'recover'; e.t = 0; e.tele = null;
      }
      const fast = e.phase === 2 ? 0.85 : 1;
      if (e.state === 'chase') {
        // drift to a mid distance while choosing an attack
        if (d > 120) this.chase(e, ux, uy, d, D.speed); else if (d < 60) this.chase(e, ux, uy, d, D.speed, 60);
        e.ax = ux;
        if (e.cd <= 0) {
          const pat = e.phase === 1 ? ['fan', 'dive', 'rings', 'fan', 'dive', 'rings'] : ['fan', 'dive', 'summon', 'rings', 'dive', 'fan'];
          e.atk = pat[e.pattern++ % pat.length];
          if (e.atk === 'summon' && this.entities.filter(o => !o.dead && o.type === 'moth').length >= 3) e.atk = 'fan';
          e.state = 'windup'; e.t = 0; e.dir = Math.atan2(uy, ux);
          if (e.atk === 'fan') { const n = e.phase === 2 ? 7 : 5; const dirs = []; for (let i = 0; i < n; i++) dirs.push(e.dir + (i - (n - 1) / 2) * 0.24); this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs, len: 150, hw: 4, dur: 0.95 * fast }); }
          if (e.atk === 'dive') { const L = this.raycastLen(e.x, e.y, e.dir, 260); e.diveLen = L; this.tele(e, { type: 'lines', x: e.x, y: e.y, dirs: [e.dir], len: L, hw: e.r + 2, dur: 1.05 * fast }); }
          if (e.atk === 'rings') this.tele(e, { type: 'circle', x: e.x, y: e.y, r: 120, rI: 0, dur: 0.85 * fast });
          if (e.atk === 'summon') { const pts = []; for (let i = 0; i < 3; i++) { const a = this.rng() * TAU; pts.push([e.x + Math.cos(a) * 50, e.y + Math.sin(a) * 40]); } this.tele(e, { type: 'spots', pts, dur: 0.8 }); }
          this.A.sfx('windup');
        }
      } else if (e.state === 'windup') {
        if (e.t >= e.tele.dur) {
          const tl = e.tele; e.tele = null; e.t = 0;
          if (e.atk === 'fan') { tl.dirs.forEach(a => this.shoot(e, a, 'proj_feather', 165)); this.A.sfx('shoot'); e.state = 'recover'; }
          else if (e.atk === 'dive') { e.state = 'dive'; e.diveT = 0; this.A.sfx('bossroar'); }
          else if (e.atk === 'rings') { this.fx.push({ kind: 'shock', x: tl.x, y: tl.y, t: 0, life: 0.9, R: 120 }); this.A.sfx('slam'); this.shake = 6; e.ringT = 0; e.state = 'recover'; e.ring = { x: tl.x, y: tl.y, t: 0 }; }
          else if (e.atk === 'summon') { tl.pts.forEach(q => { const tx = Math.floor(q[0] / TS), ty = Math.floor(q[1] / TS); if (!this.blocked(tx, ty, true) && this.roomAtPx(q[0], q[1]) === e.room) this.makeEnemy({ type: 'moth', x: tx, y: ty }, e.room); }); e.state = 'recover'; }
        }
      } else if (e.state === 'dive') {
        const sp = 330 * DT; e.diveT += sp; e.z = 6;
        const hit = this.moveEnt(e, Math.cos(e.dir) * sp, 0) | this.moveEnt(e, 0, Math.sin(e.dir) * sp);
        if (len(p.x - e.x, p.y - e.y) < e.r + p.r) this.hurtPlayer(1, e.x, e.y);
        if (hit || e.diveT >= e.diveLen) { e.state = 'recover'; e.t = 0; this.shake = 5; this.dust(e.x, e.y, 12); e.landed = 0.9; }
      } else if (e.state === 'recover') {
        e.z += ((e.landed > 0 ? 6 : 18) - e.z) * 0.1; e.landed -= DT;
        if (e.t >= D.recover + (e.landed > 0 ? 0.6 : 0)) { e.state = 'chase'; e.t = 0; e.cd = (e.phase === 2 ? 0.5 : 0.8); }
      }
      if (e.state === 'stun') e.z = 4;
      // expanding shock ring damage
      if (e.ring) {
        e.ring.t += DT; const r = 120 * (e.ring.t / 0.9), dd = len(p.x - e.ring.x, p.y - e.ring.y);
        if (Math.abs(dd - r) < 6) this.hurtPlayer(1, e.ring.x, e.ring.y);
        if (e.ring.t >= 0.9) e.ring = null;
      }
    },
  };

  WD.Game = Game; WD.mix32 = mix32; WD.seedFromString = seedFromString; WD.mulberry32 = mulberry32; WD.DT = DT;
})(typeof window !== 'undefined' ? window : globalThis);
