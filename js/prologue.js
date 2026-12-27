// Prologue cutscene: 4 short pixel panels assembled from the game's own atlas sprites
// (2D canvas at 160x90, integer-scaled), typewriter captions, Space/Enter/click = next, Esc = skip.
(function (root) {
  const WD = (root.WD = root.WD || {});
  const PW = 160, PH = 90;

  // copy an atlas region into ImageData; anchor = region ox/oy; tint multiplies RGB
  function blit(img, name, x, y, o = {}) {
    const A = WD.Atlas, rg = A.regions[name]; if (!rg) return;
    const t = o.tint || [1, 1, 1], flip = !!o.flip, a = o.alpha == null ? 1 : o.alpha;
    const x0 = Math.round(x - (flip ? rg.w - 1 - rg.ox : rg.ox)), y0 = Math.round(y - rg.oy);
    for (let j = 0; j < rg.h; j++) for (let i = 0; i < rg.w; i++) {
      const si = ((rg.y + j) * A.W + rg.x + (flip ? rg.w - 1 - i : i)) * 4; if (!A.albedo[si + 3]) continue;
      const X = x0 + i, Y = y0 + j; if (X < 0 || Y < 0 || X >= PW || Y >= PH) continue;
      const di = (Y * PW + X) * 4, d = img.data;
      d[di] = d[di] * (1 - a) + A.albedo[si] * t[0] * a; d[di + 1] = d[di + 1] * (1 - a) + A.albedo[si + 1] * t[1] * a; d[di + 2] = d[di + 2] * (1 - a) + A.albedo[si + 2] * t[2] * a; d[di + 3] = 255;
    }
  }
  function rect(img, x, y, w, h, c, a = 1) {
    const d = img.data;
    for (let j = Math.max(0, y | 0); j < Math.min(PH, (y + h) | 0); j++) for (let i = Math.max(0, x | 0); i < Math.min(PW, (x + w) | 0); i++) {
      const di = (j * PW + i) * 4; d[di] = d[di] * (1 - a) + c[0] * a; d[di + 1] = d[di + 1] * (1 - a) + c[1] * a; d[di + 2] = d[di + 2] * (1 - a) + c[2] * a; d[di + 3] = 255;
    }
  }
  // dithered radial glow (pixel-art light pool, no smooth gradients)
  const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function glow(img, cx, cy, r, c, k) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      if (x < 0 || y < 0 || x >= PW || y >= PH) continue; const d = Math.hypot(x - cx, y - cy) / r; if (d > 1) continue;
      const v = (1 - d) * k; const q = Math.floor(v * 4 + B4[(y & 3) * 4 + (x & 3)] / 16) / 4; if (q <= 0) continue;
      rect(img, x, y, 1, 1, c, Math.min(0.85, q));
    }
  }
  const hash = (i, s) => { let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ s; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  function sky(img, bands) { const h = Math.ceil(PH / bands.length); bands.forEach((c, i) => rect(img, 0, i * h, PW, h, c)); }
  function stars(img, t, n, maxY) { for (let i = 0; i < n; i++) { const x = hash(i, 1) * PW | 0, y = hash(i, 2) * maxY | 0; const tw = Math.sin(t * 2 + i * 1.7) > 0.6 ? 255 : 150; rect(img, x, y, 1, 1, [tw, tw, Math.min(255, tw + 30)]); } }
  function roofs(img, base, col) {
    for (let x = 0; x < PW; x++) { const hgt = 8 + ((Math.floor(x / 14) * 7) % 9) + (x % 14 < 7 ? x % 14 : 14 - x % 14) * 0.6; rect(img, x, base - hgt, 1, hgt + 40, col); }
    for (let i = 0; i < 9; i++) { const x = 6 + i * 17 + (hash(i, 7) * 6 | 0), y = base - 4 - (hash(i, 8) * 6 | 0); rect(img, x, y, 2, 2, [255, 196, 90], 0.25); }
  }
  function moru(img, x, y, t, whisk) {
    blit(img, 'moru_tail', x + 4, y - 5); blit(img, 'moru_tail', x + 5, y - 7); blit(img, 'moru_tail', x + 6, y - 9); blit(img, 'moru_tailtip', x + 6, y - 11);
    blit(img, 'moru_leg', x - 2, y); blit(img, 'moru_leg', x + 2, y);
    const bob = Math.floor(t * 0.8) % 3 === 0 ? -1 : 0;
    blit(img, 'moru_body_f', x, y - 3 + bob); blit(img, 'moru_arm', x - 4, y - 8 + bob); blit(img, 'moru_arm', x + 4, y - 8 + bob);
    blit(img, 'moru_head_f', x, y - 8 + bob);
    const tw = whisk && Math.floor(t * 10) % 2 ? 1 : 0, wc = whisk ? [200, 255, 170] : [230, 228, 240], hy = y - 11 + bob;
    [[-6, 0], [-7, -tw], [6, 0], [7, -tw], [-6, 2], [-7, 2 + tw], [6, 2], [7, 2 + tw]].forEach(([dx, dy]) => rect(img, x + dx, hy + dy, 1, 1, wc));
  }

  const PANELS = [
    { // 1. silent bell on the rooftops
      draw(img, t) {
        sky(img, [[10, 9, 24], [14, 12, 34], [20, 16, 46], [26, 20, 56]]); stars(img, t, 40, 50);
        glow(img, 132, 16, 11, [120, 112, 90], 0.35); rect(img, 128, 12, 8, 8, [250, 244, 214]); rect(img, 129, 11, 6, 10, [250, 244, 214]); rect(img, 131, 13, 3, 3, [214, 206, 180]);
        roofs(img, 72, [18, 14, 26]);
        rect(img, 72, 34, 16, 40, [22, 17, 32]); rect(img, 70, 30, 20, 5, [30, 24, 44]); rect(img, 76, 22, 8, 9, [26, 20, 38]); // bell tower
        blit(img, 'moonbell', 80, 33, { tint: [0.45, 0.45, 0.55] }); // dark: it does not ring
        if (Math.floor(t * 1.5) % 2) rect(img, 79, 15, 3, 1, [150, 150, 170]);
      },
    },
    { // 2. Nocturn swallowed the bell
      draw(img, t) {
        sky(img, [[8, 6, 18], [12, 9, 26], [16, 12, 34], [20, 15, 40]]); stars(img, t, 30, 60);
        roofs(img, 82, [14, 10, 20]);
        const b = Math.floor(t * 1.2) % 2, f = Math.round(Math.sin(t * 6) * 2);
        glow(img, 80, 60, 20, [150, 120, 50], 0.4 + 0.12 * Math.sin(t * 3));
        blit(img, 'owl_wing1', 50, 50 + f); blit(img, 'owl_wing1', 110, 50 + f, { flip: true });
        blit(img, 'owl_body', 80, 70 - b); blit(img, 'owl_head', 80, 50 - b);
      },
    },
    { // 3. sleeping cats; dreams sink and harden into a maze
      draw(img, t) {
        sky(img, [[16, 14, 28], [20, 18, 34]]);
        rect(img, 0, 36, PW, 4, [40, 32, 44]); rect(img, 0, 40, PW, 50, [12, 14, 22]);
        [[30, [1, 1, 1]], [80, [1.25, 0.85, 0.6]], [128, [1.3, 1.3, 1.25]]].forEach(([x, tint], i) => {
          blit(img, 'moru_down', x, 36, { tint, flip: i === 1 });
          const zt = (t * 0.7 + i * 0.4) % 1, zx = Math.round(x + 6 + zt * 4), zy = Math.round(24 - zt * 10);
          [[0, 0], [1, 0], [2, 0], [3, 0], [2, 1], [1, 2], [0, 3], [1, 3], [2, 3], [3, 3]].forEach(([a, b]) => rect(img, zx + a, zy + b, 1, 1, [210, 210, 240], 1 - zt)); // 'Z'
        });
        // maze lines forming below
        for (let i = 0; i < 6; i++) { const y = 50 + i * 7; rect(img, 10 + (i % 2) * 12, y, 140 - (i % 3) * 20, 1, [44, 54, 70]); rect(img, 20 + i * 22, 46, 1, 40, [36, 44, 60]); }
        for (let i = 0; i < 18; i++) { const x = hash(i, 3) * PW | 0, sp = 6 + hash(i, 4) * 10, y = 38 + ((t * sp + hash(i, 5) * 50) % 52); rect(img, x, y, 1, 2, [150, 220, 255], 0.8); }
      },
    },
    { // 4. Moru raises whiskers at the cistern hatch
      draw(img, t) {
        sky(img, [[10, 18, 22], [14, 24, 28], [18, 30, 34]]);
        rect(img, 0, 60, PW, 30, [22, 34, 38]); for (let x = 0; x < PW; x += 8) rect(img, x, 60, 1, 30, [16, 26, 30]);
        glow(img, 78, 54, 34, [255, 214, 140], 0.6);
        blit(img, 'stairs', 112, 66, { tint: [0.9, 0.95, 1] });
        moru(img, 74, 70, t, true);
        stars(img, t * 0.5, 8, 30);
      },
    },
  ];

  const ENDING = [
    { // E1. Moru taps the Moon Bell: rings ripple out
      draw(img, t) {
        sky(img, [[16, 12, 32], [20, 16, 42], [24, 19, 50]]);
        rect(img, 0, 66, PW, 24, [30, 26, 58]); for (let x = 0; x < PW; x += 10) rect(img, x, 66, 1, 24, [24, 21, 48]);
        glow(img, 96, 52, 26, [140, 120, 60], 0.55);
        for (let k = 0; k < 3; k++) { const r = ((t * 26 + k * 17) % 52); for (let a = 0; a < 64; a++) { const an = a / 64 * Math.PI * 2; rect(img, Math.round(96 + Math.cos(an) * r), Math.round(52 + Math.sin(an) * r * 0.7), 1, 1, [255, 244, 200], Math.max(0, 0.8 - r / 60)); } }
        blit(img, 'moonbell', 96, 58);
        moru(img, 70, 70, t, false); rect(img, 77, 60, 3, 1, [189, 186, 201]); // paw reaching out
      },
    },
    { // E2. the sound climbs back up through archive, foundry and cistern
      draw(img, t) {
        // cross-section of all five zones, top to bottom in play order
        [[22, 40, 44], [38, 34, 20], [60, 34, 22], [36, 52, 70], [30, 26, 62]].forEach((c, i) => { rect(img, 0, i * 18, PW, 18, c); for (let x = 0; x < PW; x += 6) rect(img, x + (i * 3) % 6, 17 + i * 18, 3, 1, [0, 0, 0], 0.5); });
        [['crystal', 22, 17], ['moss', 120, 17], ['crystal', 142, 17], ['mushroom', 28, 35], ['glowshroom', 122, 35], ['pinkshroom', 138, 35], ['anvil', 30, 53], ['candlepile', 128, 53], ['gear', 26, 70], ['icecrystal', 118, 71], ['spring', 136, 71], ['bookpile', 26, 89], ['candle', 120, 89], ['globe', 140, 89]].forEach(([n, x, yy]) => blit(img, n, x, yy, { tint: [0.85, 0.85, 0.9] }));
        const y = PH - ((t * 34) % (PH + 20));
        glow(img, 80, y, 14, [255, 240, 180], 0.7); rect(img, 79, y - 2, 3, 5, [255, 250, 220]);
        for (let k = 0; k < 6; k++) rect(img, 80, y + 6 + k * 3, 1, 2, [255, 230, 160], 0.7 - k * 0.1);
      },
    },
    { // E3. dawn over the town, cats wake and stretch
      draw(img, t) {
        sky(img, [[60, 52, 110], [150, 90, 120], [240, 150, 110], [255, 205, 140]]);
        const sy = 70 - Math.min(10, t * 3); glow(img, 80, sy, 26, [255, 230, 160], 0.6); for (let y = -9; y <= 9; y++) { const w = Math.sqrt(81 - y * y) | 0; rect(img, 80 - w, sy + y, w * 2, 1, [255, 236, 170]); }
        roofs(img, 76, [52, 36, 58]);
        [[22, 58], [58, 54], [104, 56], [140, 60]].forEach(([x, y], i) => { const up = Math.floor(t * 2 + i) % 3 === 0 ? -1 : 0; blit(img, 'moru_head_f', x, y + up, { tint: [[1, 1, 1], [1.3, 0.9, 0.6], [1.3, 1.3, 1.25], [0.7, 0.7, 0.75]][i] }); });
      },
    },
    { // E4. small Nocturn naps by Moru's scarf
      draw(img, t) {
        sky(img, [[40, 28, 30], [52, 36, 36]]); rect(img, 0, 58, PW, 32, [70, 46, 40]);
        glow(img, 80, 60, 40, [255, 200, 130], 0.55);
        blit(img, 'cushion', 80, 74);
        moru(img, 70, 72, t, false);
        blit(img, 'owl_small', 90, 74);
        const zt = (t * 0.6) % 1, zx = Math.round(96 + zt * 4), zy = Math.round(56 - zt * 10);
        [[0, 0], [1, 0], [2, 0], [3, 0], [2, 1], [1, 2], [0, 3], [1, 3], [2, 3], [3, 3]].forEach(([a, b]) => rect(img, zx + a, zy + b, 1, 1, [240, 230, 255], 1 - zt));
        blit(img, 'moonbell', 120, 72, { tint: [1, 1, 1] });
      },
    },
  ];

  const Prologue = {
    active: false,
    play(onDone) { this.run(PANELS, WD.STORY.prologue, onDone); },
    ending(onDone) { this.run(ENDING, WD.STORY.ending, onDone); },
    run(PANELS, lines, onDone) {
      const sec = document.getElementById('prologue'), cv = document.getElementById('pro-cv'), cap = document.getElementById('pro-text');
      const ctx = cv.getContext('2d'); const img = ctx.createImageData(PW, PH);
      let i = -1, shown = 0, t0 = 0, doneAt = 0, raf = 0;
      this.active = true; sec.classList.remove('hidden');
      const fit = () => { const s = Math.max(1, Math.floor(Math.min(innerWidth / PW, innerHeight * 0.72 / PH))); cv.style.width = PW * s + 'px'; cv.style.height = PH * s + 'px'; };
      fit(); addEventListener('resize', fit);
      const finish = () => {
        if (!this.active) return; this.active = false; cancelAnimationFrame(raf);
        removeEventListener('keydown', onKey, true); removeEventListener('resize', fit); sec.removeEventListener('click', onClick);
        sec.classList.add('fadeout'); setTimeout(() => { sec.classList.add('hidden'); sec.classList.remove('fadeout'); onDone && onDone(); }, 350);
      };
      const next = () => {
        if (i >= 0 && shown < lines[i].length) { shown = lines[i].length; return; } // complete the sentence first
        i++; if (i >= PANELS.length) { finish(); return; }
        shown = 0; t0 = performance.now(); doneAt = 0; WD.Audio.sfx(i === PANELS.length - 1 ? 'sense' : 'ui');
        sec.querySelector('.pro-count').textContent = `${i + 1} / ${PANELS.length}`;
        cv.classList.remove('cut'); void cv.offsetWidth; cv.classList.add('cut');
      };
      const onKey = e => {
        e.stopImmediatePropagation(); e.preventDefault();
        if (e.repeat) return;
        if (e.code === 'Escape') finish(); else if (['Space', 'Enter', 'NumpadEnter', 'KeyJ', 'KeyZ'].includes(e.code)) next();
      };
      const onClick = () => next();
      addEventListener('keydown', onKey, true); sec.addEventListener('click', onClick);
      const frame = now => {
        if (!this.active) return;
        const t = (now - t0) / 1000;
        img.data.fill(0); PANELS[i].draw(img, now / 1000); ctx.putImageData(img, 0, 0);
        const want = Math.floor(t * 22); if (shown < want) shown = Math.min(lines[i].length, want);
        cap.textContent = lines[i].slice(0, shown);
        if (shown >= lines[i].length) { if (!doneAt) doneAt = now; else if (now - doneAt > 3000) next(); }
        raf = requestAnimationFrame(frame);
      };
      next(); raf = requestAnimationFrame(frame);
    },
  };
  WD.Prologue = Prologue;
})(typeof window !== 'undefined' ? window : globalThis);
