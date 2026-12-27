// Data-driven content: enemies, upgrades, room-role behaviour. New content = new entry here;
// the AI "kind" picks a reusable behaviour from game.js (AI table).
(function (root) {
  const WD = (root.WD = root.WD || {});

  // windup = telegraph time the player gets to react. dodge i-frames = 0.30s.
  WD.ENEMIES = {
    rat:      { name: '하수쥐', hp: 4, speed: 58, r: 5, ai: 'lunger', windup: 0.55, recover: 0.6, range: 46, lunge: 230, lungeT: 0.2, cd: 1.2 },
    brute:    { name: '쥐 두목', hp: 26, speed: 40, r: 9, ai: 'brute', windup: 0.85, recover: 0.8, range: 40, slamR: 38, cd: 1.6 },
    slime:    { name: '물방울 진흙', hp: 5, speed: 26, r: 6, ai: 'spitter', windup: 0.75, recover: 0.7, range: 120, shots: 3, proj: 'proj_drop', pspeed: 78, cd: 2.2 },
    moth:     { name: '불나방', hp: 3, speed: 48, r: 4, ai: 'orbiter', fly: true, windup: 0.65, recover: 0.4, range: 90, proj: 'proj_ember', pspeed: 95, cd: 2.4, light: [1.0, 0.55, 0.25] },
    golem:    { name: '밀랍 골렘', hp: 13, speed: 24, r: 8, ai: 'brute', windup: 0.95, recover: 0.9, range: 34, slamR: 34, cd: 2.0, light: [1.0, 0.7, 0.35] },
    shade:    { name: '잉크 그림자', hp: 7, speed: 52, r: 6, ai: 'blinker', windup: 0.6, recover: 0.6, range: 28, arcR: 30, cd: 1.8, light: [0.4, 0.7, 1.0] },
    sentinel: { name: '책 파수꾼', hp: 10, speed: 20, r: 7, ai: 'beamer', fly: true, windup: 1.05, recover: 0.8, range: 200, beamLen: 220, beamW: 4, cd: 2.6, light: [1.0, 0.8, 0.35] },
    shroom:   { name: '버섯돌이', hp: 6, speed: 30, r: 6, ai: 'spitter', windup: 0.8, recover: 0.8, range: 105, shots: 4, proj: 'proj_spore', pspeed: 66, cd: 2.4 },
    tickmouse:{ name: '태엽 생쥐', hp: 6, speed: 66, r: 6, ai: 'lunger', windup: 0.5, recover: 0.75, range: 58, lunge: 280, lungeT: 0.2, cd: 1.5, chain: 1 }, // lunges twice in a row
    // minibosses (mini: true => health bar, stagger resistance, fixed hp, 15 dream shards)
    ratking:    { name: '쥐 두목', mini: true, hp: 70, speed: 44, r: 11, ai: 'ratking', windup: 0.85, recover: 0.9, slamR: 44, cd: 0.8 },
    mole:       { name: '두더지 대왕', mini: true, hp: 115, speed: 34, r: 12, ai: 'mole', windup: 0.8, recover: 1.2, slamR: 34, cd: 0.7 },
    candelabra: { name: '촛대 거인', mini: true, hp: 165, speed: 26, r: 11, ai: 'candelabra', windup: 0.9, recover: 0.8, cd: 0.8, light: [1.0, 0.7, 0.35] },
    cuckoo:     { name: '태엽 뻐꾸기', mini: true, hp: 220, speed: 34, r: 12, ai: 'cuckoo', fly: true, windup: 1.0, recover: 0.8, cd: 0.8, light: [0.7, 0.9, 1.0] },
    boss:     { name: '노크턴', hp: 340, speed: 40, r: 14, ai: 'boss', fly: true, windup: 0.9, recover: 0.6, range: 999, cd: 1.0, light: [1.0, 0.92, 0.5] },
  };

  // Upgrades: each changes HOW an action is used, not just numbers.
  // cat: attack | dodge | ability | body;  rare picks show in elite/treasure rooms.
  WD.UPGRADES = [
    { id: 'longclaw', cat: 'attack', rare: false, max: 3, name: '긴 발톱', desc: '할퀴기 범위 +25%.' },
    { id: 'sharp', cat: 'attack', rare: false, max: 5, name: '숫돌에 간 발톱', desc: '할퀴기 피해 +30%.' },
    { id: 'bleed', cat: 'attack', rare: false, max: 3, name: '할퀸 상처', desc: '적중한 적이 2초 동안 출혈(초당 1 피해).' },
    { id: 'spin', cat: 'attack', rare: true, max: 1, name: '꼬리 회오리', desc: '3연타 마지막 타격이 주위 360° 회전 공격이 된다.' },
    { id: 'yarn', cat: 'attack', rare: true, max: 3, name: '털실 뭉치', desc: '3연타 마지막 타격마다 관통하는 털실 탄을 쏜다.' },
    { id: 'finisher', cat: 'attack', rare: false, max: 3, name: '마무리 일격', desc: '3연타 마지막 타격 피해 +50%.' },
    { id: 'keen', cat: 'attack', rare: false, max: 3, name: '매서운 눈', desc: '할퀴기가 12% 확률로 2배 피해.' },
    { id: 'reflex', cat: 'dodge', rare: false, max: 2, name: '재빠른 뒷발', desc: '구르기 충전 속도 +35%.' },
    { id: 'fluff', cat: 'dodge', rare: false, max: 2, name: '부푼 털', desc: '맞은 뒤 무적 시간 +0.4초.' },
    { id: 'twinroll', cat: 'dodge', rare: false, max: 1, name: '두 번 구르기', desc: '구르기 충전 +1.' },
    { id: 'catnip', cat: 'dodge', rare: false, max: 1, name: '개박하 구름', desc: '구른 자리에 적을 50% 느리게 하는 구름이 남는다.' },
    { id: 'pounce', cat: 'dodge', rare: true, max: 1, name: '덮치기', desc: '구르기 직후 0.4초 안에 할퀴면 앞으로 도약하며 2배 피해.' },
    { id: 'afterimage', cat: 'dodge', rare: true, max: 1, name: '잔상 발톱', desc: '구르기 경로에 잔상이 남아 0.35초 뒤 폭발(2 피해).' },
    { id: 'perfect', cat: 'dodge', rare: true, max: 1, name: '아슬아슬', desc: '공격을 구르기로 흘리면 수염 파동 쿨다운 -4초, 1.5초간 피해 2배.' },
    { id: 'shock', cat: 'ability', rare: true, max: 3, name: '정전기 수염', desc: '수염 파동이 범위 안 적에게 3 피해를 준다.' },
    { id: 'widesense', cat: 'ability', rare: false, max: 2, name: '넓은 감각', desc: '수염 파동 범위 +35%, 쿨다운 -1.5초.' },
    { id: 'startle', cat: 'ability', rare: false, max: 1, name: '깜짝 할퀴기', desc: '기절한 적이 받는 피해 +75%.' },
    { id: 'purr', cat: 'ability', rare: true, max: 1, name: '골골송', desc: '수염 파동으로 공격을 끊어내면 체력 1 회복(파동당 1회).' },
    { id: 'hunt', cat: 'ability', rare: false, max: 1, name: '사냥 본능', desc: '수염 파동 후 3초간 이동·공격 속도 +35%.' },
    { id: 'heart', cat: 'body', rare: false, max: 5, name: '정어리 통조림', desc: '최대 체력 +1, 체력 1 회복.' },
    { id: 'swift', cat: 'body', rare: false, max: 3, name: '가벼운 발', desc: '이동 속도 +12%.' },
    { id: 'magpie', cat: 'body', rare: false, max: 2, name: '반짝이 사냥꾼', desc: '꿈조각을 25% 더 얻고 더 멀리서 끌어온다.' },
    { id: 'ninth', cat: 'body', rare: true, max: 1, name: '아홉째 목숨', desc: '한 번, 쓰러질 때 체력 3으로 일어난다.' },
  ];
  // Legendary dream shards: one of each per run. Never in ordinary rewards; see game.legendFor().
  WD.LEGENDS = [
    { id: 'moonchime', cat: 'attack', name: '달방울 조각', desc: '3연타 마지막 타격이 방울 소리를 울려 주변 적을 잠깐 기절시킨다.' },
    { id: 'endless', cat: 'attack', name: '끝없는 털실', desc: '할퀼 때마다 털실 탄이 나가고 벽에 한 번 튕긴다.' },
    { id: 'shadowcat', cat: 'dodge', name: '그림자 고양이', desc: '구른 자리에 분신이 남아 2초 동안 가까운 적을 할퀸다.' },
    { id: 'ghoststep', cat: 'dodge', name: '유령 발걸음', desc: '구르기로 적을 통과하면 피해 3을 주고 구르기가 바로 충전된다.' },
    { id: 'thunder', cat: 'ability', name: '천둥 수염', desc: '수염 파동이 적 사이를 튀는 번개가 된다(최대 6번, 피해 5).' },
    { id: 'dreameater', cat: 'body', name: '꿈 먹는 고양이', desc: '꿈조각을 20개 모을 때마다 체력 1 회복.' },
  ].map(u => Object.assign(u, { max: 1, legend: true, rare: true }));
  WD.ECON = { drop: 1, dropChance: 0.6, priceGrowth: 0.3, elite: 5, mini: 15, secret: 12, roomBundle: 4, choiceChance: 0.4, // later combat rooms: 40% upgrade choice, else a shard bundle
    price: { common: 20, rare: 38, heal: 14, legend: 75 }, legendMini: 0.25, legendSecret: 0.5, legendShop: 0.35 };
  WD.UPG = Object.fromEntries(WD.UPGRADES.concat(WD.LEGENDS).map(u => [u.id, u]));
  WD.CAT_LABEL = { attack: '공격', dodge: '회피', ability: '수염', body: '몸' };
  WD.CAT_COLOR = { attack: '#ff8a7a', dodge: '#8ad8ff', ability: '#b8ff8a', body: '#f0c14e' };

  WD.ROLE_LABEL = { start: '시작', combat: '전투', elite: '정예', treasure: '보물', heal: '회복', exit: '출구', boss: '보스', shop: '상점', secret: '비밀' };
  WD.ROLE_COLOR = { start: [0.9, 0.9, 0.9], combat: [0.6, 0.6, 0.7], elite: [1, 0.45, 0.3], treasure: [1, 0.85, 0.3], heal: [0.5, 1, 0.6], exit: [0.6, 0.8, 1], boss: [0.9, 0.4, 1], shop: [0.85, 0.6, 1], secret: [1, 0.7, 0.95] };

  WD.STORY = {
    prologue: [
      '아흐레째 밤. 마을 지붕의 달방울이 울리지 않는다.',
      '밤이 끝나지 않기를 바란 올빼미 노크턴이 방울을 삼켜버렸다.',
      '잠든 고양이들은 깨어나지 못하고, 그 꿈은 땅 밑으로 가라앉아 미궁이 되었다.',
      '등불 길드의 막내 배달부 모루. 수염을 세우고, 저수조 뚜껑을 연다.',
    ],
    intro: [
      '달방울이 울리지 않은 지 아흐레째 밤.',
      '마을 고양이들은 잠들면 깨어나지 못하고, 꿈은 땅 밑으로 가라앉아 굳어 미궁이 되었다.',
      '등불 길드의 막내 배달부 모루는 수염을 세우고 저수조 뚜껑을 연다.',
    ],
    zone: [
      '이끼 저수조 — 마을의 물이 모이는 곳. 방울의 울림이 가장 먼저 가라앉은 곳이다.',
      '버섯 온실 — 저수조의 물을 먹고 자란 온실. 흙 밑에서 누군가 왕 노릇을 하고 있다.',
      '밀랍 등잔 공방 — 마을 등불을 만들던 공방. 꿈 속 밀랍이 스스로 걸어 다닌다.',
      '얼어붙은 시계탑 — 방울이 멎은 시각에 멈춰 선 탑. 태엽만 홀로 돌아간다.',
      '달빛 기록고 — 밤을 기록하는 서고. 그 맨 안쪽에서 깃털 소리가 난다.',
    ],
    epilogue: '모루의 긴 밤은 끝났다. 하지만 미궁은 오늘 밤에도 다시 짜인다.',
    boss: '"아침 따위 오지 않아도 돼. 밤은 조용하고, 아무도 날 쫓아내지 않으니까." — 노크턴',
    ending: [
      '모루가 달방울을 앞발로 툭, 쳤다.',
      '맑은 소리가 서고에서 시계탑, 공방, 온실을 지나 저수조까지 거슬러 올라간다.',
      '지붕 위로 새벽빛이 번지고, 마을 고양이들이 하나둘 눈을 뜬다.',
      '작아진 노크턴은 모루 옆에서 낮잠을 잔다. 밤은 다시 오겠지만, 이제 아침도 온다.',
    ],
  };
})(typeof window !== 'undefined' ? window : globalThis);
