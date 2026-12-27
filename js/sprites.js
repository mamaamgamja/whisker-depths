// Procedural pixel-art atlas: every character/prop/tile is built from shape primitives or
// small pixel maps, packed into one albedo atlas plus a generated normal+emission atlas.
// Light is never painted: albedo stays in flat mid-tones; normals are derived from shape.
(function (root) {
  const WD = (root.WD = root.WD || {});
  const P = WD.PAL;
  const AW = 1024, AH = 1024;

  function rgbOf(col) {
    if (col == null) return null;
    if (P[col]) { const c = WD.hexToRgb(P[col][0]); c.em = !!P[col][1]; return c; }
    if (typeof col === 'string' && col[0] === '#') return WD.hexToRgb(col);
    return col; // [r,g,b]
  }

  // deterministic noise for texturing (art is part of the seedless "house style")
  function hash2(x, y, s) {
    let h = (x * 374761393 + y * 668265263 + s * 2246822519) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  class Canvas {
    constructor(w, h) {
      this.w = w; this.h = h;
      this.c = new Uint8ClampedArray(w * h * 4);
      this.em = new Uint8Array(w * h);
      this.nrm = null; // optional explicit normals Float32Array(w*h*3)
    }
    px(x, y, col, em) {
      x |= 0; y |= 0;
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
      const c = rgbOf(col); if (!c) return;
      const i = (y * this.w + x) * 4;
      this.c[i] = c[0]; this.c[i + 1] = c[1]; this.c[i + 2] = c[2]; this.c[i + 3] = 255;
      this.em[y * this.w + x] = em || c.em ? 1 : 0;
    }
    clear(x, y) { if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; this.c[(y * this.w + x) * 4 + 3] = 0; this.em[y * this.w + x] = 0; }
    get(x, y) { if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 0; return this.c[(y * this.w + x) * 4 + 3]; }
    rect(x, y, w, h, col, em) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, col, em); }
    ell(cx, cy, rx, ry, col, em) {
      for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
        for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
          const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
          if (dx * dx + dy * dy <= 1) this.px(x, y, col, em);
        }
    }
    map(rows, x0, y0, flip) {
      rows.forEach((r, y) => {
        for (let x = 0; x < r.length; x++) {
          const ch = r[flip ? r.length - 1 - x : x];
          if (ch !== '.' && ch !== ' ') this.px(x0 + x, y0 + y, ch);
        }
      });
    }
    outline(col) {
      const add = [];
      for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
        if (this.get(x, y)) continue;
        if (this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1)) add.push([x, y]);
      }
      add.forEach(([x, y]) => this.px(x, y, col));
    }
    // stripes / pattern: recolor existing opaque pixels by predicate
    recolor(pred, col) {
      for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++)
        if (this.get(x, y) && pred(x, y, this)) this.px(x, y, col);
    }
    isCol(x, y, col) {
      const c = rgbOf(col); const i = (y * this.w + x) * 4;
      return this.get(x, y) && this.c[i] === c[0] && this.c[i + 1] === c[1] && this.c[i + 2] === c[2];
    }
  }

  const regions = {};
  const albedo = new Uint8ClampedArray(AW * AH * 4);
  const normal = new Uint8ClampedArray(AW * AH * 4);
  let shelfX = 1, shelfY = 1, shelfH = 0;

  // Normal generation (form). mode: bevel | flat | height | face
  function buildNormals(cv, mode, opt) {
    const { w, h } = cv; const out = new Float32Array(w * h * 3);
    let H = new Float32Array(w * h);
    const R = opt.bevel || 3;
    if (mode === 'bevel' || mode === 'face' || mode === 'dome') {
      // distance to transparent (chebyshev-ish BFS), clamped -> height field
      const d = new Int16Array(w * h).fill(999); const q = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!cv.get(x, y)) { d[y * w + x] = 0; q.push(x, y); }
      }
      // border counts as transparent
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (cv.get(x, y) && (x === 0 || y === 0 || x === w - 1 || y === h - 1)) { if (d[y * w + x] > 1) { d[y * w + x] = 1; q.push(x, y); } }
      for (let k = 0; k < q.length; k += 2) {
        const x = q[k], y = q[k + 1], v = d[y * w + x];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          if (d[ny * w + nx] > v + 1) { d[ny * w + nx] = v + 1; q.push(nx, ny); }
        }
      }
      for (let i = 0; i < w * h; i++) { const t = Math.min(d[i], R) / R; H[i] = mode === 'dome' ? Math.sqrt(t) : t; }
    }
    if (mode === 'height' || mode === 'face' || opt.detail) {
      for (let i = 0; i < w * h; i++) {
        const l = (cv.c[i * 4] + cv.c[i * 4 + 1] + cv.c[i * 4 + 2]) / 765;
        H[i] = (mode === 'height' ? 0 : H[i]) + l * (opt.detail || 0.6);
      }
    }
    const k = opt.strength || 1.4;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const hx0 = H[y * w + Math.max(0, x - 1)], hx1 = H[y * w + Math.min(w - 1, x + 1)];
      const hy0 = H[Math.max(0, y - 1) * w + x], hy1 = H[Math.min(h - 1, y + 1) * w + x];
      let nx = (hx0 - hx1) * k, ny = (hy0 - hy1) * k, nz = 1;
      if (mode === 'flat') { nx = 0; ny = 0; }
      if (mode === 'face') { ny += 1.1; nz = 0.7; } // vertical surface facing the camera (south)
      const L = Math.hypot(nx, ny, nz); out[i * 3] = nx / L; out[i * 3 + 1] = ny / L; out[i * 3 + 2] = nz / L;
    }
    if (cv.nrm) for (let i = 0; i < w * h; i++) if (cv.nrm[i * 3 + 2] !== 0) { out[i * 3] = cv.nrm[i * 3]; out[i * 3 + 1] = cv.nrm[i * 3 + 1]; out[i * 3 + 2] = cv.nrm[i * 3 + 2]; }
    return out;
  }

  // def(name, w, h, draw(cv), {ox, oy, normal, bevel})
  function def(name, w, h, draw, opt = {}) {
    const cv = new Canvas(w, h);
    draw(cv);
    if (opt.outline) cv.outline(opt.outline);
    const N = buildNormals(cv, opt.normal || 'bevel', opt);
    if (shelfX + w + 1 > AW) { shelfX = 1; shelfY += shelfH + 2; shelfH = 0; }
    const X = shelfX, Y = shelfY; shelfX += w + 2; shelfH = Math.max(shelfH, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4, di = ((Y + y) * AW + X + x) * 4, a = cv.c[si + 3];
      albedo[di] = cv.c[si]; albedo[di + 1] = cv.c[si + 1]; albedo[di + 2] = cv.c[si + 2]; albedo[di + 3] = a;
      const ni = (y * w + x) * 3;
      normal[di] = (N[ni] * 0.5 + 0.5) * 255; normal[di + 1] = (N[ni + 1] * 0.5 + 0.5) * 255; normal[di + 2] = (N[ni + 2] * 0.5 + 0.5) * 255;
      normal[di + 3] = cv.em[y * w + x] ? 255 : (opt.glow ? opt.glow : 0);
    }
    regions[name] = { x: X, y: Y, w, h, ox: opt.ox != null ? opt.ox : w >> 1, oy: opt.oy != null ? opt.oy : h - 1, name };
    return regions[name];
  }
  // rotate an existing canvas-draw by 90deg steps (exact for pixels)
  function defRot(name, w, h, draw, steps, opt) {
    for (let s = 0; s < steps; s++) {
      def(name + s, s % 2 ? h : w, s % 2 ? w : h, cv => {
        const src = new Canvas(w, h); draw(src);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (!src.get(x, y)) continue;
          let X = x, Y = y;
          for (let r = 0; r < s; r++) { const t = X; X = (r % 2 ? w : h) - 1 - Y; Y = t; }
          const i = (y * w + x) * 4; cv.px(X, Y, [src.c[i], src.c[i + 1], src.c[i + 2]], src.em[y * w + x]);
        }
      }, Object.assign({}, opt, { ox: (s % 2 ? h : w) >> 1, oy: (s % 2 ? w : h) >> 1 }));
    }
  }

  // ---------------------------------------------------------------- utilities
  def('px', 1, 1, cv => cv.px(0, 0, '#ffffff'), { normal: 'flat', ox: 0, oy: 0 });
  def('glowpx', 1, 1, cv => cv.px(0, 0, '#ffffff', 1), { normal: 'flat', ox: 0, oy: 0 });
  def('shadow', 14, 6, cv => cv.ell(7, 3, 7, 3, '#000000'), { normal: 'flat', ox: 7, oy: 3 });
  def('shadowL', 30, 10, cv => cv.ell(15, 5, 15, 5, '#000000'), { normal: 'flat', ox: 15, oy: 5 });

  // ---------------------------------------------------------------- MORU (cat hero)
  // head 9x8: front / back / side (faces right). Ears+eyes+nose carry identity.
  // Ramp: a (stripe) < b (shade fur) < c (fur) < d (cream) < e (muzzle/paw). Tabby stripes are
  // material, not light: they run in the same direction on every pose.
  const HEAD_F = [
    'kk.....kk',
    'kpk...kpk',
    'kcckakcck',
    'kacacacak',
    'kcGkckGck',
    'kcddpddck',
    '.kdeeedk.',
    '..kkkkk..'];
  const HEAD_F_BLINK = [
    'kk.....kk',
    'kpk...kpk',
    'kcckakcck',
    'kacacacak',
    'kcakckack',
    'kcddpddck',
    '.kdeeedk.',
    '..kkkkk..'];
  const HEAD_B = [
    'kk.....kk',
    'kbk...kbk',
    'kcckkkcck',
    'kcacacack',
    'kcacacack',
    'kccacacck',
    '.kcacack.',
    '..kkkkk..'];
  const HEAD_S = [ // faces right: both ears visible, snout + nose at the right edge
    '.kk.kk...',
    '.kpkbk...',
    'kccccckk.',
    'kacacGck.',
    'kcacccdkk',
    'kccaddeep',
    '.kccdeek.',
    '..kkkkk..'];
  def('moru_head_f', 9, 8, cv => cv.map(HEAD_F, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_head_fb', 9, 8, cv => cv.map(HEAD_F_BLINK, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_head_b', 9, 8, cv => cv.map(HEAD_B, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_head_s', 9, 8, cv => cv.map(HEAD_S, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  // body: yellow guild scarf (with knot tail on the back), cream belly, tabby flanks
  def('moru_body_f', 7, 6, cv => cv.map(['kyyyyyk', 'kYyYyYk', 'kadedak', 'kcdddck', 'kacdcak', '.kkkkk.'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moru_body_b', 7, 6, cv => cv.map(['kyyyyyk', 'kYyyyYk', 'kcaYack', 'kccyack', 'kcacack', '.kkkkk.'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moru_body_s', 6, 6, cv => cv.map(['kyyyyk', 'kYyyYk', 'kacddk', 'kcadek', 'kacddk', '.kkkk.'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moru_arm', 3, 4, cv => cv.map(['kck', 'kak', 'kek', '.k.'], 0, 0), { ox: 1, oy: 0, bevel: 1 });
  def('moru_leg', 3, 4, cv => cv.map(['kck', 'kak', 'kek', 'kkk'], 0, 0), { ox: 1, oy: 3, bevel: 1 });
  def('moru_legs', 4, 4, cv => cv.map(['kcck', 'kaak', 'keek', 'kkkk'], 0, 0), { ox: 2, oy: 3, bevel: 1 });
  // tail chain nodes: chunky rounded segments so the 5-node chain reads as a fluffy ringed
  // tail (overlapping outlines become the tabby rings), not a thin stick; pale tip pops on dark floors
  def('moru_tail', 4, 4, cv => cv.map(['.kk.', 'kcck', 'kcbk', '.kk.'], 0, 0), { ox: 1, oy: 1, bevel: 1 });
  def('moru_tailtip', 4, 4, cv => cv.map(['.kk.', 'kedk', 'kddk', '.kk.'], 0, 0), { ox: 1, oy: 1, bevel: 1 });
  // curled roll (dodge): 4 exact 90° rotations
  defRot('moru_roll', 11, 10, cv => cv.map([
    '..kk.k....',
    '.kpkkpk...',
    'kcccacckk.',
    'kcGkGcacck',
    'kddpdcccak',
    'kcdddccack',
    '.kccccaakk',
    '.kaacccck.',
    '..kkkkkk..',
    '..........'], 0, 0), 4, { bevel: 4 });
  def('moru_down', 18, 9, cv => cv.map([
    '...........k.k....',
    '....kkkkkkkpkak...',
    '..kyyccacacccckk..',
    '.kYycccaccacGk.k..',
    'kkccccdddccccddpk.',
    'k.kkkdkkkdkcdddk..',
    'kk...k...k.kkkk...',
    '..................',
    '..................'], 0, 0), { ox: 9, oy: 7, bevel: 2 });

  // ---------------------------------------------------------------- enemies
  // Bilge rat (side view, faces right): low hunched wedge, dark back stripe, pale belly,
  // big round ear, red eye, buck tooth. Silhouette = long + low (Moru is tall + narrow).
  def('rat_body', 11, 7, cv => cv.map([
    '...kkkkk...',
    '.kkrrrrrkk.',
    'krrsrsrsssk',
    'kssssssssk.',
    'ksssssttttk',
    '.kttttttttk',
    '..kkkkkkkk.'], 0, 0), { ox: 6, oy: 7, bevel: 3 });
  def('rat_head', 7, 6, cv => cv.map([
    'kk.....',
    'kpkkk..',
    'kssssk.',
    'ksRsssk',
    'kttsssp',
    '.kkkWk.'], 0, 0), { ox: 2, oy: 5, bevel: 2 });
  def('rat_leg', 2, 3, cv => { cv.rect(0, 0, 2, 2, 'r'); cv.px(0, 2, 'p'); cv.px(1, 2, 'p'); }, { ox: 1, oy: 2, bevel: 1 });
  def('rat_tail', 2, 2, cv => cv.map(['pp', 'kp'], 0, 0), { ox: 1, oy: 1, bevel: 1 });
  // Brute (elite rat): hulking, iron spike ridge along the back, collar, scarred jaw with tusks
  def('brute_body', 20, 14, cv => {
    cv.ell(10, 8, 9.5, 6, 's'); cv.ell(9, 6, 7, 2.5, 'r');
    cv.recolor((x, y) => y > 10, 't');
    // fur tufts on the belly edge
    for (let x = 4; x < 17; x += 3) cv.px(x, 13, 't');
    // iron spike ridge breaks the silhouette (threat read at 1x)
    [[4, 2], [7, 1], [10, 0], [13, 1]].forEach(([x, h]) => { cv.rect(x, 1 + h, 2, 2, '7'); cv.px(x, h, '8'); });
    cv.rect(15, 3, 2, 9, '6'); for (let y = 4; y < 11; y += 3) cv.px(15, y, '9'); // collar
    cv.outline('k');
  }, { ox: 10, oy: 14, bevel: 4 });
  def('brute_head', 11, 9, cv => cv.map([
    'kk.........',
    'kpkkkkk....',
    'kssssssk...',
    'krRRssssk..',
    'kkssssssskk',
    'ksssssttttp',
    'kssstttkkkk',
    '.kkttWkWk..',
    '...kkkkk...'], 0, 0), { ox: 3, oy: 8, bevel: 3 });
  // Drip slime: 3 squash frames; translucent rim, glowing nucleus, angry slit eyes, drips
  ['slime_0', 'slime_1', 'slime_2'].forEach((n, f) => {
    const rx = [6, 7, 5][f], ry = [5, 4, 6][f];
    def(n, 16, 14, cv => {
      const cy = 13 - ry;
      cv.ell(8, cy, rx, ry, 'n'); cv.recolor((x, y) => y > cy + ry * 0.35, 'm');
      // drips hanging off the lower edge
      [[8 - rx + 1, 1], [8 + rx - 2, 2]].forEach(([x, l]) => cv.rect(x, Math.min(12, Math.round(cy + ry * 0.8)), 1, l, 'm'));
      cv.ell(8.5, cy + ry * 0.35, 1.6, 1.3, 'O'); // nucleus (emissive)
      const ey = Math.round(cy - ry * 0.35);
      cv.px(6, ey, 'o'); cv.px(5, ey - 1, 'k'); cv.px(6, ey - 1, 'k'); cv.px(10, ey, 'o'); cv.px(10, ey - 1, 'k'); cv.px(11, ey - 1, 'k');
      cv.px(7, ey + 2, 'k'); cv.px(8, ey + 2, 'k'); cv.px(9, ey + 2, 'k');
      cv.outline('k');
    }, { ox: 8, oy: 13, bevel: 4, normal: 'dome' });
  });
  // Ember moth: feathered antennae, glowing eyes, striped abdomen; wings = fore+hind lobes with eyespots
  def('moth_body', 5, 9, cv => cv.map([
    'k...k',
    '.k.k.',
    '.khk.',
    'kIhIk',
    '.khk.',
    '.kik.',
    '.khk.',
    '.kik.',
    '..k..'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moth_wing0', 8, 9, cv => cv.map([ // pointed forewing + rounded hindwing, ember eyespot
    'kk......',
    'kikkk...',
    'kiiiikkk',
    'kihFfhik',
    'kihhhiik',
    'kkiiikk.',
    '.kihhk..',
    '.kiik...',
    '..kk....'], 0, 0), { ox: 0, oy: 5, bevel: 2 });
  def('moth_wing1', 5, 9, cv => cv.map([ // upstroke (foreshortened)
    'kk...',
    'kikk.',
    'kiiik',
    'kifik',
    'kihik',
    'kkiik',
    '.kik.',
    '.kik.',
    '..k..'], 0, 0), { ox: 0, oy: 5, bevel: 2 });
  // Wax golem: slumped melting candle-body, drips run down, sockets with ember eyes
  def('golem_body', 16, 15, cv => {
    cv.ell(8, 8.5, 7.5, 6.5, 'w'); cv.recolor((x, y) => y > 11, 'x');
    cv.rect(5, 1, 6, 3, 'w');
    // drips from the shoulders: pale wax running over the darker base
    [[2, 9, 4], [5, 7, 7], [9, 8, 6], [12, 9, 5], [14, 10, 3]].forEach(([x, y, l]) => { cv.rect(x, y, 1, l, 'W'); cv.px(x, y + l, 'W'); });
    cv.rect(6, 5, 4, 1, 'x'); cv.px(7, 6, 'x'); // chest crack
    cv.outline('k');
  }, { ox: 8, oy: 15, bevel: 5 });
  def('golem_head', 10, 9, cv => {
    cv.ell(5, 5, 4.5, 4, 'W'); cv.rect(1, 1, 8, 2, 'W'); cv.px(1, 1, 'w'); cv.px(8, 1, 'w');
    cv.rect(2, 4, 2, 2, 'k'); cv.rect(6, 4, 2, 2, 'k'); cv.px(3, 5, 'F'); cv.px(6, 5, 'F'); // ember eyes
    cv.rect(3, 7, 4, 1, 'x'); cv.px(4, 8, 'W'); cv.px(8, 5, 'W'); cv.px(8, 6, 'W');
    cv.rect(5, 0, 1, 2, '6'); cv.outline('k');
  }, { ox: 5, oy: 8, bevel: 3 });
  def('golem_flame0', 5, 7, cv => { cv.ell(2.5, 4, 2, 3, 'f', 1); cv.ell(2.5, 4.5, 1, 2, 'F', 1); }, { ox: 2, oy: 6, normal: 'flat' });
  def('golem_flame1', 5, 7, cv => { cv.ell(2.5, 3.5, 1.8, 3.4, 'f', 1); cv.ell(2.5, 4, 1, 2.2, 'F', 1); }, { ox: 2, oy: 6, normal: 'flat' });
  def('golem_arm', 5, 8, cv => cv.map([
    '.kkk.',
    'kwwwk',
    'kwWwk',
    'kwWwk',
    'kxWxk',
    'kxxxk',
    'kWkWk',
    '.k.k.'], 0, 0), { ox: 2, oy: 1, bevel: 2 });
  // Ink shade: hooded wraith with a bent hood tip, slanted glowing eyes, grin, dripping tendrils
  ['shade_0', 'shade_1'].forEach((n, f) => def(n, 13, 17, cv => {
    cv.ell(6.5, 7, 5.5, 5.5, 'l'); cv.rect(1, 7, 11, 6, 'l');
    cv.rect(6, 1, 2, 2, 'l'); cv.px(8 + f, 0, 'l'); cv.px(8, 1, 'l'); // hood tip bends, sways
    cv.ell(6.5, 7.5, 3.5, 3, 'j'); // hood opening
    for (let x = 1; x < 12; x++) { const L = 13 + ((x * 2 + f) % 3) - (x % 4 === 0 ? 1 : 0); cv.rect(x, 12, 1, L - 12, (x + f) % 2 ? 'j' : 'l'); }
    cv.recolor((x, y) => y > 12 && (x + f) % 3 === 0, 'j');
    cv.px(4, 6, 'L'); cv.px(5, 7, 'L'); cv.px(9, 6, 'L'); cv.px(8, 7, 'L'); // slanted eyes
    cv.px(5, 9, 'L'); cv.px(6, 10, 'L'); cv.px(7, 10, 'L'); cv.px(8, 9, 'L'); // grin
    cv.outline('k');
  }, { ox: 6, oy: 16, bevel: 4 }));
  // Book sentinel: clasped tome with page block, brass corners and a single watching eye;
  // opens into a page "maw" with glowing rune lines
  def('book_0', 14, 12, cv => {
    cv.rect(1, 1, 12, 10, 'u'); cv.rect(1, 1, 2, 10, 'k'); cv.rect(2, 1, 1, 10, 'v'); // spine
    cv.rect(12, 2, 1, 8, 'q'); cv.rect(4, 10, 8, 1, 'q'); // page edges
    [[3, 1], [11, 1], [3, 9], [11, 9]].forEach(([x, y]) => cv.px(x, y, 'Y'));
    cv.rect(12, 4, 1, 3, 'y'); // clasp
    cv.ell(7.5, 6, 3.5, 2.5, 'q'); cv.rect(6, 5, 3, 3, 'U'); cv.rect(7, 5, 1, 3, 'k'); // slit-pupil eye
    cv.rect(4, 4, 7, 1, 'k'); cv.px(4, 5, 'k'); cv.px(10, 5, 'k'); // heavy lid = glare
    cv.outline('k');
  }, { ox: 7, oy: 11, bevel: 2 });
  def('book_1', 20, 12, cv => {
    cv.rect(1, 2, 18, 9, 'u'); cv.rect(2, 1, 7, 9, 'q'); cv.rect(11, 1, 7, 9, 'q'); cv.rect(9, 1, 2, 10, 'v');
    for (let y = 3; y < 9; y += 2) { cv.rect(3, y, 5, 1, y === 5 ? 'U' : '8'); cv.rect(12, y, 5, 1, y === 5 ? 'U' : '8'); }
    for (let x = 2; x < 18; x += 2) if (x !== 10 && x !== 8) cv.px(x, 1, 'k'); // ragged page teeth
    cv.px(10, 5, 'U'); cv.px(9, 5, 'U'); cv.outline('k');
  }, { ox: 10, oy: 11, bevel: 2 });
  // Owl boss "Nocturn": horned ear tufts, scowling brows over huge moon eyes, scalloped chest
  // feathers, talons; moonbell glow in the gullet
  def('owl_body', 30, 26, cv => {
    cv.ell(15, 14, 13, 12, 'Z'); cv.ell(15, 16, 9, 9, '2');
    for (let y = 9; y < 25; y += 3) for (let x = 7 + (y % 2) * 2; x < 24; x += 4) if (cv.isCol(x, y, '2')) { cv.px(x, y, '1'); cv.px(x + 1, y + 1, '1'); cv.px(x - 1, y + 1, '1'); }
    cv.ell(15, 17, 3, 3, '5'); cv.px(15, 17, 'S');
    cv.recolor((x, y) => y > 22 && cv.isCol(x, y, 'Z'), 'z');
    [9, 12, 18, 21].forEach(x => { cv.rect(x, 24, 1, 2, '4'); }); // talons
    cv.outline('k');
  }, { ox: 15, oy: 26, bevel: 6 });
  const owlHead = (open) => cv => {
    cv.ell(12, 9.5, 11, 7.5, 'Z');
    // horned tufts (triangles, outward-pointing)
    for (let i = 0; i < 5; i++) { const w = 1 + (i >> 1); cv.rect(1, i, w, 1, 'z'); cv.rect(23 - w, i, w, 1, 'z'); }
    cv.ell(7, 9, 4, 4, '2'); cv.ell(17, 9, 4, 4, '2');
    if (open) {
      cv.ell(7, 9, 2.4, 2.4, '3'); cv.ell(17, 9, 2.4, 2.4, '3'); cv.rect(7, 8, 1, 3, 'k'); cv.rect(16, 8, 1, 3, 'k');
      // scowl: brows slant down toward the beak
      for (let i = 0; i < 7; i++) { const y = 5 + (i >> 1); cv.rect(3 + i, y - 1, 1, 2, 'k'); cv.rect(20 - i, y - 1, 1, 2, 'k'); }
    } else { cv.rect(4, 9, 7, 1, 'k'); cv.rect(14, 9, 7, 1, 'k'); }
    cv.rect(11, 10, 2, 3, '4'); cv.px(11, 13, '4'); cv.px(12, 13, 'k');
    cv.outline('k');
  };
  def('owl_head', 24, 17, owlHead(true), { ox: 12, oy: 16, bevel: 4 });
  def('owl_head_shut', 24, 17, owlHead(false), { ox: 12, oy: 16, bevel: 4 });
  def('owl_wing0', 12, 22, cv => {
    cv.ell(6, 10, 5.5, 9.5, 'z'); for (let y = 4; y < 18; y += 3) cv.rect(2, y, 8, 1, 'Z');
    for (let x = 2; x < 11; x += 3) cv.rect(x, 18, 2, 3 + (x % 2), 'z'); // feather tips
    cv.outline('k');
  }, { ox: 6, oy: 3, bevel: 3 });
  def('owl_wing1', 22, 16, cv => {
    cv.ell(11, 6.5, 10.5, 6, 'z'); for (let x = 3; x < 20; x += 3) cv.rect(x, 3, 1, 9, 'Z');
    for (let x = 1; x < 21; x += 3) cv.rect(x, 11, 2, 4 - (x % 2), 'z'); // primaries
    cv.ell(11, 5, 4, 2.5, '1'); cv.outline('k');
  }, { ox: 2, oy: 4, bevel: 3 });
  def('owl_small', 12, 12, cv => { cv.ell(6, 7, 5, 4.5, 'Z'); cv.ell(6, 8, 3, 3, '2'); cv.rect(3, 5, 2, 1, 'k'); cv.rect(7, 5, 2, 1, 'k'); cv.px(6, 7, '4'); cv.rect(1, 2, 2, 2, 'z'); cv.rect(9, 2, 2, 2, 'z'); cv.outline('k'); }, { ox: 6, oy: 11, bevel: 3 });
  def('moonbell', 12, 13, cv => { cv.ell(6, 7, 5, 5, '5'); cv.rect(1, 9, 10, 2, '5'); cv.rect(5, 0, 2, 3, '4'); cv.px(6, 11, '4'); cv.recolor((x, y) => x < 4 && y > 5 && y < 9, 'y'); cv.outline('k'); }, { ox: 6, oy: 12, bevel: 3 });

  // Mushroom folk (greenhouse): stubby body under a wide cap; cap squashes on wind-up
  ['shroom_0', 'shroom_1'].forEach((n, f) => def(n, 17, 17, cv => {
    cv.ell(8.5, 12.5, 3.8, 3.8, 'W'); cv.rect(5, 15, 2, 1, 'x'); cv.rect(10, 15, 2, 1, 'x');
    const cy = f ? 8 : 6.5, ry = f ? 3.6 : 5; cv.ell(8.5, cy, 7.4, ry, 'N'); cv.recolor((x, y, c) => y > cy + 1.5 && c.isCol(x, y, 'N'), '#7a2a54');
    [[5, 5], [9, 3], [12, 6], [8, 7]].forEach(([x, y]) => { cv.px(x, y + (f ? 2 : 0), 'n2'); cv.px(x + 1, y + (f ? 2 : 0), 'n2'); });
    cv.px(7, 12, 'k'); cv.px(10, 12, 'k'); cv.px(8, 14, 'k'); cv.px(9, 14, 'k'); cv.outline('k');
  }, { ox: 8, oy: 16, bevel: 4 }));
  // Clockwork mouse (clocktower): brass wedge with a turning key
  def('tick_body', 13, 9, cv => { cv.ell(6.5, 5, 5.8, 3.4, 'T'); cv.ell(5.5, 4, 3.4, 1.6, 'J'); cv.recolor((x, y) => y > 6, 'X'); cv.px(4, 5, 'k'); cv.px(8, 5, 'k'); cv.outline('k'); }, { ox: 6, oy: 8, bevel: 3 });
  def('tick_head', 8, 7, cv => { cv.ell(3.5, 3.5, 3, 2.6, 'J'); cv.ell(2, 1.5, 1.4, 1.4, 'T'); cv.px(4, 3, 'c2'); cv.px(5, 3, 'c2'); cv.px(6, 4, 'X'); cv.outline('k'); }, { ox: 2, oy: 6, bevel: 2 });
  def('tick_key0', 7, 7, cv => { cv.rect(3, 3, 1, 4, 'X'); cv.ell(2, 2, 1.6, 1.6, 'J'); cv.ell(5.2, 2, 1.6, 1.6, 'J'); cv.outline('k'); }, { ox: 3, oy: 6, bevel: 1 });
  def('tick_key1', 7, 7, cv => { cv.rect(3, 1, 1, 6, 'J'); cv.outline('k'); }, { ox: 3, oy: 6, bevel: 1 });
  // --- minibosses
  // Rat King: the brute's bulk under a moth-eaten red cape, crooked crown of cutlery
  def('king_body', 28, 20, cv => { cv.ell(14, 11, 13, 8.5, 's'); cv.ell(10, 8, 9, 5.5, '#8a2f3a'); cv.recolor((x, y, c) => y > 15 && c.isCol(x, y, 's'), 'r'); for (let x = 2; x < 19; x += 2) cv.px(x, 13 + (x % 4 ? 0 : 1), '#8a2f3a'); for (let x = 5; x < 17; x += 4) cv.px(x, 7, 'e'); cv.ell(20, 13, 4, 4, 't'); cv.outline('k'); }, { ox: 14, oy: 20, bevel: 5 });
  def('king_head', 18, 17, cv => {
    cv.ell(7.5, 11, 7, 5.2, 's'); cv.rect(12, 10, 5, 4, 't'); cv.px(17, 12, 'p'); cv.ell(3, 6.5, 2.4, 2.4, 'p'); cv.px(9, 9, 'R'); cv.px(10, 9, 'R'); cv.px(8, 8, 'k'); cv.px(9, 8, 'k'); cv.px(10, 8, 'k'); cv.rect(13, 14, 1, 2, 'W'); cv.rect(15, 14, 1, 2, 'W');
    cv.rect(4, 4, 8, 2, 'y'); [4, 7, 11].forEach((x, i) => cv.rect(x, 1 + (i === 1 ? 0 : 1), 1, 3, 'y')); cv.px(7, 0, 'H'); cv.outline('k');
  }, { ox: 5, oy: 15, bevel: 4 });
  // Mole King: velvet barrel body, huge pink digging claws, star nose, miner's crown with a lamp
  def('mole_body', 30, 24, cv => { cv.ell(15, 13, 13.5, 10.5, 'E'); cv.ell(15, 17, 8.5, 6.5, 'V'); cv.recolor((x, y, c) => y > 20 && c.isCol(x, y, 'E'), 'D'); for (let i = 0; i < 9; i++) cv.px(4 + ((i * 7) % 22), 6 + ((i * 5) % 9), 'D'); cv.rect(5, 13, 20, 2, '#6a2c3a'); cv.rect(13, 12, 4, 4, 'y'); cv.outline('k'); }, { ox: 15, oy: 23, bevel: 6 });
  def('mole_head', 24, 20, cv => {
    cv.ell(12, 12, 9.5, 7, 'E'); cv.ell(12, 14.5, 5.5, 4, 'V'); [[12, 12], [10, 13], [14, 13], [9, 15], [15, 15], [11, 16], [13, 16]].forEach(([x, y]) => cv.px(x, y, 'p')); cv.rect(11, 13, 3, 3, '#ff8fa8');
    cv.rect(5, 10, 3, 1, 'k'); cv.rect(16, 10, 3, 1, 'k'); cv.rect(11, 17, 1, 2, 'W'); cv.rect(13, 17, 1, 2, 'W');
    cv.rect(5, 4, 14, 3, 'y'); [5, 9, 14, 18].forEach(x => cv.rect(x, 1, 1, 3, 'y')); cv.ell(12, 4, 2.4, 2.4, 'F', 1); cv.outline('k');
  }, { ox: 12, oy: 18, bevel: 4 });
  def('mole_claw', 12, 13, cv => { cv.ell(6, 5, 4.6, 4.4, 'p'); for (let i = 0; i < 4; i++) { cv.rect(2 + i * 2, 8, 1, 4 - (i === 0 || i === 3 ? 1 : 0), 'W'); } cv.recolor((x, y, c) => y < 3 && c.isCol(x, y, 'p'), 'E'); cv.outline('k'); }, { ox: 6, oy: 2, bevel: 3 });
  def('molehill', 26, 12, cv => { cv.ell(13, 8, 12, 4.2, 'D'); cv.ell(13, 6.5, 8.5, 4, 'E'); [[6, 4], [18, 3], [12, 2], [3, 8], [22, 7]].forEach(([x, y]) => cv.rect(x, y, 2, 2, 'V')); cv.outline('k'); }, { ox: 13, oy: 9, bevel: 4 });
  // Candelabra giant: iron stem, three branches, melted-wax face
  def('candel_body', 26, 32, cv => { cv.rect(11, 8, 5, 17, '7'); cv.rect(12, 8, 1, 17, '8'); cv.ell(13, 27, 9.5, 4.5, '7'); cv.ell(13, 25.5, 6, 2.4, '8'); cv.ell(13, 13, 6.5, 6.5, 'W'); cv.recolor((x, y, c) => y > 16 && c.isCol(x, y, 'W'), 'w'); [8, 11, 15, 18].forEach((x, i) => cv.rect(x, 17, 1, 3 + (i % 2) * 2, 'W')); cv.rect(9, 11, 3, 2, 'k'); cv.rect(15, 11, 3, 2, 'k'); cv.px(10, 12, 'f'); cv.px(16, 12, 'f'); cv.rect(11, 16, 5, 1, 'k'); cv.outline('k'); }, { ox: 13, oy: 31, bevel: 4 });
  def('candel_arm', 14, 17, cv => { cv.rect(0, 12, 9, 3, '7'); cv.rect(8, 9, 3, 6, '7'); cv.rect(6, 8, 7, 2, '8'); cv.rect(8, 1, 3, 7, 'W'); cv.rect(8, 6, 1, 3, 'w'); cv.outline('k'); }, { ox: 0, oy: 13, bevel: 2 });
  // Clockwork cuckoo: a flying clock house with a glowing dial and brass wings
  def('cuckoo_body', 30, 30, cv => {
    cv.rect(5, 11, 20, 16, 'B'); for (let y = 0; y < 11; y++) cv.rect(15 - y - 3, y + 1, y * 2 + 6, 1, y % 3 ? '#40566c' : '#5a748c'); cv.rect(5, 25, 20, 2, 'T'); cv.rect(5, 11, 2, 16, 'A'); cv.rect(23, 11, 2, 16, 'A');
    cv.ell(15, 18, 7, 7, 'T'); cv.ell(15, 18, 5.6, 5.6, 'c2', 1); [[15, 13], [15, 22], [10, 18], [19, 18]].forEach(([x, y]) => cv.px(x, y, 'k')); cv.rect(15, 15, 1, 4, 'k'); cv.rect(15, 18, 3, 1, 'k'); cv.outline('k');
  }, { ox: 15, oy: 29, bevel: 4 });
  def('cuckoo_head', 13, 11, cv => { cv.ell(6, 5.5, 5, 4.4, 'J'); cv.rect(5, 0, 2, 2, 'T'); cv.px(4, 4, 'k'); cv.px(8, 4, 'k'); cv.rect(5, 6, 3, 3, '4'); cv.outline('k'); }, { ox: 6, oy: 10, bevel: 3 });
  def('cuckoo_wing', 18, 13, cv => { cv.ell(8, 5, 8, 4.6, 'T'); for (let i = 0; i < 5; i++) { cv.rect(2 + i * 3, 5, 2, 7 - (i % 2), 'J'); cv.px(2 + i * 3, 4, 'X'); } cv.outline('k'); }, { ox: 1, oy: 4, bevel: 2 });

  // ---------------------------------------------------------------- projectiles & fx
  def('proj_spore', 6, 6, cv => { cv.ell(3, 3, 2.5, 2.5, 'Q', 1); cv.px(2, 2, 'S'); cv.outline('N'); }, { ox: 3, oy: 3, normal: 'flat' });
  def('proj_dirt', 7, 7, cv => { cv.ell(3.5, 3.5, 3, 3, 'V'); cv.px(2, 2, 't'); cv.px(4, 4, 'E'); cv.px(3, 5, 'E'); cv.outline('k'); }, { ox: 3, oy: 3, bevel: 2 });
  def('proj_drop', 6, 6, cv => { cv.ell(3, 3, 2.5, 2.5, 'o', 1); cv.px(2, 2, 'O'); cv.outline('m'); }, { ox: 3, oy: 3, normal: 'flat' });
  def('proj_ember', 6, 6, cv => { cv.ell(3, 3, 2.5, 2.5, 'f', 1); cv.ell(3, 3, 1.2, 1.2, 'F', 1); }, { ox: 3, oy: 3, normal: 'flat' });
  def('proj_feather', 9, 5, cv => { cv.rect(0, 2, 9, 1, '1', 1); cv.rect(2, 1, 6, 3, '2', 1); cv.px(8, 2, '3'); }, { ox: 4, oy: 2, normal: 'flat' });
  def('proj_ink', 6, 6, cv => { cv.ell(3, 3, 2.5, 2.5, 'L', 1); cv.ell(3, 3, 1, 1, 'S', 1); }, { ox: 3, oy: 3, normal: 'flat' });
  def('proj_yarn', 7, 7, cv => { cv.ell(3.5, 3.5, 3, 3, 'H', 1); cv.rect(1, 3, 5, 1, 'S', 1); cv.rect(3, 1, 1, 5, 'S', 1); }, { ox: 3, oy: 3, normal: 'flat' });
  // slash arcs: crescent pixel arcs 3 frames, facing right
  for (let f = 0; f < 3; f++) def('slash' + f, 26, 26, cv => {
    const r0 = 8 + f, r1 = 12 + f;
    for (let y = 0; y < 26; y++) for (let x = 0; x < 26; x++) {
      const dx = x + 0.5 - 13, dy = y + 0.5 - 13, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      const span = 1.25 - f * 0.25;
      if (d >= r0 && d <= r1 && Math.abs(a) < span) cv.px(x, y, d > r1 - 1.5 ? 'S' : 'M', 1);
    }
  }, { ox: 13, oy: 13, normal: 'flat' });
  def('spark0', 7, 7, cv => { cv.rect(3, 0, 1, 7, 'S', 1); cv.rect(0, 3, 7, 1, 'S', 1); }, { ox: 3, oy: 3, normal: 'flat' });
  def('spark1', 7, 7, cv => { cv.px(1, 1, 'S', 1); cv.px(5, 5, 'S', 1); cv.px(1, 5, 'S', 1); cv.px(5, 1, 'S', 1); cv.px(3, 3, 'S', 1); }, { ox: 3, oy: 3, normal: 'flat' });

  // ---------------------------------------------------------------- environment per zone
  const T = 16;
  WD.ZONES.forEach((Z, order) => {
    const zi = { cistern: 0, foundry: 1, archive: 2, greenhouse: 3, clocktower: 4 }[Z.id]; // which material recipe
    const F = Z.floor, Wc = Z.wall;
    // Floors are deliberately darker and calmer than actors: 3 tones of the zone ramp, seams carry
    // the material read, no painted edge highlights (the height-normal derives form from value).
    // Every variant shares the same seam lattice so random variants tile seamlessly.
    const mix = (a, b, t) => { const A = rgbOf(a), B = rgbOf(b); return [0, 1, 2].map(i => Math.round(A[i] + (B[i] - A[i]) * t)); };
    for (let v = 0; v < 4; v++) {
      def(`floor${order}_${v}`, T, T, cv => {
        if (zi === 0) {
          // WET STONE: 16x8 flagstones in running bond, per-slab tone, damp dark blotches, moss in seams
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
            const slab = y < 8 ? 0 : 1, tone = hash2(slab, v, 77) * 0.35;
            const damp = hash2(x >> 2, y >> 2, v + 11) < 0.18;
            const n = hash2(x, y, v * 7 + 1);
            cv.px(x, y, damp ? mix(F[0], F[1], 0.45) : n < 0.06 ? mix(F[0], F[1], 0.5) : mix(F[1], F[2], tone));
          }
          for (let i = 0; i < T; i++) { cv.px(i, 7, F[0]); cv.px(i, 15, F[0]); }
          for (let y = 0; y < 7; y++) cv.px(0, y, F[0]);
          for (let y = 8; y < 15; y++) cv.px(8, y, F[0]);
          if (v === 1) [[1, 7], [2, 7], [3, 6], [9, 15], [10, 15], [10, 14], [9, 8]].forEach(([x, y]) => cv.px(x, y, mix(Z.moss, F[1], 0.25)));
          if (v === 2) { for (let i = 0; i < 6; i++) cv.px(4 + i, 2 + (i >> 1), F[0]); cv.px(10, 5, F[0]); } // crack
          if (v === 3) { cv.ell(11, 4, 3.5, 2, mix(F[0], '#163238', 0.5)); cv.px(1, 6, mix(Z.moss, F[1], 0.25)); cv.px(0, 7, mix(Z.moss, F[1], 0.25)); } // standing water film
        } else if (zi === 1) {
          // SOOT BRICK: 8x4 running bond, per-brick tone, soot smudges, cooled wax spatter
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
            const row = y >> 2, bx = (x + (row % 2 ? 4 : 0)) >> 3, tone = hash2(bx + v * 3, row, 5) * 0.4;
            cv.px(x, y, hash2(x, y, v + 21) < 0.05 ? mix(F[0], F[1], 0.4) : mix(F[1], F[2], tone));
          }
          for (let y = 0; y < T; y += 4) { for (let x = 0; x < T; x++) cv.px(x, y + 3, F[0]); const o = (y >> 2) % 2 ? 4 : 0; for (let yy = 0; yy < 3; yy++) { cv.px(o, y + yy, F[0]); cv.px(o + 8, y + yy, F[0]); } }
          if (v === 1) { const wax = mix('x', F[1], 0.55); cv.ell(10.5, 9.5, 1.6, 1.1, wax); cv.px(8, 10, wax); } // wax spatter
          if (v === 2) { const soot = mix(F[0], '#000000', 0.25); for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) if (Math.hypot(x - 6, y - 7) < 4.5 + hash2(x, y, 3) * 1.5) cv.px(x, y, mix(cv.isCol(x, y, F[0]) ? soot : F[0], F[1], 0.25)); }
          if (v === 3) { cv.px(10, 5, F[0]); cv.px(11, 6, F[0]); cv.px(11, 7, F[0]); }
        } else if (zi === 3) {
          // DAMP SOIL: clumped earth, stepping planks between beds, mycelium threads
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
            const clump = hash2(x >> 1, y >> 1, v * 5 + 31), n = hash2(x, y, v + 61);
            cv.px(x, y, clump < 0.2 ? mix(F[0], F[1], 0.4) : n < 0.05 ? mix(F[2], F[3], 0.3) : mix(F[1], F[2], clump * 0.45));
          }
          if (v === 1) [[2, 4], [3, 5], [4, 5], [5, 6], [6, 6], [7, 7], [8, 7], [5, 4], [9, 6]].forEach(([x, y]) => cv.px(x, y, mix('Q', F[1], 0.72))); // mycelium
          if (v === 2) { for (let y = 5; y < 11; y++) for (let x = 0; x < T; x++) cv.px(x, y, mix('A', F[1], y === 5 || y === 10 ? 0.75 : 0.45 + hash2(x >> 2, y, 7) * 0.15)); cv.px(3, 7, F[0]); cv.px(12, 8, F[0]); } // plank
          if (v === 3) { [[4, 10], [10, 4], [12, 11]].forEach(([x, y]) => { cv.px(x, y, mix(Z.moss, F[1], 0.25)); cv.px(x + 1, y, mix(Z.moss, F[1], 0.4)); cv.px(x, y - 1, mix(Z.moss, F[1], 0.4)); }); }
        } else if (zi === 4) {
          // FROSTED SLATE: 16px plates with brass seams rivets and frost creeping from the joints
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
            const edge = Math.min(x, y, T - 1 - x, T - 1 - y), fr = edge < 3 && hash2(x, y, v + 71) < 0.28 - edge * 0.08;
            cv.px(x, y, fr ? mix(Z.moss, F[2], 0.72) : hash2(x, y, v + 5) < 0.05 ? mix(F[0], F[1], 0.5) : mix(F[1], F[2], hash2(x >> 3, y >> 3, v) * 0.35));
          }
          for (let i = 0; i < T; i++) { cv.px(i, 15, F[0]); cv.px(15, i, F[0]); }
          cv.px(1, 1, mix(Z.accent, F[1], 0.5)); cv.px(13, 13, mix(Z.accent, F[1], 0.5));
          if (v === 2) for (let i = 0; i < 7; i++) cv.px(3 + i, 4 + ((i * 3) >> 2), F[0]);
          if (v === 3) for (let a = 0; a < 40; a++) { const an = a / 40 * Math.PI * 2; cv.px(7.5 + Math.cos(an) * 4.5, 7.5 + Math.sin(an) * 4.5, mix(Z.accent, F[1], 0.62)); } // inlaid cog ring
        } else {
          // PARQUET: 8x8 basket weave of 4px planks, alternate cell grain direction, star inlay
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
            const horiz = ((x >> 3) + (y >> 3)) % 2 === 0;
            const plank = horiz ? (y >> 2) * 4 + (x >> 3) : (x >> 2) * 4 + (y >> 3);
            const tone = hash2(plank, v, 13) * 0.4 + (horiz ? 0 : 0.12);
            const grain = hash2(horiz ? x >> 1 : x, horiz ? y : y >> 1, v + 3) < 0.07;
            cv.px(x, y, grain ? mix(F[0], F[1], 0.5) : mix(F[1], F[2], tone));
            const lx = x & 7, ly = y & 7;
            if (lx === 7 || ly === 7) cv.px(x, y, F[0]); else if (horiz ? ly === 3 : lx === 3) cv.px(x, y, mix(F[0], F[1], 0.45));
          }
          if (v === 3) { // 4-point brass/moon star inlay
            const st = mix(Z.accent, F[1], 0.55), core = mix(Z.accent, F[2], 0.2);
            for (let i = -2; i <= 2; i++) { cv.px(8 + i, 8, st); cv.px(8, 8 + i, st); }
            cv.px(7, 7, st); cv.px(9, 7, st); cv.px(7, 9, st); cv.px(9, 9, st); cv.px(8, 8, core);
          }
          if (v === 2) for (let x = 1; x < 7; x++) cv.px(x, 1 + (x % 2), mix(F[0], F[1], 0.4)); // scuff
        }
      }, { normal: 'height', strength: 1.2, ox: 0, oy: 0 });
    }
    // corridor floor: darker, worn, still zone material (gravel / ash / runner rug)
    def(`corr${order}`, T, T, cv => {
      for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
        const n = hash2(x, y, zi * 13 + 99);
        cv.px(x, y, n < 0.22 ? F[0] : mix(F[0], F[1], 0.55 + hash2(x >> 1, y >> 1, zi) * 0.3));
      }
      if (zi === 2) for (let i = 0; i < T; i++) { cv.px(i, 2, mix(Z.accent, F[0], 0.7)); cv.px(i, 13, mix(Z.accent, F[0], 0.7)); }
    }, { normal: 'height', ox: 0, oy: 0 });
    // wall face (visible vertical side, faces camera); 3 variants (v0 ~60% of faces)
    for (let v = 0; v < 3; v++) def(`wface${order}_${v}`, T, T, cv => {
      if (zi === 0) {
        // WET STONE blocks 8x5, damp streaks running down, moss/drip variants
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
          const row = (y / 5) | 0, bx = (x + (row % 2 ? 4 : 0)) >> 3, tone = hash2(bx + v * 5, row, 41) * 0.35;
          const streak = hash2(x, 0, v + 50) < 0.18 && hash2(x, y >> 2, v) < 0.7;
          cv.px(x, y, streak ? mix(Wc[1], Wc[2], 0.5) : mix(Wc[2], Wc[3], tone));
        }
        for (let r = 0; r < 3; r++) { for (let x = 0; x < T; x++) cv.px(x, r * 5 + 4, Wc[1]); const o = r % 2 ? 4 : 0; for (let yy = 0; yy < 4; yy++) { cv.px(o, r * 5 + yy, Wc[1]); cv.px(o + 8, r * 5 + yy, Wc[1]); } }
        for (let x = 0; x < T; x++) cv.px(x, 15, Wc[0]);
        if (v === 1) for (let x = 0; x < T; x++) { const l = (hash2(x, 3, 9) * 4) | 0; for (let y = 0; y <= l; y++) cv.px(x, y, mix(Z.moss, Wc[2], 0.35 + y * 0.1)); }
        if (v === 2) { for (let y = 2; y < 13; y++) cv.px(11, y, mix(Wc[1], '#163238', 0.4)); cv.px(10, 12, mix(Wc[1], '#163238', 0.4)); cv.px(11, 13, '#3f7c84'); }
      } else if (zi === 1) {
        // SOOT BRICK 6x3, soot darkens toward the top, wax drips run down from the lip
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
          const row = (y / 3) | 0, bx = ((x + (row % 2 ? 3 : 0)) / 6) | 0, tone = hash2(bx + v * 7, row, 17) * 0.45;
          cv.px(x, y, mix(mix(Wc[2], Wc[3], tone), Wc[0], Math.max(0, 0.45 - y * 0.06)));
        }
        for (let r = 0; r < 6; r++) { for (let x = 0; x < T; x++) cv.px(x, r * 3 + 2, Wc[1]); const o = r % 2 ? 3 : 0; for (let yy = 0; yy < 2; yy++) for (let k = o; k < T; k += 6) cv.px(k, r * 3 + yy, Wc[1]); }
        for (let x = 0; x < T; x++) cv.px(x, 15, Wc[0]);
        const wax = mix('w', Wc[2], 0.45), waxD = mix('x', Wc[2], 0.45);
        const drips = v === 0 ? [[5, 3]] : v === 1 ? [[2, 6], [3, 4], [9, 9], [10, 5], [13, 3]] : [[12, 5]];
        drips.forEach(([x, l]) => { for (let y = 0; y < l; y++) cv.px(x, y, wax); cv.px(x, l, waxD); if (l > 4) { cv.px(x + 1, 0, wax); cv.px(x + 1, 1, wax); } });
        if (v === 2) for (let y = 3; y < 12; y++) cv.px(6 + (y % 3 === 0 ? 1 : 0), y, Wc[0]); // crack
      } else if (zi === 3) {
        // GLASSHOUSE: mossy timber frame around dirty panes, vines hang from the lip
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
          const frame = x === 0 || x === 15 || x === 7 || x === 8 || y === 10 || y < 2;
          cv.px(x, y, y > 10 ? mix('A', Wc[1], 0.55 + hash2(x >> 2, y, v) * 0.2) : frame ? mix('B', Wc[1], 0.6) : mix(Wc[3], '#3c6a62', 0.25 + hash2(x + y, v, 8) * 0.25));
        }
        for (let x = 0; x < T; x++) cv.px(x, 15, Wc[0]);
        const vines = v === 0 ? [[3, 4]] : v === 1 ? [[2, 8], [5, 5], [11, 10], [13, 6]] : [[10, 7]];
        vines.forEach(([x, l]) => { for (let y = 0; y < l; y++) { cv.px(x + ((y >> 1) % 2), y, mix(Z.moss, Wc[1], 0.2)); if (y % 3 === 1) cv.px(x + 2, y, mix(Z.moss, Wc[2], 0.1)); } });
        if (v === 2) { cv.rect(3, 8, 3, 1, 'N'); cv.px(4, 7, 'n2'); cv.px(4, 9, 'W'); } // bracket mushroom
      } else if (zi === 4) {
        // CLOCKWORK WALL: slate panels, brass pipe line, frost on the lower edge
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, mix(Wc[2], Wc[3], hash2(x >> 3, y >> 2, v + 4) * 0.4));
        for (let y = 0; y < T; y++) { cv.px(0, y, Wc[1]); cv.px(8, y, Wc[1]); }
        for (let x = 0; x < T; x++) { cv.px(x, 3, mix('T', Wc[2], 0.4)); cv.px(x, 4, mix('X', Wc[2], 0.3)); cv.px(x, 15, Wc[0]); if (hash2(x, v, 19) < 0.6) cv.px(x, 14, mix(Z.moss, Wc[2], 0.5)); }
        if (v === 1) { for (let a = 0; a < 40; a++) { const an = a / 40 * Math.PI * 2, rr = a % 5 < 2 ? 4.6 : 3.6; cv.px(8 + Math.cos(an) * rr, 9.5 + Math.sin(an) * rr, mix('T', Wc[2], 0.2)); } cv.px(8, 9, 'J'); cv.px(8, 8, 'X'); cv.px(9, 9, 'X'); }
        if (v === 2) [[3, 5], [4, 3], [11, 6], [13, 4]].forEach(([x, l]) => { for (let y = 5; y < 5 + l; y++) cv.px(x, y, mix(Z.moss, Wc[2], 0.35)); }); // icicles
      } else {
        if (v === 0) {
          // panelled wainscot under a dim patterned wallpaper band
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, y < 6 ? ((x + y) % 4 === 0 ? mix(Wc[3], Wc[2], 0.4) : Wc[2]) : mix('#2a1d14', Wc[2], 0.35));
          for (let x = 0; x < T; x++) { cv.px(x, 6, '#4a3424'); cv.px(x, 15, Wc[0]); }
          for (let y = 8; y < 14; y++) { cv.px(2, y, '#21170f'); cv.px(13, y, '#21170f'); }
          for (let x = 2; x < 14; x++) { cv.px(x, 8, '#21170f'); cv.px(x, 13, '#21170f'); }
        } else {
          // bookshelf: dark carcass, 3 shelves, muted spines of varied height (never brighter than actors)
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, (x === 0 || x === T - 1) ? '#3a2818' : '#1c130c');
          const spines = ['u', 'v', 'h', '7', 'q', 'B', '#2c5a62'];
          for (let s = 0; s < 3; s++) {
            for (let x = 0; x < T; x++) cv.px(x, 4 + s * 5, '#4a3424');
            let x = 1;
            while (x < T - 1) {
              const k = hash2(x, s, v * 9 + zi), w = k < 0.3 ? 2 : 1, h = 3 - (k > 0.75 ? 1 : 0);
              if (k > 0.9 && x < T - 3) { cv.px(x, 3 + s * 5, mix('u', '#1c130c', 0.4)); cv.px(x + 1, 2 + s * 5, mix('v', '#1c130c', 0.4)); x += 2; continue; } // leaning book
              const col = mix(spines[(hash2(s, x, v) * spines.length) | 0], '#1c130c', 0.4);
              cv.rect(x, 4 + s * 5 - h, Math.min(w, T - 1 - x), h, col);
              if (h === 3 && w === 2) cv.px(x, 2 + s * 5, mix('y', '#1c130c', 0.5)); // gilt band
              x += w;
            }
          }
          for (let x = 0; x < T; x++) cv.px(x, 15, Wc[0]);
        }
      }
    }, { normal: 'face', detail: 0.5, ox: 0, oy: 0 });
    def(`wcap${order}`, T, T, cv => {
      for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, hash2(x, y, zi + 40) < 0.15 ? Wc[0] : Wc[1]);
    }, { normal: 'flat', ox: 0, oy: 0 });
    def(`wlip${order}`, T, 3, cv => { for (let x = 0; x < T; x++) { cv.px(x, 0, Wc[3]); cv.px(x, 1, Wc[2]); cv.px(x, 2, Wc[1]); } }, { normal: 'flat', ox: 0, oy: 0 });
    // pillar: base occupies tile, shaft extends one tile up
    def(`pillar${order}`, 16, 28, cv => {
      const col = zi === 1 ? ['#3b2a22', '#5a4032', '#7a5a46'] : zi === 2 ? ['#2a2650', '#3f3a74', '#5a54a0'] : zi === 3 ? ['#3c2c1c', '#5a4430', '#7a6044'] : zi === 4 ? ['#2a3a4c', '#40566c', '#b88c3a'] : ['#24323a', '#36505a', '#4f6e78'];
      cv.rect(2, 2, 12, 24, col[1]); cv.rect(1, 0, 14, 4, col[2]); cv.rect(1, 22, 14, 5, col[2]);
      for (let y = 5; y < 21; y += 3) cv.rect(4, y, 1, 2, col[0]);
      if (zi === 0) for (let y = 14; y < 22; y++) cv.px(3 + (y % 3), y, Z.moss);
      if (zi === 3) for (let y = 4; y < 22; y++) cv.px(4 + ((y >> 1) % 8), y, Z.moss);
      if (zi === 4) { cv.rect(2, 12, 12, 2, 'T'); cv.px(4, 24, Z.moss); cv.px(5, 25, Z.moss); }
      if (zi === 2) { cv.px(8, 10, 'M'); cv.px(8, 11, 'M'); }
      cv.outline('k');
    }, { ox: 8, oy: 27, bevel: 5 });
    def(`water${order}_0`, T, T, cv => { for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, hash2(x, y, 3) < 0.1 ? '#2c5a62' : '#163238'); for (let x = 2; x < 7; x++) cv.px(x, 4, '#3f7c84'); for (let x = 9; x < 13; x++) cv.px(x, 11, '#3f7c84'); }, { normal: 'height', strength: 3, ox: 0, oy: 0 });
    def(`water${order}_1`, T, T, cv => { for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, hash2(x, y, 4) < 0.1 ? '#2c5a62' : '#163238'); for (let x = 4; x < 9; x++) cv.px(x, 6, '#3f7c84'); for (let x = 8; x < 12; x++) cv.px(x, 12, '#3f7c84'); }, { normal: 'height', strength: 3, ox: 0, oy: 0 });
  });

  // props (decor) — all lit, emissive bits light the room via real lights placed by the generator
  def('crystal', 9, 14, cv => { cv.map(['....M....', '...MSM...', '...MMM...', '..MMMM...', '..MMMMM..', '.MMMMMM..', '.MMMMMMM.', '..MMMMM..'], 0, 4); cv.rect(1, 12, 7, 2, '7'); cv.outline('k'); }, { ox: 4, oy: 13, bevel: 2 });
  def('moss', 12, 6, cv => { cv.ell(6, 3, 6, 2.6, '#3e6e4a'); cv.ell(4, 2.5, 3, 1.5, '#5a9a5a'); for (let i = 0; i < 4; i++) cv.px(2 + i * 3, 1, '#9be36b'); }, { ox: 6, oy: 5, normal: 'flat' });
  def('puddle', 14, 7, cv => { cv.ell(7, 3.5, 7, 3.4, '#183a40'); cv.ell(6, 3, 3, 1, '#3f7c84'); }, { ox: 7, oy: 3, normal: 'height', strength: 3 });
  def('pipe', 14, 10, cv => { cv.rect(0, 2, 14, 6, '7'); cv.rect(0, 2, 14, 1, '8'); cv.rect(4, 0, 3, 10, '6'); cv.outline('k'); }, { ox: 7, oy: 9, bevel: 3 });
  def('anvil', 14, 10, cv => { cv.rect(0, 0, 14, 3, '7'); cv.rect(4, 3, 6, 4, '6'); cv.rect(2, 7, 10, 3, '6'); cv.rect(1, 0, 12, 1, '8'); cv.outline('k'); }, { ox: 7, oy: 9, bevel: 2 });
  def('barrel', 11, 13, cv => { cv.ell(5.5, 6.5, 5, 6, 'B'); cv.rect(1, 3, 9, 1, '7'); cv.rect(1, 9, 9, 1, '7'); cv.ell(5.5, 2, 4, 1.5, 'C'); cv.outline('k'); }, { ox: 5, oy: 12, bevel: 4 });
  def('crate', 13, 12, cv => { cv.rect(0, 0, 13, 12, 'B'); cv.rect(0, 0, 13, 2, 'C'); for (let i = 0; i < 11; i++) cv.px(1 + i, 2 + (i * 9 / 11 | 0), 'A'); cv.outline('k'); }, { ox: 6, oy: 11, bevel: 2 });
  def('candlepile', 12, 11, cv => { [[2, 4, 5], [5, 2, 7], [8, 5, 4]].forEach(([x, y, h]) => { cv.rect(x, y + 2, 2, h, 'W'); cv.px(x, y, 'F'); cv.px(x, y + 1, 'f'); }); cv.rect(0, 9, 12, 2, 'x'); }, { ox: 6, oy: 10, bevel: 1 });
  def('bookpile', 12, 9, cv => { cv.rect(0, 6, 12, 3, 'u'); cv.rect(1, 3, 10, 3, '#2c5a62'); cv.rect(2, 0, 8, 3, 'v'); cv.rect(1, 4, 9, 1, 'q'); cv.outline('k'); }, { ox: 6, oy: 8, bevel: 2 });
  def('candle', 5, 11, cv => { cv.rect(1, 3, 3, 8, 'W'); cv.px(2, 0, '#e0c0ff', 1); cv.px(2, 1, 'I'); cv.px(2, 2, 'I'); cv.outline('k'); }, { ox: 2, oy: 10, bevel: 1 });
  def('globe', 11, 15, cv => { cv.ell(5.5, 5.5, 5, 5, '#2c5a62'); cv.rect(2, 3, 3, 3, '#5a9a5a'); cv.rect(6, 6, 3, 2, '#5a9a5a'); cv.rect(5, 11, 1, 2, 'C'); cv.rect(2, 13, 7, 2, 'B'); cv.outline('k'); }, { ox: 5, oy: 14, bevel: 4 });
  def('scroll', 12, 6, cv => { cv.rect(1, 1, 10, 4, 'q'); cv.rect(0, 0, 2, 6, 'C'); cv.rect(10, 0, 2, 6, 'C'); cv.rect(3, 2, 6, 1, '8'); cv.outline('k'); }, { ox: 6, oy: 5, bevel: 1 });
  def('torch', 6, 14, cv => { cv.rect(2, 6, 2, 8, '6'); cv.rect(1, 5, 4, 2, '7'); cv.ell(3, 3, 2.4, 3, 'f', 1); cv.ell(3, 3.5, 1.2, 2, 'F', 1); }, { ox: 3, oy: 13, bevel: 1 });
  def('moonwindow', 14, 15, cv => { cv.rect(0, 0, 14, 15, '6'); cv.ell(7, 6, 6, 6, '#9fb6ff', 1); cv.rect(1, 6, 12, 8, '#9fb6ff', 1); cv.rect(6, 0, 2, 15, '6'); cv.rect(0, 7, 14, 1, '6'); cv.ell(9, 4, 2, 2, '#fff4c8', 1); }, { ox: 7, oy: 14, normal: 'flat' });
  def('lantern_c', 7, 9, cv => { cv.rect(1, 1, 5, 7, '7'); cv.rect(2, 2, 3, 5, 'M'); cv.px(3, 0, '6'); cv.outline('k'); }, { ox: 3, oy: 8, bevel: 1 });

  // greenhouse
  def('mushroom', 11, 12, cv => { cv.rect(4, 6, 3, 6, 'W'); cv.ell(5.5, 4.5, 5, 3.6, 'N'); cv.px(3, 3, 'n2'); cv.px(7, 3, 'n2'); cv.px(5, 5, 'n2'); cv.outline('k'); }, { ox: 5, oy: 11, bevel: 3 });
  def('fern', 13, 10, cv => { for (let i = 0; i < 6; i++) { const x = 1 + i * 2; for (let y = 0; y < 4 + (i % 3) * 2; y++) cv.px(x + (i < 3 ? -(y >> 2) + 1 : y >> 2), 9 - y, y % 2 ? '#4f8a3a' : '#35652a'); } }, { ox: 6, oy: 9, bevel: 1 });
  def('pot', 11, 13, cv => { cv.rect(2, 6, 7, 6, '#9a5a3c'); cv.rect(1, 5, 9, 2, '#b06c48'); cv.ell(5.5, 3, 3.5, 2.6, '#4f8a3a'); cv.px(5, 1, 'n2'); cv.px(7, 3, 'n2'); cv.outline('k'); }, { ox: 5, oy: 12, bevel: 2 });
  def('glowshroom', 11, 13, cv => { cv.rect(2, 8, 2, 4, 'W'); cv.rect(6, 5, 2, 7, 'W'); cv.ell(3, 7, 2.6, 2, '#5fbf4a', 1); cv.ell(7, 4, 3.4, 2.6, '#5fbf4a', 1); cv.px(7, 3, 'Q'); cv.px(8, 4, 'Q'); cv.px(3, 6, 'Q'); cv.outline('k'); }, { ox: 5, oy: 12, bevel: 2 });
  def('pinkshroom', 11, 13, cv => { cv.rect(4, 6, 3, 6, 'W'); cv.ell(5.5, 4.5, 4.4, 3.2, '#c04a90', 1); cv.px(4, 3, 'n2', 1); cv.px(7, 5, 'n2', 1); cv.px(6, 3, 'n2', 1); cv.outline('k'); }, { ox: 5, oy: 12, bevel: 2 });
  // clocktower
  def('gear', 14, 14, cv => { for (let y = 0; y < 14; y++) for (let x = 0; x < 14; x++) { const dx = x - 6.5, dy = y - 6.5, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx); const R = Math.cos(a * 8) > 0 ? 6 : 4.6; if (d < R && d > 1.6) cv.px(x, y, d < 3 ? 'X' : 'T'); } cv.outline('k'); }, { ox: 7, oy: 12, bevel: 2 });
  def('spring', 8, 11, cv => { for (let y = 1; y < 10; y++) cv.rect(y % 2 ? 1 : 2, y, 5, 1, y % 2 ? 'T' : 'X'); cv.outline('k'); }, { ox: 4, oy: 10, bevel: 1 });
  def('icicle', 11, 12, cv => { [[1, 6], [4, 10], [7, 8]].forEach(([x, h]) => { for (let y = 0; y < h; y++) cv.rect(x + (y < h * 0.4 ? 1 : 0), 11 - y, y < h * 0.4 ? 1 : (y > h - 3 ? 1 : 2), 1, y % 4 === 3 ? '#cfeaf6' : '#8fc0da'); }); cv.outline('k'); }, { ox: 5, oy: 11, bevel: 2 });
  def('icecrystal', 9, 14, cv => { cv.map(['....S....', '...ccc...'.replace(/c/g, 'M'), '..MMSMM..', '..MMSMM..', '.MMMSMMM.', '.MMMMMMM.', '..MMMMM..'], 0, 5); cv.recolor((x, y, c) => c.isCol(x, y, 'M'), '#9fdcff'); for (let y = 5; y < 12; y++) for (let x = 0; x < 9; x++) if (cv.get(x, y)) cv.em[y * 9 + x] = 1; cv.rect(1, 12, 7, 2, '#40566c'); cv.outline('k'); }, { ox: 4, oy: 13, bevel: 2 });
  def('frostlamp', 8, 14, cv => { cv.rect(3, 0, 2, 3, 'X'); cv.rect(1, 3, 6, 2, 'T'); cv.rect(1, 5, 6, 6, 'c2', 1); cv.px(3, 6, 'S'); cv.px(4, 7, 'S'); cv.rect(1, 11, 6, 2, 'T'); cv.outline('k'); }, { ox: 4, oy: 13, bevel: 1 });
  // secret wall crack, shop, currency
  def('crack', 16, 16, cv => { [[7, 1], [7, 2], [8, 3], [8, 4], [7, 5], [6, 6], [6, 7], [7, 8], [8, 9], [9, 9], [9, 10], [8, 11], [8, 12], [7, 13], [5, 7], [4, 8], [3, 8], [10, 8], [11, 7], [12, 7], [10, 11], [11, 12]].forEach(([x, y]) => cv.px(x, y, 'k')); [[7, 4], [7, 9], [10, 9], [5, 8]].forEach(([x, y]) => cv.px(x, y, 'J', 1)); }, { ox: 0, oy: 0, normal: 'flat' });
  def('shard', 7, 8, cv => { cv.map(['..S..', '.MMM.', 'MSMMM', 'MMMMM', '.MMM.', '..M..'], 1, 1); cv.recolor((x, y, c) => c.isCol(x, y, 'M'), '#c8a0ff'); for (let i = 0; i < 56; i++) if (cv.c[i * 4 + 3]) cv.em[i] = 1; cv.outline('k'); }, { ox: 3, oy: 6, normal: 'flat' });
  def('pedestal', 16, 13, cv => { cv.rect(1, 1, 14, 4, '#8a3a4a'); cv.rect(1, 4, 14, 1, 'y'); cv.rect(3, 5, 10, 6, 'B'); cv.rect(2, 11, 12, 1, 'C'); cv.outline('k'); }, { ox: 8, oy: 12, bevel: 2 });
  def('ware_attack', 9, 9, cv => { [[2, 6], [4, 7], [6, 6]].forEach(([x, y]) => { for (let i = 0; i < 5; i++) cv.px(x + (i >> 1), y - i, '#ff8a7a', 1); }); cv.outline('k'); }, { ox: 4, oy: 8, normal: 'flat' });
  def('ware_dodge', 9, 9, cv => { cv.ell(4.5, 4.5, 3.4, 3.4, '#8ad8ff', 1); cv.ell(5.4, 3.8, 1.8, 1.8, 'k'); cv.outline('k'); }, { ox: 4, oy: 8, normal: 'flat' });
  def('ware_ability', 9, 9, cv => { cv.rect(1, 3, 7, 1, '#b8ff8a', 1); cv.rect(1, 6, 7, 1, '#b8ff8a', 1); cv.px(4, 4, 'p'); cv.px(4, 5, 'p'); cv.outline('k'); }, { ox: 4, oy: 8, normal: 'flat' });
  def('ware_body', 9, 9, cv => { cv.map(['......y', '.yyy.yy', 'ykyyyyy', '.yyy.yy', '......y'], 1, 2); cv.outline('k'); }, { ox: 4, oy: 8, normal: 'flat' });
  def('ware_heal', 9, 9, cv => { cv.rect(2, 3, 5, 5, 'e'); cv.rect(3, 1, 3, 2, 'd'); cv.px(4, 5, 'H'); cv.outline('k'); }, { ox: 4, oy: 8, bevel: 1 });
  // Bori the old guild cat (shopkeeper): cream, round, half-moon glasses, shawl
  def('bori', 19, 20, cv => {
    cv.ell(9.5, 14, 8, 5.6, '#c9a678'); cv.ell(9.5, 14.5, 5, 4.6, '#ead8b8'); cv.ell(9.5, 11, 6.6, 2.4, '#5a7a9a'); cv.px(9, 12, 'y'); cv.px(10, 12, 'y');
    cv.map(['.c......c.', 'cpc....cpc', 'cccccccccc', 'cccccccccc', 'cJJJccJJJc', 'cJkJJJJkJc', 'cJJJppJJJc', '.eeeeeeee.', '..eeeeee..'], 4, 1);
    cv.recolor((x, y, c) => c.isCol(x, y, 'c'), '#d8b88a'); cv.outline('k');
  }, { ox: 9, oy: 19, bevel: 4 });
  // 3x5 digits for prices and the shard counter
  ['757', '262', '717', '717', '571', '747', '747', '711', '757', '757'].forEach((_, d) => {
    const G = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001010010010', '111101111101111', '111101111001111'][d];
    def('d' + d, 3, 5, cv => { for (let i = 0; i < 15; i++) if (G[i] === '1') cv.px(i % 3, (i / 3) | 0, '#ffffff'); }, { ox: 0, oy: 0, normal: 'flat' });
  });

  // traps (revealed versions only; hidden traps are not drawn)
  def('spike_0', 16, 16, cv => { cv.rect(1, 1, 14, 14, '6'); for (let y = 3; y < 14; y += 4) for (let x = 3; x < 14; x += 4) cv.px(x, y, 'k'); cv.outline('7'); }, { ox: 0, oy: 0, bevel: 1 });
  def('spike_1', 16, 18, cv => { cv.rect(1, 3, 14, 14, '6'); for (let y = 3; y < 14; y += 4) for (let x = 3; x < 14; x += 4) { cv.rect(x, y - 2, 1, 4, '9'); cv.px(x, y - 3, 'S'); } }, { ox: 0, oy: 2, bevel: 1 });
  def('vent_0', 16, 16, cv => { cv.rect(1, 1, 14, 14, '6'); for (let x = 3; x < 14; x += 3) cv.rect(x, 3, 1, 10, 'k'); cv.outline('7'); }, { ox: 0, oy: 0, bevel: 1 });
  def('vent_1', 16, 16, cv => { cv.rect(1, 1, 14, 14, '6'); for (let x = 3; x < 14; x += 3) cv.rect(x, 3, 1, 10, 'f', 1); cv.outline('7'); }, { ox: 0, oy: 0, bevel: 1 });
  def('rune_0', 16, 16, cv => { cv.ell(8, 8, 7, 7, 'l'); cv.ell(8, 8, 5, 5, '6'); cv.rect(7, 3, 2, 10, 'l'); cv.rect(3, 7, 10, 2, 'l'); }, { ox: 0, oy: 0, normal: 'flat' });
  def('rune_1', 16, 16, cv => { cv.ell(8, 8, 7, 7, 'L', 1); cv.ell(8, 8, 5, 5, '6'); cv.rect(7, 3, 2, 10, 'L', 1); cv.rect(3, 7, 10, 2, 'L', 1); }, { ox: 0, oy: 0, normal: 'flat' });
  def('fire0', 12, 22, cv => { cv.ell(6, 13, 5, 9, 'f', 1); cv.ell(6, 15, 3, 6, 'F', 1); cv.ell(6, 17, 1.5, 3, 'S', 1); }, { ox: 6, oy: 21, normal: 'flat' });
  def('fire1', 12, 22, cv => { cv.ell(6, 12, 4.5, 10, 'f', 1); cv.ell(6, 15, 2.5, 6, 'F', 1); }, { ox: 6, oy: 21, normal: 'flat' });

  def('spore_0', 16, 16, cv => { cv.ell(8, 9, 6, 5, '#4a3a2a'); cv.ell(8, 8, 4.5, 3.5, 'N'); cv.px(6, 7, 'n2'); cv.px(9, 6, 'n2'); cv.px(10, 9, 'n2'); cv.outline('k'); }, { ox: 0, oy: 0, bevel: 3 });
  def('spore_1', 16, 16, cv => { cv.ell(8, 8, 7, 7, 'N'); cv.ell(8, 7, 5, 5, 'Q', 1); cv.px(6, 5, 'S'); cv.px(10, 7, 'S'); cv.outline('k'); }, { ox: 0, oy: 0, bevel: 3 });
  def('steam0', 12, 22, cv => { cv.ell(6, 16, 4.5, 6, 'c2', 1); cv.ell(4, 8, 3, 4, 'c2', 1); cv.ell(8, 4, 2.4, 3, 'c2', 1); cv.ell(6, 17, 2, 4, 'S', 1); }, { ox: 6, oy: 21, normal: 'flat' });
  def('steam1', 12, 22, cv => { cv.ell(6, 15, 4, 7, 'c2', 1); cv.ell(8, 9, 3, 4, 'c2', 1); cv.ell(4, 4, 2.4, 3, 'c2', 1); cv.ell(6, 17, 2, 4, 'S', 1); }, { ox: 6, oy: 21, normal: 'flat' });

  // interactables
  def('gate', 16, 22, cv => { for (let x = 1; x < 16; x += 4) { cv.rect(x, 0, 2, 22, '8'); cv.px(x, 0, '9'); } cv.rect(0, 4, 16, 2, '7'); cv.rect(0, 15, 16, 2, '7'); }, { ox: 0, oy: 6, bevel: 1 });
  def('gate_lock', 16, 22, cv => { for (let x = 1; x < 16; x += 4) { cv.rect(x, 0, 2, 22, '7'); } cv.rect(0, 4, 16, 2, 'Y'); cv.rect(0, 15, 16, 2, 'Y'); cv.rect(6, 8, 4, 5, 'y'); cv.px(7, 10, 'k'); cv.px(8, 10, 'k'); }, { ox: 0, oy: 6, bevel: 1 });
  def('stairs', 32, 32, cv => { for (let i = 0; i < 6; i++) cv.rect(2 + i, 3 + i * 4, 28 - i * 2, 4, ['#3a3340', '#2e2834', '#24202a', '#1a161f', '#120f16', '#0b090e'][i]); cv.rect(0, 0, 32, 3, '8'); cv.rect(0, 0, 2, 32, '7'); cv.rect(30, 0, 2, 32, '7'); }, { ox: 16, oy: 16, normal: 'flat' });
  def('milkbowl', 16, 12, cv => { cv.ell(8, 7, 7, 4.5, '#d07a5a'); cv.ell(8, 5, 6, 2.5, '#f6f0e6', 1); cv.rect(4, 4, 3, 1, 'S', 1); cv.ell(8, 10, 5, 1.5, '#a0583c'); cv.outline('k'); }, { ox: 8, oy: 11, bevel: 2 });
  def('milkbowl_empty', 16, 12, cv => { cv.ell(8, 7, 7, 4.5, '#d07a5a'); cv.ell(8, 5, 6, 2.5, '#5a3a30'); cv.ell(8, 10, 5, 1.5, '#a0583c'); cv.outline('k'); }, { ox: 8, oy: 11, bevel: 2 });
  def('cushion', 22, 12, cv => { cv.ell(11, 6, 10.5, 5.5, '#8a3a4a'); cv.ell(11, 5, 7, 3, '#b0566a'); cv.px(1, 6, 'y'); cv.px(20, 6, 'y'); cv.outline('k'); }, { ox: 11, oy: 8, bevel: 4 });
  def('chest', 16, 14, cv => { cv.rect(1, 4, 14, 10, 'B'); cv.rect(1, 1, 14, 5, 'C'); cv.rect(1, 6, 14, 1, 'A'); cv.rect(7, 5, 3, 4, 'y'); cv.px(8, 7, 'k'); cv.rect(1, 1, 1, 13, 'Y'); cv.rect(14, 1, 1, 13, 'Y'); cv.outline('k'); }, { ox: 8, oy: 13, bevel: 2 });
  def('chest_open', 16, 16, cv => { cv.rect(1, 6, 14, 10, 'B'); cv.rect(1, 0, 14, 4, 'A'); cv.rect(2, 4, 12, 3, 'y', 1); cv.rect(1, 6, 1, 10, 'Y'); cv.rect(14, 6, 1, 10, 'Y'); cv.outline('k'); }, { ox: 8, oy: 15, bevel: 2 });
  def('fishcoin', 8, 6, cv => { cv.map(['..yyy.y.', '.yYyyyyy', 'yyykyyy.', '.yYyyyyy', '..yyy.y.'], 0, 0); }, { ox: 4, oy: 3, bevel: 1, glow: 120 });
  def('heart_pickup', 9, 8, cv => { cv.map(['.HH.HH...', 'HHHHHHH..', 'HHSHHHH..', '.HHHHH...', '..HHH....', '...H.....'], 1, 1); cv.outline('k'); }, { ox: 4, oy: 7, normal: 'flat' });

  // HUD
  def('heart_full', 9, 8, cv => { cv.map(['.HH.HH.', 'HHHHHHH', 'HSHHHHH', 'HHHHHHH', '.HHHHH.', '..HHH..', '...H...'], 1, 0); cv.outline('k'); }, { ox: 0, oy: 0, normal: 'flat' });
  def('heart_empty', 9, 8, cv => { cv.map(['.66.66.', '6666666', '6666666', '6666666', '.66666.', '..666..', '...6...'], 1, 0); cv.outline('k'); }, { ox: 0, oy: 0, normal: 'flat' });
  def('whisker_icon', 13, 9, cv => { cv.map(['k.......k', 'kk.....kk', '.k.k.k.k.', '...kGk...', 'MMM.p.MMM', '...kkk...', 'MM.....MM'], 2, 1); }, { ox: 0, oy: 0, normal: 'flat' });

  WD.Atlas = { W: AW, H: AH, albedo, normal, regions, Canvas, hash2 };
})(typeof window !== 'undefined' ? window : globalThis);
