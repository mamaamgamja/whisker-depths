// Pixel-art cursors built at load from small pixel maps (same palette as the game), 2x scaled,
// exposed as CSS variables: --cur-arrow (menus), --cur-paw (hover on buttons/cards), --cur-claw (in-game aim).
(function (root) {
  const WD = (root.WD = root.WD || {});
  const P = WD.PAL;
  const SC = 2;
  function toURL(rows, colorOf) {
    const h = rows.length, w = Math.max(...rows.map(r => r.length));
    const c = document.createElement('canvas'); c.width = w * SC; c.height = h * SC; const x = c.getContext('2d');
    rows.forEach((r, j) => { for (let i = 0; i < r.length; i++) { const col = colorOf(r[i]); if (!col) continue; x.fillStyle = col; x.fillRect(i * SC, j * SC, SC, SC); } });
    return c.toDataURL('image/png');
  }
  const pal = ch => ch === '.' || ch === ' ' ? null : P[ch] ? P[ch][0] : null;
  // menu pointer: tabby-grey arrow with a pink paw pad and a scarf-yellow trim
  const ARROW = [
    'k.........',
    'kk........',
    'kek.......',
    'kddk......',
    'kdddk.....',
    'kddddk....',
    'kdddddk...',
    'kddddddk..',
    'kdddddddk.',
    'kddyyykkkk',
    'kdyk.kdk..',
    'kyk..kpk..',
    'kk...kpk..',
    'k.....kk..'];
  // hover: paw print (4 toes + pad)
  const PAW = [
    '..kk....kk..',
    '.kppk..kppk.',
    '.kppk..kppk.',
    '..kk.kk.kk..',
    'kk..kppk..kk',
    'kpk.kppk.kpk',
    'kpk..kk..kpk',
    '.kk.kkkk.kk.',
    '...kppppk...',
    '..kppppppk..',
    '..kppppppk..',
    '...kkkkkk...'];
  // in-game aim: four claw marks around a whisker-green centre
  const CLAW = (() => {
    const N = 15, c = 7, rows = [];
    for (let y = 0; y < N; y++) { let r = ''; for (let x = 0; x < N; x++) {
      const dx = x - c, dy = y - c, d = Math.hypot(dx, dy), a = Math.abs(Math.atan2(dy, dx) % (Math.PI / 2));
      const arc = d > 4.5 && d < 6.6 && a > 0.32 && a < 1.25;
      r += dx === 0 && dy === 0 ? 'G' : arc ? 'M' : '.'; } rows.push(r); }
    // 1px dark outline so it reads on bright and dark floors
    const out = rows.map(r => r.split(''));
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (rows[y][x] === '.' && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => rows[y + b] && rows[y + b][x + a] && rows[y + b][x + a] !== '.')) out[y][x] = 'k';
    return out.map(r => r.join(''));
  })();
  const S = document.documentElement.style;
  S.setProperty('--cur-arrow', `url(${toURL(ARROW, pal)}) 0 0`);
  S.setProperty('--cur-paw', `url(${toURL(PAW, pal)}) ${6 * SC} ${6 * SC}`);
  S.setProperty('--cur-claw', `url(${toURL(CLAW, pal)}) ${7 * SC} ${7 * SC}`);
})(typeof window !== 'undefined' ? window : globalThis);
