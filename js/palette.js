// Shared limited palette + zone art direction. Classic script: attaches to window.WD.
(function (root) {
  const WD = (root.WD = root.WD || {});

  // key -> [hex, emissive]. Character ramps are 3-4 steps, unlit mid-tones (light is computed).
  const P = {
    k: ['#15111c'], K: ['#2a2135'],
    // Moru: grey tabby
    a: ['#3d3a4d'], b: ['#5f5c72'], c: ['#8b889c'], d: ['#bdbac9'], e: ['#ebe8f0'],
    p: ['#e68fa2'], y: ['#f0bf4c'], Y: ['#bf8227'], G: ['#b8ff8a', 1], g: ['#6fbf4a'],
    // rat / brute
    r: ['#4d3328'], s: ['#7d5338'], t: ['#b0805a'], R: ['#ff5040', 1],
    // slime
    m: ['#1f5c5e'], n: ['#33968f'], o: ['#7fe0c6'], O: ['#b8fff0', 1],
    // wax golem
    w: ['#c4ad82'], x: ['#97805a'], W: ['#e6d8b4'], F: ['#ffd97a', 1], f: ['#ff8a3a', 1],
    // moth
    h: ['#6b4f80'], i: ['#a98fc6'], I: ['#f0d6ff', 1],
    // ink shade
    j: ['#1b1838'], l: ['#363170'], L: ['#9fd8ff', 1],
    // book sentinel
    u: ['#6a2c3a'], v: ['#9c4a4c'], q: ['#e6d9bc'], U: ['#ffcf5a', 1],
    // owl boss
    z: ['#3f324f'], Z: ['#665578'], '1': ['#9a87ae'], '2': ['#d9cfe2'], '3': ['#ffe36a', 1], '4': ['#e0a040'], '5': ['#fff4c8', 1],
    // greenhouse: mushroom folk + mole king
    N: ['#a83a72'], n2: ['#d86aa2'], Q: ['#a8ff7a', 1], E: ['#5a4436'], D: ['#3c2c24'], V: ['#8a6c54'],
    // clocktower brass
    X: ['#7a5a24'], T: ['#b88c3a'], J: ['#e6c26a'], c2: ['#bfeaff', 1],
    // generic metals / wood
    '6': ['#3a3340'], '7': ['#5a5262'], '8': ['#8a8090'], '9': ['#c9c0cc'],
    A: ['#4a3020'], B: ['#6e4a2c'], C: ['#9a6c40'],
    // fx
    S: ['#ffffff', 1], H: ['#ff7a9a', 1], M: ['#8af0ff', 1],
  };

  // Zone art direction: materials, ambient, colour temperature.
  const ZONES = [
    {
      id: 'cistern', name: '이끼 저수조', en: 'Mossy Cistern',
      floor: ['#1d2a2e', '#26373a', '#30464a', '#3d5a5c'],
      wall: ['#12191f', '#1f2b33', '#2e3e48', '#40555f'],
      accent: '#4f8f7a', moss: '#3e6e4a',
      ambient: [0.11, 0.17, 0.2], key: [0.35, 0.95, 0.85],
      fog: [0.05, 0.09, 0.1], music: { root: 50, scale: [0, 3, 5, 7, 10], tempo: 84 },
    },
    {
      id: 'greenhouse', name: '버섯 온실', en: 'Mushroom Greenhouse',
      floor: ['#2a251b', '#40372a', '#54482f', '#6a5c40'],
      wall: ['#10150f', '#1c261a', '#2b3a27', '#3e5238'],
      accent: '#c65a9a', moss: '#5a8a3c',
      ambient: [0.23, 0.27, 0.21], key: [0.5, 1.0, 0.5],
      fog: [0.05, 0.08, 0.04], music: { root: 48, scale: [0, 2, 5, 7, 9], tempo: 90 },
    },
    {
      id: 'foundry', name: '밀랍 등잔 공방', en: 'Tallow Foundry',
      floor: ['#2a1d18', '#3a2820', '#4d3528', '#634634'],
      wall: ['#1a1210', '#2e1f19', '#44302a', '#5c4338'],
      accent: '#c0703a', moss: '#6a4a2a',
      ambient: [0.2, 0.13, 0.1], key: [1.0, 0.58, 0.24],
      fog: [0.09, 0.05, 0.03], music: { root: 45, scale: [0, 2, 3, 7, 8], tempo: 96 },
    },
    {
      id: 'clocktower', name: '얼어붙은 시계탑', en: 'Frozen Clocktower',
      floor: ['#1c2733', '#293846', '#37495a', '#4b6072'],
      wall: ['#111a24', '#1e2b39', '#2e4054', '#46607a'],
      accent: '#c09a4a', moss: '#a8d0e6',
      ambient: [0.17, 0.21, 0.28], key: [0.6, 0.85, 1.0],
      fog: [0.05, 0.07, 0.1], music: { root: 52, scale: [0, 3, 5, 7, 10], tempo: 104 },
    },
    {
      id: 'archive', name: '달빛 기록고', en: 'Moonlit Archive',
      floor: ['#1c1a2e', '#26233d', '#322e4f', '#433e66'],
      wall: ['#110f1e', '#1d1a33', '#2a2649', '#3b3562'],
      accent: '#8a7ad0', moss: '#4a3f7a',
      ambient: [0.12, 0.11, 0.22], key: [0.62, 0.72, 1.0],
      fog: [0.05, 0.04, 0.1], music: { root: 47, scale: [0, 2, 3, 7, 9], tempo: 72 },
    },
  ];

  function hexToRgb(h) {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  WD.PAL = P;
  WD.ZONES = ZONES;
  WD.hexToRgb = hexToRgb;
})(typeof window !== 'undefined' ? window : globalThis);
