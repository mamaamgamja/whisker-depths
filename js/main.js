// Boot, input, fixed-timestep loop (60 Hz logic, render with interpolation).
(function (root) {
  const WD = root.WD;
  const canvas = document.getElementById('gl');
  let R;
  try { R = new WD.Renderer(canvas); }
  catch (err) { document.body.innerHTML = `<p style="color:#fff;padding:40px;font-size:18px">이 브라우저에서 WebGL2를 시작할 수 없습니다.<br>${String(err.message || err)}</p>`; throw err; }
  const game = new WD.Game(R);
  const ui = new WD.UI(game); game.ui = ui;
  const dev = new WD.Dev(game); game.devPanel = dev;

  // extra game hooks used by title/dev tools
  game.loadZoneForTitle = function () { this.player = this.makePlayer(); this.loadZone(0); };
  game.devStart = function (seed, z) {
    this.seedStr = String(seed); this.seed = WD.seedFromString(seed); if (!this.player || this.player.dead) this.player = this.makePlayer();
    this.player.dead = false; this.player.hp = Math.max(1, this.player.hp);
    ['title', 'death', 'victory', 'pause', 'choice'].forEach(id => document.getElementById(id).classList.add('hidden'));
    document.getElementById('hud').classList.remove('hidden');
    this.loadZone(z); this.state = 'play'; this.A.setMusic('zone', z); ui.updateHud();
  };
  game.devTeleportExit = function () {
    const r = this.Z.rooms.find(q => q.role === 'exit' || q.role === 'boss'); if (!r) return;
    const p = this.player; p.x = p.px = (r.cx + 0.5) * 16; p.y = p.py = (r.cy + 0.5) * 16 + 40; this.camX = p.x; this.camY = p.y;
  };

  game.devTeleportRole = function (role, k) {
    const rs = this.Z.rooms.filter(q => q.role === role); const r = rs[(k || 0) % rs.length]; if (!r) return null;
    const p = this.player; p.x = p.px = (r.cx + 0.5) * 16; p.y = p.py = (r.cy + 0.5) * 16; this.camX = p.x; this.camY = p.y; return r.id;
  };
  // ---- input
  const I = game.input;
  const gameKeys = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  window.addEventListener('keydown', e => {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (WD.Prologue && WD.Prologue.active) return; // the cutscene owns input
    WD.Audio.init();
    if (e.code === 'F3' || e.code === 'Backquote') { dev.toggle(); e.preventDefault(); return; }
    if (ui.key(e)) { e.preventDefault(); return; }
    if (e.code === 'Tab' || e.code === 'KeyM') { game.mapBig = !game.mapBig; e.preventDefault(); return; }
    if (gameKeys.has(e.code)) e.preventDefault();
    if (!e.repeat) I.pressed[e.code] = true;
    I.keys[e.code] = true;
  });
  window.addEventListener('keyup', e => { I.keys[e.code] = false; });
  window.addEventListener('blur', () => { I.keys = {}; if (game.state === 'play') ui.pause(); });
  const toView = e => {
    const vr = R.viewRect || [0, 0, 1, 1], dpr = window.devicePixelRatio || 1;
    return [((e.clientX * dpr) - vr[0]) / vr[2] * R.VW, ((e.clientY * dpr) - vr[1]) / vr[3] * R.VH];
  };
  canvas.addEventListener('mousemove', e => { const [x, y] = toView(e); I.mouse.x = x; I.mouse.y = y; I.mouse.moved = 2.5; });
  canvas.addEventListener('mousedown', e => { WD.Audio.init(); const [x, y] = toView(e); I.mouse.x = x; I.mouse.y = y; I.mouse.moved = 2.5; I.pressed['Mouse' + e.button] = true; e.preventDefault(); });
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  // ---- loop
  const DT = WD.DT; let acc = 0, last = performance.now();
  function frame(now) {
    const dtMs = Math.min(250, now - last); last = now; acc += dtMs / 1000;
    const t0 = performance.now(); let n = 0;
    while (acc >= DT && n < 5) { game.update(); acc -= DT; n++; }
    if (n === 5) acc = 0;
    const t1 = performance.now();
    game.render(Math.min(1, acc / DT));
    document.body.classList.toggle('playing', game.state === 'play');
    const t2 = performance.now();
    dev.frame(dtMs, t1 - t0, t2 - t1);
    requestAnimationFrame(frame);
  }
  ui.titleScreen();
  requestAnimationFrame(frame);
  // test hook for automated browser QA (read-only helpers + cheats mirror the dev panel)
  root.__WD = { game, R, ui, dev,
    // advance the fixed-step simulation n ticks (60 = 1s) and render once: lets QA run without rAF/focus
    step(n, keys) { const I = game.input; if (keys) keys.forEach(k => I.keys[k] = true); for (let i = 0; i < n; i++) game.update(); if (keys) keys.forEach(k => I.keys[k] = false); game.render(1); return game.state; },
    press(code, n) { game.input.pressed[code] = true; game.update(); return this.step(n || 0); },
  };
})(window);
