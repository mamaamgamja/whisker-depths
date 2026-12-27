/*
 * Whisker Depths — deterministic dungeon generator (classic script, also loads in Node).
 *
 *   WD.Dungeon.generate(seed:uint32|string, zoneIndex:0..4) -> Zone   (ZONE_CFG order)
 *   WD.Dungeon.validate(zone) -> report
 *   WD.Dungeon.mulberry32(seed) -> () => float in [0,1)
 *   WD.Dungeon.hashSeed(...parts:number|string) -> uint32
 *   WD.Dungeon.TILE = {VOID:0, FLOOR:1, WALL:2, PILLAR:3, WATER:4, CORRIDOR:5}
 *
 * Zone = {
 *   seed, zone, attempts, W, H,
 *   tiles: Uint8Array(W*H)      index = y*W+x
 *   roomId: Int16Array(W*H)     room id on room floor (FLOOR/WATER/PILLAR), -1 elsewhere
 *   rooms: [{ id, x, y, w, h, cx, cy, shape:'rect'|'oct', cut, role, depth, difficulty, critical,
 *             doors:[{x,y,edge}], props:[{type,x,y}], traps:[{type,x,y,hidden}],
 *             lights:[{x,y,color,radius,intensity,kind}], spawns:[[{type,x,y,elite?}]],
 *             rewardSeed, center:{x,y}, stairs?:{x,y} }]
 *        role: 'start'|'combat'|'elite'|'treasure'|'heal'|'shop'|'secret'|'exit'|'boss'
 *   edges: [{ a, b, kind:'main'|'branch'|'shortcut', critical, width, cells:[[x,y]...],
 *             gate:[[x,y]...]|null, gateRoom:id|null }]
 *        shortcut gates are closed until gateRoom (the deeper room) is cleared.
 *   secretWall: {room, host, cells:[[x,y],[x,y]]} | null   cracked wall sealing the secret room
 *   start:{x,y}, exit:{x,y}, corridorLights:[...], valid, report
 * }
 * Coordinates are tile units. Light/prop x,y are floats (tile + offset); traps/spawns are integer tiles.
 * No Math.random: everything derives from mulberry32 streams.
 */
(function (root) {
  'use strict';

  var TILE = { VOID: 0, FLOOR: 1, WALL: 2, PILLAR: 3, WATER: 4, CORRIDOR: 5 };
  var MARGIN = 9, PAD = 3, MAX_ATTEMPTS = 16;

  function mulberry32(a) {
    a = a >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fmix(h) {
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  // hashSeed(a, b, c...) — numbers or strings -> uint32 (murmur3 finalizer chain)
  function hashSeed() {
    var h = 0x811c9dc5;
    for (var i = 0; i < arguments.length; i++) {
      var v = arguments[i];
      if (typeof v === 'string') {
        var s = 0x811c9dc5;
        for (var k = 0; k < v.length; k++) s = Math.imul(s ^ v.charCodeAt(k), 16777619);
        v = s >>> 0;
      } else {
        v = Math.floor(Number(v) || 0) >>> 0;
      }
      h = fmix((h ^ v) >>> 0);
      h = (h + 0x9e3779b9 + i) >>> 0;
    }
    return fmix(h);
  }

  function makeRng(seed) {
    var r = mulberry32(seed);
    return {
      f: r,
      i: function (a, b) { return a + Math.floor(r() * (b - a + 1)); },
      pick: function (arr) { return arr[Math.floor(r() * arr.length)]; },
      chance: function (p) { return r() < p; },
      shuffle: function (arr) {
        for (var k = arr.length - 1; k > 0; k--) {
          var j = Math.floor(r() * (k + 1));
          var t = arr[k]; arr[k] = arr[j]; arr[j] = t;
        }
        return arr;
      }
    };
  }

  // ---------------------------------------------------------------- config
  // One row per zone, in play order (ids match WD.ZONES[].id). A new zone = a new row here.
  // lights: wall = kinds hung on north wall faces, floor = kinds standing in the room, corr = corridor kind.
  // traps: [type, weight, hiddenChance]
  var ZONE_CFG = [
    { id: 'cistern', rooms: 12, pool: ['rat', 'slime'], elite: 'brute', guard: ['ratking', 'rat', 'rat'], extra: 0, water: true,
      props: ['crystal', 'moss', 'puddle', 'pipe'], traps: [['spike', 1, 0.7]], lights: { wall: [], floor: ['crystal'], corr: 'crystal' } },
    { id: 'greenhouse', rooms: 13, pool: ['shroom', 'slime', 'rat', 'shroom'], elite: 'shroom', guard: ['mole'], extra: 0,
      props: ['mushroom', 'fern', 'pot', 'moss'], traps: [['spore', 1, 0.7]], lights: { wall: [], floor: ['glowshroom', 'pinkshroom'], corr: 'glowshroom' } },
    { id: 'foundry', rooms: 14, pool: ['rat', 'golem', 'moth'], elite: 'golem', guard: ['candelabra', 'moth', 'moth'], extra: 0,
      props: ['anvil', 'barrel', 'candlepile', 'crate'], traps: [['vent', 1, 0], ['spike', 1, 1]], lights: { wall: ['torch'], floor: ['torch'], corr: 'torch' } },
    { id: 'clocktower', rooms: 14, pool: ['tickmouse', 'golem', 'sentinel', 'tickmouse'], elite: 'golem', guard: ['cuckoo'], extra: 0,
      props: ['gear', 'icicle', 'crate', 'spring'], traps: [['vent', 2, 0], ['spike', 1, 1]], lights: { wall: ['frostlamp'], floor: ['icecrystal'], corr: 'icecrystal' } },
    { id: 'archive', rooms: 14, pool: ['shade', 'sentinel', 'moth'], elite: 'sentinel', guard: null, final: true, extra: 1,
      props: ['bookpile', 'candle', 'globe', 'scroll'], traps: [['rune', 1, 0.8]], lights: { wall: ['moonwindow'], floor: ['candle'], corr: 'candle' } }
  ];
  var COLORS = {
    crystal: [0.35, 0.95, 0.85],
    torch: [1.0, 0.55, 0.2],
    moonwindow: [0.6, 0.7, 1.0],
    candle: [0.8, 0.5, 1.0],
    glowshroom: [0.6, 1.0, 0.5],
    pinkshroom: [1.0, 0.42, 0.78],
    frostlamp: [0.6, 0.86, 1.0],
    icecrystal: [0.5, 0.8, 1.0]
  };

  // ---------------------------------------------------------------- geometry helpers
  function delaunayEdges(pts) {
    var n = pts.length, i;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (i = 0; i < n; i++) {
      if (pts[i].x < minX) minX = pts[i].x; if (pts[i].y < minY) minY = pts[i].y;
      if (pts[i].x > maxX) maxX = pts[i].x; if (pts[i].y > maxY) maxY = pts[i].y;
    }
    var dmax = Math.max(maxX - minX, maxY - minY, 1), mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
    var P = pts.slice();
    P.push({ x: mx - 20 * dmax, y: my - dmax }, { x: mx, y: my + 20 * dmax }, { x: mx + 20 * dmax, y: my - dmax });
    function tri(a, b, c) {
      var ax = P[a].x, ay = P[a].y, bx = P[b].x, by = P[b].y, cx = P[c].x, cy = P[c].y;
      var d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
      if (Math.abs(d) < 1e-12) return { a: a, b: b, c: c, ux: 0, uy: 0, r2: Infinity };
      var a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
      var ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
      var uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
      return { a: a, b: b, c: c, ux: ux, uy: uy, r2: (ax - ux) * (ax - ux) + (ay - uy) * (ay - uy) };
    }
    var tris = [tri(n, n + 1, n + 2)];
    for (i = 0; i < n; i++) {
      var p = P[i], keep = [], edges = {}, order = [];
      for (var t = 0; t < tris.length; t++) {
        var T = tris[t], dx = p.x - T.ux, dy = p.y - T.uy;
        if (dx * dx + dy * dy < T.r2 - 1e-9) {
          var es = [[T.a, T.b], [T.b, T.c], [T.c, T.a]];
          for (var e = 0; e < 3; e++) {
            var u = Math.min(es[e][0], es[e][1]), v = Math.max(es[e][0], es[e][1]), key = u * 4096 + v;
            if (edges[key]) edges[key].n++; else { edges[key] = { u: u, v: v, n: 1 }; order.push(key); }
          }
        } else keep.push(T);
      }
      for (var o = 0; o < order.length; o++) {
        var E = edges[order[o]];
        if (E.n === 1) keep.push(tri(E.u, E.v, i));
      }
      tris = keep;
    }
    var out = {}, list = [];
    for (i = 0; i < tris.length; i++) {
      var tt = tris[i], ee = [[tt.a, tt.b], [tt.b, tt.c], [tt.c, tt.a]];
      for (var q = 0; q < 3; q++) {
        var a = Math.min(ee[q][0], ee[q][1]), b = Math.max(ee[q][0], ee[q][1]);
        if (b >= n) continue;
        var k2 = a * 4096 + b;
        if (!out[k2]) { out[k2] = 1; list.push([a, b]); }
      }
    }
    list.sort(function (x, y) { return x[0] - y[0] || x[1] - y[1]; });
    return list;
  }

  function prim(n, weightFn) {
    var inT = new Uint8Array(n), best = new Float64Array(n), from = new Int32Array(n), res = [];
    for (var i = 0; i < n; i++) { best[i] = Infinity; from[i] = -1; }
    best[0] = 0;
    for (var it = 0; it < n; it++) {
      var u = -1, bv = Infinity;
      for (i = 0; i < n; i++) if (!inT[i] && best[i] < bv) { bv = best[i]; u = i; }
      if (u < 0) return null;
      inT[u] = 1;
      if (from[u] >= 0) res.push([from[u], u, bv]);
      for (i = 0; i < n; i++) {
        if (inT[i]) continue;
        var w = weightFn(u, i);
        if (w < best[i]) { best[i] = w; from[i] = u; }
      }
    }
    return res;
  }

  function bfs(n, adj, src) {
    var d = new Array(n), par = new Array(n), q = [src];
    for (var i = 0; i < n; i++) { d[i] = -1; par[i] = -1; }
    d[src] = 0;
    for (var h = 0; h < q.length; h++) {
      var u = q[h];
      for (var k = 0; k < adj[u].length; k++) {
        var v = adj[u][k];
        if (d[v] < 0) { d[v] = d[u] + 1; par[v] = u; q.push(v); }
      }
    }
    return { d: d, par: par };
  }

  function cheb(ax, ay, bx, by) { return Math.max(Math.abs(ax - bx), Math.abs(ay - by)); }

  function isWalk(t) { return t === TILE.FLOOR || t === TILE.WATER || t === TILE.CORRIDOR; }

  // ---------------------------------------------------------------- one attempt
  function attempt(s, zone, baseSeed) {
    var rng = makeRng(s);
    var CFG = ZONE_CFG[zone], N = CFG.rooms;
    var rooms = [], i, j, k;

    // 1. scatter rooms in a disc
    var R = Math.sqrt(N) * 5.2;
    for (i = 0; i < N; i++) {
      var w, h, shape = 'rect', cut = 0;
      if (i === 0 && CFG.final) { w = 19; h = 17; }
      else if (i === 0) { w = rng.i(13, 17); h = rng.i(13, 17); }
      else {
        var c = rng.f();
        var lo = c < 0.4 ? 9 : c < 0.75 ? 12 : 15;
        w = rng.i(lo, lo + 2); h = rng.i(lo, lo + 2);
      }
      if (!(i === 0 && CFG.final) && rng.chance(0.3)) { shape = 'oct'; cut = rng.i(2, 3); }
      var ang = rng.f() * Math.PI * 2, rr = R * Math.sqrt(rng.f());
      rooms.push({ id: i, w: w, h: h, cx: Math.round(Math.cos(ang) * rr), cy: Math.round(Math.sin(ang) * rr), shape: shape, cut: cut });
    }

    // 2. separation: float AABB push (pad PAD+1 so rounding keeps >= PAD), then integer cleanup
    function sepPass(pad, integer) {
      var moved = false;
      for (var a = 0; a < N; a++) for (var b = a + 1; b < N; b++) {
        var A = rooms[a], B = rooms[b];
        var ox = (A.w + B.w) / 2 + pad - Math.abs(A.cx - B.cx);
        var oy = (A.h + B.h) / 2 + pad - Math.abs(A.cy - B.cy);
        if (integer) {
          var ax0 = A.cx - (A.w >> 1), ay0 = A.cy - (A.h >> 1), bx0 = B.cx - (B.w >> 1), by0 = B.cy - (B.h >> 1);
          ox = Math.min(ax0 + A.w + pad - bx0, bx0 + B.w + pad - ax0);
          oy = Math.min(ay0 + A.h + pad - by0, by0 + B.h + pad - ay0);
        }
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        if (ox <= oy) {
          var dx = B.cx > A.cx ? 1 : B.cx < A.cx ? -1 : (((a * 7 + b) & 1) ? 1 : -1);
          var m1 = integer ? Math.ceil(ox / 2) : ox / 2 + 0.01, m1b = integer ? ox - m1 : m1;
          A.cx -= dx * m1; B.cx += dx * m1b;
        } else {
          var dy = B.cy > A.cy ? 1 : B.cy < A.cy ? -1 : (((a * 5 + b) & 1) ? 1 : -1);
          var m2 = integer ? Math.ceil(oy / 2) : oy / 2 + 0.01, m2b = integer ? oy - m2 : m2;
          A.cy -= dy * m2; B.cy += dy * m2b;
        }
      }
      return moved;
    }
    var settled = false, pass;
    for (pass = 0; pass < 400; pass++) if (!sepPass(PAD + 1, false)) break;
    for (i = 0; i < N; i++) { rooms[i].cx = Math.round(rooms[i].cx); rooms[i].cy = Math.round(rooms[i].cy); }
    for (pass = 0; pass < 400; pass++) if (!sepPass(PAD, true)) { settled = true; break; }
    if (!settled) return { fail: 'separation' };

    // 3. normalize to grid
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (i = 0; i < N; i++) {
      var r0 = rooms[i];
      r0.x = r0.cx - (r0.w >> 1); r0.y = r0.cy - (r0.h >> 1);
      minX = Math.min(minX, r0.x); minY = Math.min(minY, r0.y);
      maxX = Math.max(maxX, r0.x + r0.w); maxY = Math.max(maxY, r0.y + r0.h);
    }
    var W = maxX - minX + MARGIN * 2, H = maxY - minY + MARGIN * 2;
    if (W > 150 || H > 150) return { fail: 'too-big' };
    for (i = 0; i < N; i++) {
      var r1 = rooms[i];
      r1.x += MARGIN - minX; r1.y += MARGIN - minY;
      r1.cx = r1.x + (r1.w >> 1); r1.cy = r1.y + (r1.h >> 1);
    }

    // 4. graph: Delaunay -> MST -> shortcut candidates
    var pts = rooms.map(function (r) { return { x: r.cx + (rng.f() - 0.5) * 1e-3, y: r.cy + (rng.f() - 0.5) * 1e-3 }; });
    var del = delaunayEdges(pts);
    function dist(a, b) { var dx = rooms[a].cx - rooms[b].cx, dy = rooms[a].cy - rooms[b].cy; return Math.sqrt(dx * dx + dy * dy); }
    var delSet = {};
    for (i = 0; i < del.length; i++) delSet[del[i][0] * 4096 + del[i][1]] = 1;
    var mst = prim(N, function (a, b) {
      return delSet[Math.min(a, b) * 4096 + Math.max(a, b)] ? dist(a, b) : Infinity;
    });
    if (!mst) mst = prim(N, dist);
    if (!mst || mst.length !== N - 1) return { fail: 'mst' };
    var mstSet = {}, mstMean = 0;
    for (i = 0; i < mst.length; i++) {
      mstSet[Math.min(mst[i][0], mst[i][1]) * 4096 + Math.max(mst[i][0], mst[i][1])] = 1;
      mstMean += mst[i][2];
    }
    mstMean /= mst.length;
    var adj = []; for (i = 0; i < N; i++) adj.push([]);
    for (i = 0; i < mst.length; i++) { adj[mst[i][0]].push(mst[i][1]); adj[mst[i][1]].push(mst[i][0]); }
    for (i = 0; i < N; i++) adj[i].sort(function (a, b) { return a - b; });

    // 5. roles
    var bossOrExit = 0;
    for (i = 1; i < N; i++) {
      var ar = rooms[i].w * rooms[i].h, ab = rooms[bossOrExit].w * rooms[bossOrExit].h;
      if (ar > ab) bossOrExit = i;
    }
    var fromExit = bfs(N, adj, bossOrExit).d;
    var startId = -1;
    for (i = 0; i < N; i++) {
      if (i === bossOrExit || adj[i].length !== 1) continue;
      if (startId < 0 || fromExit[i] > fromExit[startId]) startId = i;
    }
    if (startId < 0) return { fail: 'no-start' };
    var sb = bfs(N, adj, startId), depth = sb.d;
    var maxDepth = 0;
    for (i = 0; i < N; i++) maxDepth = Math.max(maxDepth, depth[i]);
    if (depth[bossOrExit] < 3) return { fail: 'short-path' };
    var path = [], onPath = new Uint8Array(N);
    for (var cur = bossOrExit; cur >= 0; cur = sb.par[cur]) { path.unshift(cur); onPath[cur] = 1; }
    for (i = 0; i < N; i++) {
      rooms[i].depth = depth[i];
      rooms[i].difficulty = maxDepth > 0 ? depth[i] / maxDepth : 0;
      rooms[i].critical = !!onPath[i];
      rooms[i].role = null;
    }
    rooms[startId].role = 'start';
    rooms[bossOrExit].role = CFG.final ? 'boss' : 'exit';

    // elites: on path, difficulty 0.5..0.9, not adjacent to start
    var eliteC = path.filter(function (id) {
      var r = rooms[id];
      return !r.role && r.depth >= 2 && r.difficulty >= 0.5 && r.difficulty <= 0.9;
    });
    if (!eliteC.length) return { fail: 'no-elite' };
    rng.shuffle(eliteC);
    var nElite = (eliteC.length >= 2 && rng.chance(0.45)) ? 2 : 1;
    if (nElite === 2 && Math.abs(rooms[eliteC[0]].depth - rooms[eliteC[1]].depth) < 2) nElite = 1;
    for (i = 0; i < nElite; i++) rooms[eliteC[i]].role = 'elite';

    // treasure: deepest off-path leaves
    var leaves = [];
    for (i = 0; i < N; i++) if (!onPath[i] && !rooms[i].role && adj[i].length === 1) leaves.push(i);
    leaves.sort(function (a, b) { return rooms[b].depth - rooms[a].depth || a - b; });
    if (!leaves.length) return { fail: 'no-treasure' };
    var nTreasure = (leaves.length >= 3 && rng.chance(0.5)) ? 2 : 1;
    for (i = 0; i < nTreasure; i++) rooms[leaves[i]].role = 'treasure';

    // heal: off-path, difficulty 0.3..0.85 (prefer leaves)
    var healC = [];
    for (i = 0; i < N; i++) {
      var rh = rooms[i];
      if (!onPath[i] && !rh.role && rh.difficulty >= 0.3 && rh.difficulty <= 0.85) healC.push(i);
    }
    if (!healC.length) return { fail: 'no-heal' };
    var healLeaves = healC.filter(function (id) { return adj[id].length === 1; });
    rooms[rng.pick(healLeaves.length ? healLeaves : healC)].role = 'heal';

    // shop: any remaining off-path room, leaves first
    var shopC = [];
    for (i = 0; i < N; i++) if (!onPath[i] && !rooms[i].role && rooms[i].depth >= 1) shopC.push(i);
    if (!shopC.length) return { fail: 'no-shop' };
    var shopLeaves = shopC.filter(function (id) { return adj[id].length === 1; });
    rooms[rng.pick(shopLeaves.length ? shopLeaves : shopC)].role = 'shop';

    var nCombat = 0;
    for (i = 0; i < N; i++) if (!rooms[i].role) { rooms[i].role = 'combat'; nCombat++; }
    if (nCombat < 4) return { fail: 'few-combat' };

    // 6. stamp rooms
    var tiles = new Uint8Array(W * H), roomId = new Int16Array(W * H), rectId = new Int16Array(W * H);
    roomId.fill(-1); rectId.fill(-1);
    for (i = 0; i < N; i++) {
      var rm = rooms[i];
      for (var yy = 0; yy < rm.h; yy++) for (var xx = 0; xx < rm.w; xx++) {
        var idx = (rm.y + yy) * W + rm.x + xx;
        rectId[idx] = i;
        if (rm.shape === 'oct') {
          var ex = Math.min(xx, rm.w - 1 - xx), ey = Math.min(yy, rm.h - 1 - yy);
          if (ex + ey < rm.cut) continue;
        }
        tiles[idx] = TILE.FLOOR; roomId[idx] = i;
      }
    }

    // 7. corridors
    function polyCells(wp) {
      var out = [[wp[0][0], wp[0][1]]];
      for (var s2 = 1; s2 < wp.length; s2++) {
        var x = wp[s2 - 1][0], y = wp[s2 - 1][1], tx = wp[s2][0], ty = wp[s2][1];
        while (x !== tx || y !== ty) {
          if (x !== tx) x += tx > x ? 1 : -1; else y += ty > y ? 1 : -1;
          out.push([x, y]);
        }
      }
      return out;
    }
    function footprint(line, width) {
      var lo2 = -((width - 1) >> 1), hi2 = lo2 + width - 1, seen = {}, cells = [];
      for (var c2 = 0; c2 < line.length; c2++) {
        for (var oy2 = lo2; oy2 <= hi2; oy2++) for (var ox2 = lo2; ox2 <= hi2; ox2++) {
          var x = line[c2][0] + ox2, y = line[c2][1] + oy2;
          if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) return null;
          var key = y * W + x;
          if (!seen[key]) { seen[key] = 1; cells.push(key); }
        }
      }
      return cells;
    }
    function evalCorr(a, b, cells, width, strict) {
      var bad = 0, doorA = 0, doorB = 0;
      for (var c2 = 0; c2 < cells.length; c2++) {
        var key = cells[c2];
        if (tiles[key] === TILE.FLOOR && (roomId[key] === a || roomId[key] === b)) continue;
        if (rectId[key] >= 0) bad += 3;
        if (strict && tiles[key] === TILE.CORRIDOR) return Infinity;
        var x = key % W, y = (key / W) | 0, touchA = false, touchB = false;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          var nk = key + dy * W + dx, rid = roomId[nk];
          if (strict && tiles[nk] === TILE.CORRIDOR) return Infinity;
          if (rid >= 0 && rid !== a && rid !== b) bad++;
          if ((dx === 0 || dy === 0) && tiles[nk] === TILE.FLOOR) {
            if (rid === a) touchA = true; else if (rid === b) touchB = true;
          }
        }
        if (touchA) doorA++; if (touchB) doorB++;
        void x; void y;
      }
      if (doorA === 0 || doorA > width) bad += 2;
      if (doorB === 0 || doorB > width) bad += 2;
      return bad;
    }
    function corridorOptions(A, B, width) {
      var opts = [], lo3, hi3;
      lo3 = Math.max(A.x, B.x) + 4; hi3 = Math.min(A.x + A.w, B.x + B.w) - 5;
      if (lo3 <= hi3) { var sx = (lo3 + hi3) >> 1; opts.push([[sx, A.cy], [sx, B.cy]]); }
      lo3 = Math.max(A.y, B.y) + 4; hi3 = Math.min(A.y + A.h, B.y + B.h) - 5;
      if (lo3 <= hi3) { var sy = (lo3 + hi3) >> 1; opts.push([[A.cx, sy], [B.cx, sy]]); }
      var Ls = [[[A.cx, A.cy], [B.cx, A.cy], [B.cx, B.cy]], [[A.cx, A.cy], [A.cx, B.cy], [B.cx, B.cy]]];
      if (rng.chance(0.5)) Ls.reverse();
      opts.push(Ls[0], Ls[1]);
      // off-center lane variants (only used when the centered shapes graze or cross a room)
      var lanes = function (c0, lo0, len) { var o = [c0, lo0 + 4, lo0 + len - 5]; return o.filter(function (v, q) { return o.indexOf(v) === q; }); };
      var aRows = lanes(A.cy, A.y, A.h), aCols = lanes(A.cx, A.x, A.w), bRows = lanes(B.cy, B.y, B.h), bCols = lanes(B.cx, B.x, B.w);
      for (var r1 = 0; r1 < aRows.length; r1++) for (var c1 = 0; c1 < bCols.length; c1++) {
        if (r1 === 0 && c1 === 0) continue;
        opts.push([[A.cx, aRows[r1]], [bCols[c1], aRows[r1]], [bCols[c1], B.cy]]);
      }
      for (var c2 = 0; c2 < aCols.length; c2++) for (var r2 = 0; r2 < bRows.length; r2++) {
        if (r2 === 0 && c2 === 0) continue;
        opts.push([[aCols[c2], A.cy], [aCols[c2], bRows[r2]], [B.cx, bRows[r2]]]);
      }
      var mx2 = Math.round((A.cx + B.cx) / 2), my2 = Math.round((A.cy + B.cy) / 2);
      opts.push([[A.cx, A.cy], [mx2, A.cy], [mx2, B.cy], [B.cx, B.cy]]);
      opts.push([[A.cx, A.cy], [A.cx, my2], [B.cx, my2], [B.cx, B.cy]]);
      return opts;
    }
    var edges = [];
    function carve(a, b, kind, strict) {
      var width = kind === 'main' ? 3 : 2;
      var A = rooms[a], B = rooms[b], opts = corridorOptions(A, B, width);
      var best = null, bestScore = Infinity;
      for (var o = 0; o < opts.length; o++) {
        var line = polyCells(opts[o]), cells = footprint(line, width);
        if (!cells) continue;
        var sc = evalCorr(a, b, cells, width, strict);
        if (sc < bestScore) { bestScore = sc; best = { line: line, cells: cells }; if (sc === 0) break; }
      }
      if (!best || (strict && bestScore > 0)) return null;
      var own = [], lineCells = [];
      for (var c2 = 0; c2 < best.cells.length; c2++) {
        var key = best.cells[c2];
        if (tiles[key] === TILE.FLOOR || tiles[key] === TILE.WATER) continue;
        if (tiles[key] === TILE.VOID) tiles[key] = TILE.CORRIDOR;
        own.push([key % W, (key / W) | 0]);
      }
      for (c2 = 0; c2 < best.line.length; c2++) {
        var p = best.line[c2];
        if (tiles[p[1] * W + p[0]] === TILE.CORRIDOR) lineCells.push(p);
      }
      var E = { a: a, b: b, kind: kind, critical: kind === 'main', width: width, cells: own, gate: null, gateRoom: null, _line: lineCells, _score: bestScore };
      edges.push(E);
      return E;
    }
    var pathIdx = {};
    for (i = 0; i < path.length; i++) pathIdx[path[i]] = i;
    for (i = 0; i < mst.length; i++) {
      var ea = mst[i][0], eb = mst[i][1];
      var isMain = onPath[ea] && onPath[eb] && Math.abs(pathIdx[ea] - pathIdx[eb]) === 1;
      if (ea > eb) { var tmp = ea; ea = eb; eb = tmp; }
      var ce = carve(ea, eb, isMain ? 'main' : 'branch', false);
      if (!ce || ce._score > 0) return { fail: 'corridor' };
    }
    // shortcuts
    var cand = [];
    for (i = 0; i < del.length; i++) {
      var key2 = del[i][0] * 4096 + del[i][1];
      if (!mstSet[key2] && dist(del[i][0], del[i][1]) < 2.2 * mstMean) cand.push(del[i]);
    }
    var chosen = [], rest = [];
    for (i = 0; i < cand.length; i++) {
      if (chosen.length < 2 && rng.chance(0.18)) chosen.push(cand[i]); else rest.push(cand[i]);
    }
    var target = Math.max(1, chosen.length);
    if (!cand.length) target = 0;
    rng.shuffle(rest);
    var order2 = chosen.concat(rest), nShort = 0;
    for (i = 0; i < order2.length && nShort < target; i++) {
      if (carve(order2[i][0], order2[i][1], 'shortcut', true)) nShort++;
    }

    // 7b. secret room: a small room sharing one wall with a host room, entered through a cracked wall.
    // Its floor sits one tile beyond the host's wall; the rect grown by 1 must be VOID and grown by 2 may
    // only touch the host, so it can never leak into another room or corridor. Optional: no spot, no secret.
    var secretWall = null, N0 = N;
    (function () {
      var spots = [];
      for (var hi = 0; hi < N0; hi++) {
        var HR = rooms[hi]; if (HR.role === 'boss' || HR.role === 'start') continue;
        for (var side = 0; side < 4; side++) for (var off = 2; off <= (side < 2 ? HR.w : HR.h) - 4; off++) spots.push([hi, side, off]);
      }
      rng.shuffle(spots);
      for (var si = 0; si < spots.length; si++) {
        var H1 = rooms[spots[si][0]], sd = spots[si][1], of = spots[si][2];
        var sw = 5 + 2 * ((si * 7 + of) % 2), sh = 5 + 2 * ((si + of) % 2), sx1, sy1, crack;
        if (sd === 0) { sx1 = H1.x + of - (sw >> 1); sy1 = H1.y - 1 - sh; crack = [[H1.x + of, H1.y - 1], [H1.x + of + 1, H1.y - 1]]; }
        else if (sd === 1) { sx1 = H1.x + of - (sw >> 1); sy1 = H1.y + H1.h + 1; crack = [[H1.x + of, H1.y + H1.h], [H1.x + of + 1, H1.y + H1.h]]; }
        else if (sd === 2) { sy1 = H1.y + of - (sh >> 1); sx1 = H1.x - 1 - sw; crack = [[H1.x - 1, H1.y + of], [H1.x - 1, H1.y + of + 1]]; }
        else { sy1 = H1.y + of - (sh >> 1); sx1 = H1.x + H1.w + 1; crack = [[H1.x + H1.w, H1.y + of], [H1.x + H1.w, H1.y + of + 1]]; }
        if (sx1 < 3 || sy1 < 3 || sx1 + sw > W - 3 || sy1 + sh > H - 3) continue;
        var fine = true;
        for (var gy = sy1 - 2; fine && gy < sy1 + sh + 2; gy++) for (var gx = sx1 - 2; gx < sx1 + sw + 2; gx++) {
          var gk = gy * W + gx, ring1 = gx >= sx1 - 1 && gx <= sx1 + sw && gy >= sy1 - 1 && gy <= sy1 + sh;
          if (ring1 ? tiles[gk] !== TILE.VOID : (tiles[gk] !== TILE.VOID && roomId[gk] !== H1.id)) { fine = false; break; }
        }
        // both sides of each cracked cell must really be floor (octagon corners are not)
        var inw = [[0, 1], [0, -1], [1, 0], [-1, 0]][sd];
        for (var cq = 0; fine && cq < 2; cq++) if (roomId[(crack[cq][1] + inw[1]) * W + crack[cq][0] + inw[0]] !== H1.id) fine = false;
        if (!fine) continue;
        var S = { id: N0, w: sw, h: sh, x: sx1, y: sy1, cx: sx1 + (sw >> 1), cy: sy1 + (sh >> 1), shape: 'rect', cut: 0,
          depth: H1.depth, difficulty: H1.difficulty, critical: false, role: 'secret', host: H1.id };
        rooms.push(S);
        for (gy = sy1; gy < sy1 + sh; gy++) for (gx = sx1; gx < sx1 + sw; gx++) { tiles[gy * W + gx] = TILE.FLOOR; roomId[gy * W + gx] = N0; }
        crack.forEach(function (c9) { tiles[c9[1] * W + c9[0]] = TILE.CORRIDOR; });
        secretWall = { room: N0, host: H1.id, cells: crack };
        N = rooms.length;
        break;
      }
    })();

    // 8. walls
    for (var y0 = 0; y0 < H; y0++) for (var x0 = 0; x0 < W; x0++) {
      var k0 = y0 * W + x0;
      if (tiles[k0] !== TILE.VOID) continue;
      var wall = false;
      for (var dy0 = -1; dy0 <= 1 && !wall; dy0++) for (var dx0 = -1; dx0 <= 1; dx0++) {
        var nx = x0 + dx0, ny = y0 + dy0;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        if (isWalk(tiles[ny * W + nx])) { wall = true; break; }
      }
      if (wall) tiles[k0] = TILE.WALL;
    }

    // 9. doors + gates
    for (i = 0; i < N; i++) rooms[i].doors = [];
    for (var e = 0; e < edges.length; e++) {
      var E = edges[e], seenD = {};
      for (var c3 = 0; c3 < E.cells.length; c3++) {
        var cx3 = E.cells[c3][0], cy3 = E.cells[c3][1];
        var nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var d4 = 0; d4 < 4; d4++) {
          var nk2 = (cy3 + nb[d4][1]) * W + cx3 + nb[d4][0];
          var rid2 = roomId[nk2];
          if (rid2 >= 0 && tiles[nk2] === TILE.FLOOR) {
            var dk = rid2 * W * H + cy3 * W + cx3;
            if (!seenD[dk]) { seenD[dk] = 1; rooms[rid2].doors.push({ x: cx3, y: cy3, edge: e }); }
          }
        }
      }
      if (E.kind === 'shortcut') {
        var deep = (rooms[E.a].depth > rooms[E.b].depth || (rooms[E.a].depth === rooms[E.b].depth && E.a > E.b)) ? E.a : E.b;
        E.gateRoom = deep;
        E.gate = rooms[deep].doors.filter(function (d) { return d.edge === e; }).map(function (d) { return [d.x, d.y]; });
        if (!E.gate.length) return { fail: 'gate' };
      }
    }
    for (i = 0; i < N; i++) if (rooms[i].role !== 'secret' && !rooms[i].doors.length) return { fail: 'doorless' };

    // ------------------------------------------------------------ per-room content
    function doorDist(r, x, y) {
      var m = Infinity;
      for (var q = 0; q < r.doors.length; q++) m = Math.min(m, cheb(x, y, r.doors[q].x, r.doors[q].y));
      return m;
    }
    function roomCells(r, test) {
      var out = [];
      for (var yy2 = r.y; yy2 < r.y + r.h; yy2++) for (var xx2 = r.x; xx2 < r.x + r.w; xx2++) {
        var kk = yy2 * W + xx2;
        if (roomId[kk] === r.id && test(xx2, yy2, kk)) out.push([xx2, yy2]);
      }
      return out;
    }
    function nearWall(x, y) {
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
        var t = tiles[(y + dy) * W + x + dx];
        if (t === TILE.WALL || t === TILE.VOID || t === TILE.PILLAR) return true;
      }
      return false;
    }
    function clearRadius(r, x, y, rad) {
      for (var dy = -rad; dy <= rad; dy++) for (var dx = -rad; dx <= rad; dx++) {
        var kk = (y + dy) * W + x + dx;
        if (roomId[kk] !== r.id || tiles[kk] !== TILE.FLOOR) return false;
      }
      return true;
    }

    var corridorLights = [];
    for (i = 0; i < N; i++) {
      var r = rooms[i];
      r.center = { x: r.cx, y: r.cy };
      r.props = []; r.traps = []; r.lights = []; r.spawns = [];
      r.rewardSeed = hashSeed(baseSeed, zone, r.id);
      if (r.role === 'exit') r.stairs = { x: r.cx, y: r.cy };

      // pillars
      if ((r.role === 'combat' || r.role === 'elite' || r.role === 'boss') && r.w >= 13 && r.h >= 11) {
        var patterns = [];
        if (r.role === 'boss') {
          for (var ins = 4; ins <= 5; ins++) {
            var pb = [];
            [[r.x + ins, r.y + ins], [r.x + r.w - ins - 2, r.y + ins], [r.x + ins, r.y + r.h - ins - 2], [r.x + r.w - ins - 2, r.y + r.h - ins - 2]].forEach(function (p0) {
              pb.push([p0[0], p0[1]], [p0[0] + 1, p0[1]], [p0[0], p0[1] + 1], [p0[0] + 1, p0[1] + 1]);
            });
            patterns.push(pb);
          }
        } else {
          var pdx = Math.max(2, r.w >> 2), pdy = Math.max(2, r.h >> 2);
          var opts2 = [
            [[r.cx - pdx, r.cy], [r.cx + pdx, r.cy]],
            [[r.cx, r.cy - pdy], [r.cx, r.cy + pdy]],
            [[r.cx - pdx, r.cy - pdy], [r.cx + pdx, r.cy - pdy], [r.cx - pdx, r.cy + pdy], [r.cx + pdx, r.cy + pdy]],
            [[r.cx - pdx - 1, r.cy - 1], [r.cx - pdx, r.cy - 1], [r.cx - pdx - 1, r.cy], [r.cx - pdx, r.cy],
             [r.cx + pdx, r.cy - 1], [r.cx + pdx + 1, r.cy - 1], [r.cx + pdx, r.cy], [r.cx + pdx + 1, r.cy]]
          ];
          rng.shuffle(opts2);
          patterns = opts2;
        }
        for (var pp = 0; pp < patterns.length; pp++) {
          var okp = patterns[pp].every(function (c4) {
            return clearRadius(r, c4[0], c4[1], 2) && doorDist(r, c4[0], c4[1]) >= 3 && !(c4[0] === r.cx && c4[1] === r.cy);
          });
          if (okp) {
            patterns[pp].forEach(function (c4) { tiles[c4[1] * W + c4[0]] = TILE.PILLAR; });
            break;
          }
        }
      }

      // water (zone 0 combat rooms)
      if (CFG.water && r.role === 'combat') {
        var nBlob = rng.i(0, 2);
        for (var bI = 0; bI < nBlob; bI++) {
          var wc = roomCells(r, function (x, y, kk) { return tiles[kk] === TILE.FLOOR && doorDist(r, x, y) >= 3; });
          if (!wc.length) break;
          var bc = rng.pick(wc), rad = 1.2 + rng.f() * 1.3, rx = rad * (0.8 + rng.f() * 0.5);
          var ir = Math.ceil(rad + 1);
          for (var by2 = -ir; by2 <= ir; by2++) for (var bx2 = -ir; bx2 <= ir; bx2++) {
            var wx = bc[0] + bx2, wy = bc[1] + by2, wk = wy * W + wx;
            if ((bx2 * bx2) / (rx * rx) + (by2 * by2) / (rad * rad) > 1) continue;
            if (roomId[wk] !== r.id || tiles[wk] !== TILE.FLOOR) continue;
            if (doorDist(r, wx, wy) < 2 || (wx === r.cx && wy === r.cy)) continue;
            tiles[wk] = TILE.WATER;
          }
        }
      }
    }

    for (i = 0; i < N; i++) {
      r = rooms[i];
      var isCenter = function (x, y) { return x === r.cx && y === r.cy; };
      var trapSet = {};

      // traps
      var nTrap = 0;
      if (r.role === 'combat' || r.role === 'elite') nTrap = rng.i(0, 3);
      else if (r.role === 'treasure') nTrap = rng.i(3, 5);
      if (nTrap) {
        var tc = rng.shuffle(roomCells(r, function (x, y, kk) {
          return tiles[kk] === TILE.FLOOR && doorDist(r, x, y) > 2 && !isCenter(x, y);
        }));
        for (var t2 = 0; t2 < tc.length && r.traps.length < nTrap; t2++) {
          var c5 = tc[t2];
          if (r.traps.some(function (tr) { return cheb(tr.x, tr.y, c5[0], c5[1]) < 2; })) continue;
          var tr;
          var tot = 0, tq, pickT = null;
          for (tq = 0; tq < CFG.traps.length; tq++) tot += CFG.traps[tq][1];
          var roll = rng.f() * tot;
          for (tq = 0; tq < CFG.traps.length && !pickT; tq++) { roll -= CFG.traps[tq][1]; if (roll < 0 || tq === CFG.traps.length - 1) pickT = CFG.traps[tq]; }
          tr = { type: pickT[0], x: c5[0], y: c5[1], hidden: rng.chance(pickT[2]) };
          r.traps.push(tr);
          trapSet[c5[1] * W + c5[0]] = 1;
        }
      }

      // props
      var nProp = rng.i(2, 6), theme = CFG.props;
      var pc = rng.shuffle(roomCells(r, function (x, y, kk) {
        return tiles[kk] === TILE.FLOOR && doorDist(r, x, y) > 2 && !isCenter(x, y) && !trapSet[kk];
      }));
      var edgeC = pc.filter(function (c6) { return nearWall(c6[0], c6[1]); });
      var inC = pc.filter(function (c6) { return !nearWall(c6[0], c6[1]); });
      var used = {};
      for (var p2 = 0; p2 < nProp; p2++) {
        var src = (rng.chance(0.7) && edgeC.length) ? edgeC : inC.length ? inC : edgeC;
        var c7 = null;
        while (src.length) { var cc = src.pop(); if (!used[cc[1] * W + cc[0]]) { c7 = cc; break; } }
        if (!c7) break;
        used[c7[1] * W + c7[0]] = 1;
        r.props.push({ type: rng.pick(theme), x: c7[0] + 0.5 + (rng.f() - 0.5) * 0.4, y: c7[1] + 0.5 + (rng.f() - 0.5) * 0.4 });
      }

      // lights
      var area = r.w * r.h, nLight = (area < 150 ? 2 : area < 230 ? 3 : 4) + (r.role === 'exit' || r.role === 'boss' ? 2 : 0);
      var northWalls = [];
      for (var lx = r.x; lx < r.x + r.w; lx++) {
        for (var ly = r.y; ly < r.y + r.h; ly++) {
          var lk = ly * W + lx;
          if (roomId[lk] === r.id) {
            if (tiles[lk - W] === TILE.WALL) northWalls.push([lx, ly - 1]);
            break;
          }
        }
      }
      rng.shuffle(northWalls);
      var ringC = rng.shuffle(roomCells(r, function (x, y, kk) {
        return tiles[kk] === TILE.FLOOR && nearWall(x, y) && doorDist(r, x, y) > 1;
      }));
      var innerC = rng.shuffle(roomCells(r, function (x, y, kk) {
        return tiles[kk] === TILE.FLOOR && !nearWall(x, y) && !isCenter(x, y) && !trapSet[kk];
      }));
      var addLight = function (L) {
        for (var q = 0; q < r.lights.length; q++) if (cheb(r.lights[q].x, r.lights[q].y, L.x, L.y) < 4) return false;
        r.lights.push(L); return true;
      };
      var mk = function (kind, x, y, radius, inten) {
        return { x: x, y: y, color: COLORS[kind].slice(), radius: radius, intensity: inten, kind: kind };
      };
      var q2;
      var LW = CFG.lights.wall, LF = CFG.lights.floor, nWall = LW.length ? (LF.length && LF[0] !== LW[0] ? Math.max(1, nLight >> 1) : nLight) : 0;
      for (q2 = 0; q2 < northWalls.length && r.lights.length < nWall; q2++)
        addLight(mk(LW[q2 % LW.length], northWalls[q2][0] + 0.5, northWalls[q2][1] + 0.9, 7 + rng.f() * 2, 1.0 + rng.f() * 0.2));
      for (q2 = 0; LF[0] === 'candle' && q2 < innerC.length && r.lights.length < nLight; q2++)
        addLight(mk('candle', innerC[q2][0] + 0.5, innerC[q2][1] + 0.5, 5 + rng.f() * 1.5, 0.9 + rng.f() * 0.2));
      for (q2 = 0; q2 < ringC.length && r.lights.length < nLight; q2++)
        addLight(mk(LF[r.lights.length % LF.length], ringC[q2][0] + 0.5, ringC[q2][1] + 0.5, 6 + rng.f() * 2, 0.9 + rng.f() * 0.3));

      // spawns
      var pool = CFG.pool;
      var pickSpots = function (count) {
        for (var thr = 4; thr >= 1; thr--) {
          var sc2 = rng.shuffle(roomCells(r, function (x, y, kk) {
            var t = tiles[kk];
            return (t === TILE.FLOOR || t === TILE.WATER) && !nearWall(x, y) && doorDist(r, x, y) >= thr && !isCenter(x, y) && !trapSet[kk];
          }));
          if (sc2.length < count) continue;
          var out = [];
          for (var s3 = 0; s3 < sc2.length && out.length < count; s3++) {
            var c8 = sc2[s3];
            if (out.some(function (o2) { return cheb(o2[0], o2[1], c8[0], c8[1]) < 2; })) continue;
            out.push(c8);
          }
          for (s3 = 0; s3 < sc2.length && out.length < count; s3++) if (out.indexOf(sc2[s3]) < 0) out.push(sc2[s3]);
          return out;
        }
        return null;
      };
      var waveDefs = [];
      if (r.role === 'combat') {
        var nW = r.difficulty < 0.4 ? 1 : 2, cnt = 3 + Math.round(r.difficulty * 3) + CFG.extra;
        for (var wv = 0; wv < nW; wv++) {
          var wd = [];
          for (var en = 0; en < cnt; en++) wd.push({ type: rng.pick(pool) });
          waveDefs.push(wd);
        }
      } else if (r.role === 'elite') {
        waveDefs.push([{ type: CFG.elite, elite: true }, { type: rng.pick(pool) }, { type: rng.pick(pool) }]);
      } else if (r.role === 'exit') {
        waveDefs.push(CFG.guard.map(function (g9) { return { type: g9 }; }));
      }
      for (var wv2 = 0; wv2 < waveDefs.length; wv2++) {
        var spots = pickSpots(waveDefs[wv2].length);
        if (!spots) return { fail: 'spawns' };
        r.spawns.push(waveDefs[wv2].map(function (sd, n2) {
          var o3 = { type: sd.type, x: spots[n2][0], y: spots[n2][1] };
          if (sd.elite) o3.elite = true;
          return o3;
        }));
      }
      if (r.role === 'boss') r.spawns.push([{ type: 'boss', x: r.cx, y: r.cy }]);
    }

    // corridor lights
    var cColor = CFG.lights.corr;
    var allL = [];
    for (i = 0; i < N; i++) allL = allL.concat(rooms[i].lights);
    for (e = 0; e < edges.length; e++) {
      var ln = edges[e]._line;
      for (var lc = 4; lc < ln.length; lc += 8) {
        var Lx = ln[lc][0] + 0.5, Ly = ln[lc][1] + 0.5, okL = true;
        for (q2 = 0; q2 < corridorLights.length; q2++) if (cheb(corridorLights[q2].x, corridorLights[q2].y, Lx, Ly) < 5) { okL = false; break; }
        for (q2 = 0; okL && q2 < allL.length; q2++) if (cheb(allL[q2].x, allL[q2].y, Lx, Ly) < 4) okL = false;
        if (okL) corridorLights.push({ x: Lx, y: Ly, color: COLORS[cColor].slice(), radius: 4.5, intensity: 0.55, kind: cColor, corridor: true, edge: e });
      }
    }
    for (e = 0; e < edges.length; e++) { delete edges[e]._line; delete edges[e]._score; }

    var startR = rooms[startId], exitR = rooms[bossOrExit];
    return {
      seed: baseSeed, zone: zone, attempts: 0, W: W, H: H,
      tiles: tiles, roomId: roomId, rooms: rooms, edges: edges,
      start: { x: startR.cx, y: startR.cy },
      exit: { x: exitR.cx, y: exitR.cy },
      corridorLights: corridorLights, secretWall: secretWall, theme: CFG.id,
      valid: false, report: null
    };
  }

  // ---------------------------------------------------------------- validation
  function validate(z) {
    var W = z.W, H = z.H, t = z.tiles, i, e;
    var gateMask = new Uint8Array(W * H);
    for (e = 0; e < z.edges.length; e++) {
      var g = z.edges[e].gate;
      if (g) for (i = 0; i < g.length; i++) gateMask[g[i][1] * W + g[i][0]] = 1;
    }
    var sw = z.secretWall;
    if (sw) sw.cells.forEach(function (c) { gateMask[c[1] * W + c[0]] = 1; });
    function flood(gatesClosed) {
      var seen = new Uint8Array(W * H), q = new Int32Array(W * H), qh = 0, qt = 0;
      var s = z.start.y * W + z.start.x;
      if (!isWalk(t[s])) return seen;
      seen[s] = 1; q[qt++] = s;
      while (qh < qt) {
        var k = q[qh++], x = k % W;
        var nb = [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, k - W, k + W];
        for (var d = 0; d < 4; d++) {
          var n = nb[d];
          if (n < 0 || n >= W * H || seen[n] || !isWalk(t[n])) continue;
          if (gatesClosed && gateMask[n]) continue;
          seen[n] = 1; q[qt++] = n;
        }
      }
      return seen;
    }
    var closed = flood(true), open = flood(false);
    var total = 0, reachOpen = 0, reachClosed = 0;
    for (i = 0; i < W * H; i++) {
      if (!isWalk(t[i])) continue;
      total++;
      if (open[i]) reachOpen++;
      if (closed[i]) reachClosed++;
    }
    var at = function (p) { return p.y * W + p.x; };
    var requiredReachable = !!closed[at(z.start)] && !!closed[at(z.exit)];
    var everyRoomReachable = true, spawnsOnFloor = true, trapsOnFloor = true, doorsOk = true, secretOk = true;
    for (i = 0; i < z.rooms.length; i++) {
      var r = z.rooms[i], c = r.cy * W + r.cx;
      if (r.role === 'secret') { if (closed[c] || !open[c]) secretOk = false; continue; }
      if (!closed[c]) { everyRoomReachable = false; if (r.critical) requiredReachable = false; }
      if (!r.doors.length) doorsOk = false;
      for (var w = 0; w < r.spawns.length; w++) for (var s2 = 0; s2 < r.spawns[w].length; s2++) {
        var sp = r.spawns[w][s2], sk = sp.y * W + sp.x;
        if (!((t[sk] === TILE.FLOOR || t[sk] === TILE.WATER) && z.roomId[sk] === r.id)) spawnsOnFloor = false;
      }
      for (var tt = 0; tt < r.traps.length; tt++) {
        var tk = r.traps[tt].y * W + r.traps[tt].x;
        if (t[tk] !== TILE.FLOOR || z.roomId[tk] !== r.id || gateMask[tk]) trapsOnFloor = false;
      }
    }
    var rep = {
      reachableFloor: reachClosed,
      reachableOpen: reachOpen,
      totalWalkable: total,
      allReachable: reachOpen === total,
      requiredReachable: requiredReachable,
      everyRoomReachable: everyRoomReachable,
      spawnsOnFloor: spawnsOnFloor,
      trapsOnFloor: trapsOnFloor,
      doorsOk: doorsOk,
      secretOk: secretOk // sealed while the cracked wall stands, reachable once it falls
    };
    rep.ok = rep.allReachable && rep.requiredReachable && rep.everyRoomReachable && rep.spawnsOnFloor && rep.trapsOnFloor && rep.doorsOk && rep.secretOk;
    return rep;
  }

  // ---------------------------------------------------------------- entry
  function generate(seed, zoneIndex) {
    var zone = Math.max(0, Math.min(ZONE_CFG.length - 1, zoneIndex | 0));
    var baseSeed = typeof seed === 'string' ? hashSeed(seed) : (Math.floor(Number(seed) || 0) >>> 0);
    var s = hashSeed(baseSeed, zone, 0x57D3);
    var last = null, fails = [];
    for (var a = 1; a <= MAX_ATTEMPTS; a++) {
      var z = attempt(s, zone, baseSeed);
      if (z && !z.fail) {
        z.attempts = a;
        z.report = validate(z);
        z.valid = z.report.ok;
        if (z.valid) { z.report.failures = fails; return z; }
        fails.push('validate');
        last = z;
      } else fails.push(z ? z.fail : 'null');
      s = (Math.imul(s, 9301) + 49297) >>> 0;
    }
    if (last) { last.attempts = MAX_ATTEMPTS; last.report.failures = fails; return last; }
    return { seed: baseSeed, zone: zone, attempts: MAX_ATTEMPTS, W: 0, H: 0, tiles: new Uint8Array(0), roomId: new Int16Array(0),
      rooms: [], edges: [], start: { x: 0, y: 0 }, exit: { x: 0, y: 0 }, corridorLights: [], valid: false,
      report: { ok: false, failures: fails } };
  }

  root.WD = root.WD || {};
  root.WD.Dungeon = { generate: generate, validate: validate, mulberry32: mulberry32, hashSeed: hashSeed, TILE: TILE, ZONE_CFG: ZONE_CFG };
})(typeof window !== 'undefined' ? window : globalThis);
