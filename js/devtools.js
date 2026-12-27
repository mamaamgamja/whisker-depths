// Developer panel (F3 / `): perf (frame ms, draw calls), seed + regenerate, graph/hitbox/light views,
// animation state readout, dungeon validation, cheats for QA. Not needed to play.
(function (root) {
  const WD = (root.WD = root.WD || {});
  class Dev {
    constructor(game) {
      this.g = game; this.el = document.getElementById('dev'); this.open = false;
      this.fps = 0; this.frameMs = 0; this.updMs = 0; this.renMs = 0; this.acc = []; this.lastText = 0;
      this.build();
    }
    toggle() { this.open = !this.open; this.el.classList.toggle('hidden', !this.open); }
    build() {
      const views = ['최종', '알베도', '노멀', '조명', '발광'];
      this.el.innerHTML = `
        <h4>성능</h4><pre id="dv-perf"></pre>
        <h4>시드 / 던전</h4>
        <input id="dv-seed" size="12"> <select id="dv-zone">${WD.ZONES.map((z, i) => `<option value=${i}>${i + 1}. ${z.name}</option>`).join('')}</select>
        <button id="dv-gen">생성</button><button id="dv-val">검증</button><pre id="dv-val-out"></pre>
        <h4>보기</h4>
        <select id="dv-view">${views.map((v, i) => `<option value=${i}>${v}</option>`).join('')}</select>
        <label><input type=checkbox id="dv-graph">방 그래프</label><label><input type=checkbox id="dv-hit">판정</label>
        <label><input type=checkbox id="dv-traps">숨은 함정</label><label><input type=checkbox id="dv-anim">애니 상태</label>
        <h4>치트 (검수용)</h4>
        <label><input type=checkbox id="dv-god">무적</label><label><input type=checkbox id="dv-onehit">일격</label><br>
        <button id="dv-kill">방 적 처치</button><button id="dv-exit">출구/보스로</button><button id="dv-heal">회복</button><button id="dv-shop">상점으로</button><button id="dv-secret">비밀벽으로</button><button id="dv-shards">꿈조각 +50</button>
        <br><select id="dv-up">${WD.UPGRADES.concat(WD.LEGENDS).map(u => `<option value="${u.id}">${u.name}</option>`).join('')}</select><button id="dv-give">강화 주기</button>
        <h4>상태</h4><pre id="dv-state"></pre>`;
      const $ = id => document.getElementById(id);
      $('dv-view').onchange = e => this.g.R.mode = +e.target.value;
      $('dv-graph').onchange = e => this.g.dev.graph = e.target.checked;
      $('dv-hit').onchange = e => this.g.dev.hitbox = e.target.checked;
      $('dv-traps').onchange = e => this.g.dev.showTraps = e.target.checked;
      $('dv-anim').onchange = e => this.g.dev.anim = e.target.checked;
      $('dv-god').onchange = e => this.g.dev.god = e.target.checked;
      $('dv-onehit').onchange = e => this.g.dev.oneHit = e.target.checked;
      $('dv-gen').onclick = () => { const s = $('dv-seed').value.trim() || this.g.seedStr; const z = +$('dv-zone').value; this.g.devStart(s, z); };
      $('dv-val').onclick = () => this.validate();
      $('dv-kill').onclick = () => this.g.entities.forEach(e => { if (!e.dead && e.def.ai !== 'boss') this.g.killEnemy(e); else if (!e.dead) { e.hp = 1; this.g.damageEnemy(e, 5, 0, 0); } });
      $('dv-exit').onclick = () => this.g.devTeleportExit();
      $('dv-heal').onclick = () => { const p = this.g.player; p.hp = p.maxHp; this.g.ui.updateHud(); };
      $('dv-shop').onclick = () => this.g.devTeleportRole('shop');
      $('dv-secret').onclick = () => { const s = this.g.secret, r = s && this.g.Z.rooms[s.host]; if (!r) return; const p = this.g.player, dx = Math.sign(r.cx * 16 - s.x), dy = Math.sign(r.cy * 16 - s.y), side = s.cells[0][1] === s.cells[1][1]; p.x = p.px = s.x + (side ? 0 : dx * 28); p.y = p.py = s.y + (side ? dy * 28 : 0); this.g.camX = p.x; this.g.camY = p.y; };
      $('dv-shards').onclick = () => { this.g.player.shards += 50; };
      $('dv-give').onclick = () => { const u = WD.UPG[$('dv-up').value]; this.g.applyUpgrade(u); };
      this.el.addEventListener('keydown', e => e.stopPropagation());
    }
    validate() {
      const g = this.g, Z = g.Z; if (!Z) return;
      const rep = WD.Dungeon.validate(Z);
      const roles = {}; Z.rooms.forEach(r => roles[r.role] = (roles[r.role] || 0) + 1);
      document.getElementById('dv-val-out').textContent =
        `ok=${rep.ok} 필수경로=${rep.requiredReachable} 모든방=${rep.everyRoomReachable}\n도달 ${rep.reachableFloor}/${rep.totalWalkable} 시도 ${Z.attempts}\n` +
        Object.entries(roles).map(([k, v]) => `${WD.ROLE_LABEL[k]}:${v}`).join(' ') + `\n간선 main ${Z.edges.filter(e => e.kind === 'main').length} branch ${Z.edges.filter(e => e.kind === 'branch').length} shortcut ${Z.edges.filter(e => e.kind === 'shortcut').length} 비밀방 ${Z.secretWall ? '있음' : '없음'}`;
    }
    frame(dtMs, updMs, renMs) {
      this.acc.push(dtMs); if (this.acc.length > 60) this.acc.shift();
      this.updMs = this.updMs * 0.9 + updMs * 0.1; this.renMs = this.renMs * 0.9 + renMs * 0.1;
      const now = performance.now(); if (!this.open || now - this.lastText < 250) return; this.lastText = now;
      const avg = this.acc.reduce((a, b) => a + b, 0) / this.acc.length, R = this.g.R, g = this.g;
      document.getElementById('dv-perf').textContent =
        `FPS ${(1000 / avg).toFixed(0)}  frame ${avg.toFixed(2)}ms\nupdate ${this.updMs.toFixed(2)}ms render(cpu) ${this.renMs.toFixed(2)}ms\n드로우콜 ${R.drawCalls}  스프라이트 ${R.spriteCount}  광원 ${R.lightCount}\n개체 ${g.entities ? g.entities.length : 0} 탄 ${g.projs ? g.projs.length : 0} 입자 ${g.parts ? g.parts.length : 0}\n생성 ${g.genMs ? g.genMs.toFixed(1) : '-'}ms  float광원 ${R.floatLight}  배율 ${R.scale}x`;
      const p = g.player;
      if (p && g.Z) {
        const near = (g.entities || []).filter(e => !e.dead).slice(0, 6).map(e => `${e.type}${e.elite ? '*' : ''} ${e.state} hp${Math.ceil(e.hp)} t${e.t.toFixed(2)}`).join('\n');
        document.getElementById('dv-state').textContent = `state ${g.state}  zone ${g.zoneIndex} room ${g.curRoom}\nmoru anim=${p.anim} hp ${p.hp}/${p.maxHp}\npos ${p.x.toFixed(0)},${p.y.toFixed(0)} roll ${p.roll.charges} pulse ${Math.max(0, p.pulse.cd).toFixed(1)}\n${near}`;
      }
    }
  }
  WD.Dev = Dev;
})(typeof window !== 'undefined' ? window : globalThis);
