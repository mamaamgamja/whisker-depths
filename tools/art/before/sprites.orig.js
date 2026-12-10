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
  const HEAD_F = [
    '.k.....k.',
    'kpk...kpk',
    'kcckkkcck',
    'kcacacack',
    'kckGcGkck',
    'kddcpcddk',
    '.kdddddk.',
    '..kkkkk..'];
  const HEAD_F_BLINK = [
    '.k.....k.',
    'kpk...kpk',
    'kcckkkcck',
    'kcacacack',
    'kckkckkck',
    'kddcpcddk',
    '.kdddddk.',
    '..kkkkk..'];
  const HEAD_B = [
    '.k.....k.',
    'kak...kak',
    'kcckkkcck',
    'kcacacack',
    'kcccacccK',
    'kcacacack',
    '.kcccccK.',
    '..kkkkk..'];
  const HEAD_S = [
    '..k.k....',
    '.kpkak...',
    '.kcccckk.',
    'kcacacGk.',
    'kccacckkk',
    '.kcccddpk',
    '..kcdddk.',
    '...kkkk..'];
  def('moru_head_f', 9, 8, cv => cv.map(HEAD_F, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_head_fb', 9, 8, cv => cv.map(HEAD_F_BLINK, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_head_b', 9, 8, cv => cv.map(HEAD_B, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_head_s', 9, 8, cv => cv.map(HEAD_S, 0, 0), { ox: 4, oy: 7, bevel: 3 });
  def('moru_body_f', 7, 6, cv => cv.map(['.kyyyk.', 'kYyyyYk', 'kcdddck', 'kcdddck', 'kccdcck', '.kkkkk.'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moru_body_b', 7, 6, cv => cv.map(['.kyyyk.', 'kYyyyYk', 'kcacack', 'kcccack', 'kcacack', '.kkkkk.'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moru_body_s', 6, 6, cv => cv.map(['.kyyk.', 'kYyyYk', 'kcaddk', 'kcaddk', 'kcacdk', '.kkkk.'], 0, 0), { ox: 3, oy: 5, bevel: 2 });
  def('moru_arm', 3, 4, cv => cv.map(['kck', 'kck', 'kdk', '.k.'], 0, 0), { ox: 1, oy: 0, bevel: 1 });
  def('moru_leg', 3, 4, cv => cv.map(['kck', 'kck', 'kdk', 'kkk'], 0, 0), { ox: 1, oy: 3, bevel: 1 });
  def('moru_legs', 4, 4, cv => cv.map(['kcck', 'kcck', 'kddk', 'kkkk'], 0, 0), { ox: 2, oy: 3, bevel: 1 });
  def('moru_tail', 3, 3, cv => cv.map(['.k.', 'kck', '.k.'], 0, 0), { ox: 1, oy: 1, bevel: 1 });
  def('moru_tailtip', 3, 3, cv => cv.map(['.k.', 'kak', '.k.'], 0, 0), { ox: 1, oy: 1, bevel: 1 });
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
  // Bilge rat (side view, faces right)
  def('rat_body', 11, 7, cv => {
    cv.ell(5.5, 3.5, 5, 3, 's'); cv.ell(4, 2.8, 3, 1.5, 't');
    cv.recolor((x, y) => y > 4, 'r'); cv.outline('k');
  }, { ox: 6, oy: 7, bevel: 3 });
  def('rat_head', 7, 6, cv => {
    cv.ell(3, 3, 3, 2.5, 's'); cv.px(6, 3, 's'); cv.px(1, 0, 'p'); cv.px(2, 0, 's'); cv.px(4, 2, 'R'); cv.px(6, 4, 'p'); cv.outline('k');
  }, { ox: 2, oy: 5, bevel: 2 });
  def('rat_leg', 2, 3, cv => { cv.rect(0, 0, 2, 2, 'r'); cv.px(0, 2, 'p'); cv.px(1, 2, 'p'); }, { ox: 1, oy: 2, bevel: 1 });
  def('rat_tail', 2, 2, cv => cv.rect(0, 0, 2, 2, 'p'), { ox: 1, oy: 1, bevel: 1 });
  // Brute (big rat, elite of zone 1)
  def('brute_body', 20, 14, cv => {
    cv.ell(10, 7.5, 9.5, 6.5, 's'); cv.ell(8, 5, 6, 3, 't'); cv.recolor((x, y) => y > 10, 'r');
    for (let i = 0; i < 4; i++) cv.px(5 + i * 3, 2 + (i % 2), '9'); // spiked collar studs
    cv.rect(13, 3, 2, 8, '7'); cv.outline('k');
  }, { ox: 10, oy: 14, bevel: 4 });
  def('brute_head', 11, 9, cv => {
    cv.ell(5, 4.5, 5, 4, 's'); cv.rect(8, 4, 3, 3, 't'); cv.px(1, 0, 'p'); cv.px(2, 0, 'p');
    cv.px(6, 3, 'R'); cv.px(7, 3, 'R'); cv.px(10, 5, 'p'); cv.px(9, 7, 'W'); cv.outline('k');
  }, { ox: 3, oy: 8, bevel: 3 });
  // Drip slime: 3 squash frames
  ['slime_0', 'slime_1', 'slime_2'].forEach((n, f) => {
    const rx = [6, 7, 5][f], ry = [5, 4, 6][f];
    def(n, 16, 14, cv => {
      cv.ell(8, 13 - ry, rx, ry, 'n'); cv.recolor((x, y) => y > 13 - ry * 0.6, 'm');
      cv.ell(8, 13 - ry * 1.1, 2, 1.6, 'O'); cv.px(6, 12 - ry * 1.4, 'o'); cv.px(10, 12 - ry * 1.4, 'o');
      cv.px(6, 13 - ry * 1.1 - 1, 'k'); cv.px(10, 13 - ry * 1.1 - 1, 'k'); cv.outline('k');
    }, { ox: 8, oy: 13, bevel: 4, normal: 'dome' });
  });
  // Ember moth: body + wing frames
  def('moth_body', 5, 9, cv => { cv.ell(2.5, 4.5, 2, 4, 'h'); cv.px(1, 0, 'i'); cv.px(3, 0, 'i'); cv.px(1, 3, 'I'); cv.px(3, 3, 'I'); cv.outline('k'); }, { ox: 3, oy: 5, bevel: 2 });
  def('moth_wing0', 8, 9, cv => { cv.ell(4, 4, 4, 4, 'i'); cv.ell(4, 4, 2, 2, 'f'); cv.px(4, 4, 'F'); cv.outline('k'); }, { ox: 0, oy: 5, bevel: 2 });
  def('moth_wing1', 5, 9, cv => { cv.ell(2.5, 4, 2.5, 4, 'i'); cv.px(2, 4, 'f'); cv.outline('k'); }, { ox: 0, oy: 5, bevel: 2 });
  // Wax golem
  def('golem_body', 16, 15, cv => {
    cv.ell(8, 8, 7.5, 7, 'w'); cv.ell(6, 6, 4, 3, 'W'); cv.recolor((x, y) => y > 11, 'x');
    for (let i = 0; i < 4; i++) cv.rect(3 + i * 3, 12 + (i % 2), 1, 2, 'W'); // drips
    cv.outline('k');
  }, { ox: 8, oy: 15, bevel: 5 });
  def('golem_head', 10, 9, cv => {
    cv.ell(5, 5, 4.5, 4, 'W'); cv.px(3, 5, 'k'); cv.px(6, 5, 'k'); cv.rect(4, 7, 2, 1, 'x');
    cv.rect(5, 0, 1, 2, '6'); cv.outline('k');
  }, { ox: 5, oy: 8, bevel: 3 });
  def('golem_flame0', 5, 7, cv => { cv.ell(2.5, 4, 2, 3, 'f', 1); cv.ell(2.5, 4.5, 1, 2, 'F', 1); }, { ox: 2, oy: 6, normal: 'flat' });
  def('golem_flame1', 5, 7, cv => { cv.ell(2.5, 3.5, 1.8, 3.4, 'f', 1); cv.ell(2.5, 4, 1, 2.2, 'F', 1); }, { ox: 2, oy: 6, normal: 'flat' });
  def('golem_arm', 5, 8, cv => { cv.ell(2.5, 4, 2.4, 3.8, 'w'); cv.recolor((x, y) => y > 5, 'x'); cv.outline('k'); }, { ox: 2, oy: 1, bevel: 2 });
  // Ink shade
  ['shade_0', 'shade_1'].forEach((n, f) => def(n, 13, 17, cv => {
    cv.ell(6.5, 6.5, 5.5, 6, 'l'); cv.rect(1, 6, 11, 7, 'l');
    for (let x = 1; x < 12; x++) { const L = 12 + ((x + f) % 3); cv.rect(x, 12, 1, L - 12, (x + f) % 2 ? 'j' : 'l'); }
    cv.recolor((x, y) => y > 9, 'j'); cv.px(4, 6, 'L'); cv.px(8, 6, 'L'); cv.px(4, 7, 'L'); cv.px(8, 7, 'L'); cv.outline('k');
  }, { ox: 6, oy: 16, bevel: 4 }));
  // Book sentinel: closed / open frames
  def('book_0', 14, 12, cv => { cv.rect(1, 1, 12, 10, 'u'); cv.rect(2, 2, 10, 8, 'v'); cv.rect(12, 2, 1, 8, 'q'); cv.ell(7, 6, 2, 2, 'U'); cv.outline('k'); }, { ox: 7, oy: 11, bevel: 2 });
  def('book_1', 20, 12, cv => {
    cv.rect(1, 2, 18, 9, 'u'); cv.rect(2, 1, 7, 9, 'q'); cv.rect(11, 1, 7, 9, 'q'); cv.rect(9, 1, 2, 10, 'v');
    for (let y = 3; y < 9; y += 2) { cv.rect(3, y, 5, 1, '8'); cv.rect(12, y, 5, 1, '8'); }
    cv.px(10, 5, 'U'); cv.px(9, 5, 'U'); cv.outline('k');
  }, { ox: 10, oy: 11, bevel: 2 });
  // Owl boss "Nocturn"
  def('owl_body', 30, 26, cv => {
    cv.ell(15, 14, 13, 12, 'Z'); cv.ell(15, 16, 9, 9, '2');
    for (let y = 10; y < 25; y += 3) for (let x = 9; x < 22; x += 3) if (cv.isCol(x, y, '2')) cv.px(x + (y % 2), y, '1');
    cv.ell(15, 17, 3, 3, '5'); cv.px(15, 17, 'S');
    cv.recolor((x, y) => y > 22 && cv.isCol(x, y, 'Z'), 'z'); cv.outline('k');
  }, { ox: 15, oy: 26, bevel: 6 });
  def('owl_head', 24, 17, cv => {
    cv.ell(12, 9.5, 11, 7.5, 'Z'); cv.rect(1, 0, 3, 5, 'z'); cv.rect(20, 0, 3, 5, 'z'); cv.px(2, 0, '1'); cv.px(21, 0, '1');
    cv.ell(7, 9, 4, 4, '2'); cv.ell(17, 9, 4, 4, '2'); cv.ell(7, 9, 2.4, 2.4, '3'); cv.ell(17, 9, 2.4, 2.4, '3');
    cv.px(7, 9, 'k'); cv.px(17, 9, 'k'); cv.rect(11, 11, 2, 3, '4'); cv.px(11, 14, '4'); cv.outline('k');
  }, { ox: 12, oy: 16, bevel: 4 });
  def('owl_head_shut', 24, 17, cv => {
    cv.ell(12, 9.5, 11, 7.5, 'Z'); cv.rect(1, 0, 3, 5, 'z'); cv.rect(20, 0, 3, 5, 'z');
    cv.ell(7, 9, 4, 4, '2'); cv.ell(17, 9, 4, 4, '2'); cv.rect(4, 9, 7, 1, 'k'); cv.rect(14, 9, 7, 1, 'k'); cv.rect(11, 11, 2, 3, '4'); cv.outline('k');
  }, { ox: 12, oy: 16, bevel: 4 });
  def('owl_wing0', 12, 22, cv => { cv.ell(6, 11, 5.5, 10.5, 'z'); for (let y = 4; y < 20; y += 3) cv.rect(2, y, 8, 1, 'Z'); cv.outline('k'); }, { ox: 6, oy: 3, bevel: 3 });
  def('owl_wing1', 22, 16, cv => {
    cv.ell(11, 8, 10.5, 7.5, 'z'); for (let x = 3; x < 20; x += 3) cv.rect(x, 3, 1, 11, 'Z'); cv.ell(11, 7, 4, 3, '1'); cv.outline('k');
  }, { ox: 2, oy: 4, bevel: 3 });
  def('owl_small', 12, 12, cv => { cv.ell(6, 7, 5, 4.5, 'Z'); cv.ell(6, 8, 3, 3, '2'); cv.rect(3, 5, 2, 1, 'k'); cv.rect(7, 5, 2, 1, 'k'); cv.px(6, 7, '4'); cv.rect(1, 2, 2, 2, 'z'); cv.rect(9, 2, 2, 2, 'z'); cv.outline('k'); }, { ox: 6, oy: 11, bevel: 3 });
  def('moonbell', 12, 13, cv => { cv.ell(6, 7, 5, 5, '5'); cv.rect(1, 9, 10, 2, '5'); cv.rect(5, 0, 2, 3, '4'); cv.px(6, 11, '4'); cv.recolor((x, y) => x < 4 && y > 5 && y < 9, 'y'); cv.outline('k'); }, { ox: 6, oy: 12, bevel: 3 });

  // ---------------------------------------------------------------- projectiles & fx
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
  WD.ZONES.forEach((Z, zi) => {
    const F = Z.floor, Wc = Z.wall;
    for (let v = 0; v < 4; v++) {
      def(`floor${zi}_${v}`, T, T, cv => {
        for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
          const n = hash2(x, y, zi * 31 + v * 7);
          cv.px(x, y, n < 0.12 ? F[0] : n > 0.93 ? F[2] : F[1]);
        }
        if (zi === 0) { // big slabs with seams
          const sx = v % 2 ? 7 : 0, sy = v > 1 ? 9 : 0;
          for (let i = 0; i < T; i++) { cv.px((sx + 8) % T, i, F[0]); cv.px(i, (sy + 5) % T, F[0]); cv.px(i, (sy + 6) % T, F[2]); }
          if (v === 3) for (let i = 0; i < 6; i++) cv.px(2 + i, 10 + (i % 2), Z.moss);
        } else if (zi === 1) { // bricks
          for (let y = 0; y < T; y += 4) { for (let x = 0; x < T; x++) cv.px(x, y, F[0]); const o = (y / 4) % 2 ? 4 : 0; for (let yy = 0; yy < 4; yy++) { cv.px((o) % T, y + yy, F[0]); cv.px((o + 8) % T, y + yy, F[0]); } }
          if (v === 2) { cv.px(5, 6, '#191110'); cv.px(6, 6, '#191110'); cv.px(6, 7, '#191110'); }
        } else { // parquet / inlay
          for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const band = ((x >> 2) + (y >> 3)) % 2; if (band && hash2(x, y, 9) < 0.5) cv.px(x, y, F[2]); if ((x & 3) === 0) cv.px(x, y, F[0]); }
          if (v === 3) { cv.px(8, 3, Z.accent); cv.px(7, 4, Z.accent); cv.px(9, 4, Z.accent); cv.px(8, 5, Z.accent); }
        }
      }, { normal: 'height', strength: 1.2, ox: 0, oy: 0 });
    }
    // corridor floor: darker, worn
    def(`corr${zi}`, T, T, cv => { for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) { const n = hash2(x, y, zi * 13 + 99); cv.px(x, y, n < 0.3 ? F[0] : F[1]); } }, { normal: 'height', ox: 0, oy: 0 });
    // wall face (visible vertical side, faces camera); 4 variants
    for (let v = 0; v < 3; v++) def(`wface${zi}_${v}`, T, T, cv => {
      for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, Wc[2]);
      for (let y = 3; y < T; y += 4) for (let x = 0; x < T; x++) cv.px(x, y, Wc[1]);
      for (let r = 0; r < 4; r++) { const o = (r % 2 ? 5 : 0) + v * 3; for (let yy = 0; yy < 3; yy++) { cv.px((o) % T, r * 4 + yy, Wc[1]); cv.px((o + 9) % T, r * 4 + yy, Wc[1]); } }
      for (let x = 0; x < T; x++) { cv.px(x, 0, Wc[3]); cv.px(x, 15, Wc[0]); }
      for (let i = 0; i < 9; i++) { const x = (hash2(i, v, zi) * T) | 0, y = (hash2(v, i, zi + 5) * T) | 0; cv.px(x, y, Wc[3]); }
      if (zi === 0 && v === 1) for (let x = 3; x < 10; x++) cv.px(x, 1 + (x % 3), Z.moss);
      if (zi === 1 && v === 2) for (let y = 1; y < 9; y++) cv.px(7 + (y % 2), y, '#120c0a');
      if (zi === 2 && v === 2) { // bookshelf face
        for (let y = 1; y < T; y++) for (let x = 1; x < T - 1; x++) cv.px(x, y, '#2a1d14');
        for (let s = 0; s < 3; s++) { for (let x = 1; x < T - 1; x++) cv.px(x, 5 + s * 5, '#4a3424'); for (let b = 0; b < 7; b++) cv.rect(2 + b * 2, 1 + s * 5, 1 + (b % 2), 4 - (b % 3 === 0 ? 1 : 0), ['u', 'v', '7', 'h', 'q'][(b + s) % 5]); }
      }
    }, { normal: 'face', detail: 0.5, ox: 0, oy: 0 });
    def(`wcap${zi}`, T, T, cv => {
      for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, hash2(x, y, zi + 40) < 0.15 ? Wc[0] : Wc[1]);
    }, { normal: 'flat', ox: 0, oy: 0 });
    def(`wlip${zi}`, T, 3, cv => { for (let x = 0; x < T; x++) { cv.px(x, 0, Wc[3]); cv.px(x, 1, Wc[2]); cv.px(x, 2, Wc[1]); } }, { normal: 'flat', ox: 0, oy: 0 });
    // pillar: base occupies tile, shaft extends one tile up
    def(`pillar${zi}`, 16, 28, cv => {
      const col = zi === 1 ? ['#3b2a22', '#5a4032', '#7a5a46'] : zi === 2 ? ['#2a2650', '#3f3a74', '#5a54a0'] : ['#24323a', '#36505a', '#4f6e78'];
      cv.rect(2, 2, 12, 24, col[1]); cv.rect(1, 0, 14, 4, col[2]); cv.rect(1, 22, 14, 5, col[2]);
      for (let y = 5; y < 21; y += 3) cv.rect(4, y, 1, 2, col[0]);
      if (zi === 0) for (let y = 14; y < 22; y++) cv.px(3 + (y % 3), y, Z.moss);
      if (zi === 2) { cv.px(8, 10, 'M'); cv.px(8, 11, 'M'); }
      cv.outline('k');
    }, { ox: 8, oy: 27, bevel: 5 });
    def(`water${zi}_0`, T, T, cv => { for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, hash2(x, y, 3) < 0.1 ? '#2c5a62' : '#163238'); for (let x = 2; x < 7; x++) cv.px(x, 4, '#3f7c84'); for (let x = 9; x < 13; x++) cv.px(x, 11, '#3f7c84'); }, { normal: 'height', strength: 3, ox: 0, oy: 0 });
    def(`water${zi}_1`, T, T, cv => { for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) cv.px(x, y, hash2(x, y, 4) < 0.1 ? '#2c5a62' : '#163238'); for (let x = 4; x < 9; x++) cv.px(x, 6, '#3f7c84'); for (let x = 8; x < 12; x++) cv.px(x, 12, '#3f7c84'); }, { normal: 'height', strength: 3, ox: 0, oy: 0 });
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

  // traps (revealed versions only; hidden traps are not drawn)
  def('spike_0', 16, 16, cv => { cv.rect(1, 1, 14, 14, '6'); for (let y = 3; y < 14; y += 4) for (let x = 3; x < 14; x += 4) cv.px(x, y, 'k'); cv.outline('7'); }, { ox: 0, oy: 0, bevel: 1 });
  def('spike_1', 16, 18, cv => { cv.rect(1, 3, 14, 14, '6'); for (let y = 3; y < 14; y += 4) for (let x = 3; x < 14; x += 4) { cv.rect(x, y - 2, 1, 4, '9'); cv.px(x, y - 3, 'S'); } }, { ox: 0, oy: 2, bevel: 1 });
  def('vent_0', 16, 16, cv => { cv.rect(1, 1, 14, 14, '6'); for (let x = 3; x < 14; x += 3) cv.rect(x, 3, 1, 10, 'k'); cv.outline('7'); }, { ox: 0, oy: 0, bevel: 1 });
  def('vent_1', 16, 16, cv => { cv.rect(1, 1, 14, 14, '6'); for (let x = 3; x < 14; x += 3) cv.rect(x, 3, 1, 10, 'f', 1); cv.outline('7'); }, { ox: 0, oy: 0, bevel: 1 });
  def('rune_0', 16, 16, cv => { cv.ell(8, 8, 7, 7, 'l'); cv.ell(8, 8, 5, 5, '6'); cv.rect(7, 3, 2, 10, 'l'); cv.rect(3, 7, 10, 2, 'l'); }, { ox: 0, oy: 0, normal: 'flat' });
  def('rune_1', 16, 16, cv => { cv.ell(8, 8, 7, 7, 'L', 1); cv.ell(8, 8, 5, 5, '6'); cv.rect(7, 3, 2, 10, 'L', 1); cv.rect(3, 7, 10, 2, 'L', 1); }, { ox: 0, oy: 0, normal: 'flat' });
  def('fire0', 12, 22, cv => { cv.ell(6, 13, 5, 9, 'f', 1); cv.ell(6, 15, 3, 6, 'F', 1); cv.ell(6, 17, 1.5, 3, 'S', 1); }, { ox: 6, oy: 21, normal: 'flat' });
  def('fire1', 12, 22, cv => { cv.ell(6, 12, 4.5, 10, 'f', 1); cv.ell(6, 15, 2.5, 6, 'F', 1); }, { ox: 6, oy: 21, normal: 'flat' });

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
