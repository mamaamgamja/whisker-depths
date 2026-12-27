// DOM UI: title, zone cards, reward cards, pause, death, victory, toasts, text HUD.
(function (root) {
  const WD = (root.WD = root.WD || {});
  const $ = id => document.getElementById(id);
  const show = (id, on) => $(id).classList.toggle('hidden', !on);

  class UI {
    constructor(game) {
      this.g = game; this.choiceCb = null; this.choiceN = 0;
      $('title-story').innerHTML = WD.STORY.intro.join('<br>');
      $('btn-start').onclick = () => this.start();
      $('btn-howto').onclick = () => { this.howtoFrom = 'title'; show('title', false); show('howto', true); };
      $('btn-pause-howto').onclick = () => { this.howtoFrom = 'pause'; show('pause', false); show('howto', true); };
      document.querySelector('#howto .back').onclick = () => { show('howto', false); show(this.howtoFrom || 'title', true); };
      $('btn-resume').onclick = () => this.resume();
      $('btn-restart-same').onclick = () => this.restart(this.g.seedStr);
      $('btn-mute').onclick = () => { WD.Audio.setMuted(!WD.Audio.muted); $('btn-mute').textContent = WD.Audio.muted ? '소리 켜기' : '소리 끄기'; };
      $('btn-to-title').onclick = () => this.toTitle();
      document.querySelectorAll('.to-title').forEach(b => b.onclick = () => this.toTitle());
      $('btn-retry-same').onclick = () => this.restart(this.g.seedStr);
      $('btn-retry-new').onclick = () => this.restart(UI.randomSeed());
      $('btn-victory-again').onclick = () => this.restart(UI.randomSeed());
      $('seed-in').addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') this.start(); });
    }
    static randomSeed() {
      const A = ['moss', 'wax', 'moon', 'tabby', 'purr', 'ink', 'owl', 'bell', 'yarn', 'milk', 'claw', 'dusk'];
      const n = (Date.now() ^ (performance.now() * 1000)) >>> 0; return A[n % A.length] + '-' + ((n >>> 4) % 10000);
    }
    titleScreen() {
      ['hud', 'choice', 'pause', 'death', 'victory', 'zonecard', 'howto'].forEach(s => show(s, false)); show('title', true);
      const seed = UI.randomSeed(); $('seed-in').value = '';
      $('seed-in').placeholder = seed; this.g.titleSeed = seed;
      this.g.seedStr = seed; this.g.seed = WD.seedFromString(seed); this.g.player = null;
      this.g.loadZoneForTitle();
      this.g.state = 'title'; WD.Audio.setMusic('title', 0);
    }
    start() {
      WD.Audio.init(); WD.Audio.sfx('ui');
      const s = $('seed-in').value.trim() || this.g.titleSeed;
      show('title', false);
      this.g.state = 'prologue'; // title -> short cutscene -> run (retries skip it)
      WD.Prologue.play(() => this.restart(s));
    }
    restart(seed) {
      WD.Audio.init();
      ['choice', 'pause', 'death', 'victory', 'howto', 'title'].forEach(s => show(s, false));
      show('hud', true); this.g.newRun(seed); this.updateHud();
    }
    toTitle() { this.titleScreen(); }
    pause() {
      if (this.g.state !== 'play') return;
      this.g.state = 'pause'; show('pause', true);
      $('pause-seed').innerHTML = `시드: <b>${esc(this.g.seedStr)}</b> · ${WD.ZONES[this.g.zoneIndex].name} · 처치 ${this.g.stats.kills} · 정리한 방 ${this.g.stats.rooms}`;
      $('pause-ups').innerHTML = this.upChips() || '<span class="hint">아직 강화가 없다</span>';
      WD.Audio.sfx('ui'); $('btn-resume').focus();
    }
    resume() { if (this.g.state !== 'pause') return; show('pause', false); this.g.state = 'play'; }
    upChips() {
      const p = this.g.player; if (!p) return '';
      return Object.entries(p.up).filter(([, v]) => v > 0).map(([id, v]) => { const u = WD.UPG[id]; if (!u) return ''; const c = WD.CAT_COLOR[u.cat];
        return `<span class="chip${u.legend ? ' legend' : ''}" style="border-color:${c};color:${c}" title="${esc(u.desc)}">${esc(u.name)}${v > 1 ? ' ×' + v : ''}</span>`; }).join('');
    }
    updateHud() {
      const g = this.g; if (!g.player || !g.Z) return;
      $('hud-zone').textContent = `${g.zoneIndex + 1}구역 · ${WD.ZONES[g.zoneIndex].name}   ·   시드 ${g.seedStr}`;
      const r = g.curRoom >= 0 ? g.Z.rooms[g.curRoom] : null;
      $('hud-room').textContent = r ? `${WD.ROLE_LABEL[r.role]} 방${g.rooms[g.curRoom].cleared ? '' : g.rooms[g.curRoom].active ? ' — 전투 중' : ''}` : '통로';
      $('hud-ups').innerHTML = this.upChips();
      const b = g.boss; $('boss-name').textContent = b && !b.dead ? b.def.name : '';
      const R = g.R, vr = R.viewRect; // sit just above the pixel health bar at any window size
      if (vr) $('boss-name').style.bottom = (innerHeight - (vr[1] + (R.VH - 16) * R.scale) / (devicePixelRatio || 1)) + 'px';
    }
    toast(s) {
      const d = document.createElement('div'); d.className = 'toast'; d.textContent = s; $('toasts').appendChild(d);
      while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
      setTimeout(() => d.remove(), 2300);
    }
    zoneCard(z, cb) {
      $('zc-num').textContent = `구역 ${z + 1} / ${WD.ZONES.length}`; $('zc-name').textContent = WD.ZONES[z].name; $('zc-story').textContent = WD.STORY.zone[z];
      show('zonecard', true); this.updateHud();
      clearTimeout(this.zcT); this.zcT = setTimeout(() => { show('zonecard', false); cb && cb(); if (!document.hasFocus()) this.pause(); }, 2600);
    }
    fade(mid) {
      $('fade').classList.add('on');
      setTimeout(() => { mid && mid(); setTimeout(() => $('fade').classList.remove('on'), 80); }, 550);
    }
    bossIntro() { this.toast('노크턴'); setTimeout(() => this.toast(WD.STORY.boss), 400); }
    showChoices(title, opts, cb) {
      $('choice-title').textContent = title;
      const cards = $('cards'); cards.innerHTML = '';
      opts.forEach((o, i) => {
        const c = document.createElement('button'); c.className = 'card' + (o.legend ? ' legend' : ''); const col = WD.CAT_COLOR[o.cat] || '#fff';
        c.style.borderColor = col;
        c.innerHTML = `<span class="num">${i + 1}</span><span class="cat" style="color:${col}">${WD.CAT_LABEL[o.cat] || ''}${o.max ? ` · ${o.lvl}/${o.max}` : ''}</span><span class="ttl">${esc(o.title)}</span><span class="dsc">${esc(o.desc)}</span>${o.legend ? '<span class="legend-tag">✦ 전설</span>' : o.rare ? '<span class="rare">★ 희귀</span>' : ''}`;
        c.onclick = () => this.pick(i);
        cards.appendChild(c);
      });
      this.choiceCb = cb; this.choiceN = opts.length; this.choiceAt = performance.now(); show('choice', true);
      setTimeout(() => cards.firstChild && cards.firstChild.focus(), 30);
    }
    pick(i) {
      if (!this.choiceCb || i < 0 || i >= this.choiceN) return;
      if (performance.now() - this.choiceAt < 350) return; // guard against carry-over attack clicks
      const cb = this.choiceCb; this.choiceCb = null; show('choice', false); cb(i); this.updateHud();
    }
    showDeath() {
      const g = this.g; show('death', true);
      $('death-stats').innerHTML = `시드 <b>${esc(g.seedStr)}</b><br>도달: ${g.zoneIndex + 1}구역 · ${WD.ZONES[g.zoneIndex].name}<br>정리한 방 ${g.stats.rooms} · 처치 ${g.stats.kills} · ${fmtTime(g.stats.time)}`;
      $('btn-retry-same').focus();
    }
    endingCutscene() {
      ['hud', 'title', 'choice', 'pause', 'death', 'zonecard', 'howto'].forEach(id => show(id, false));
      WD.Prologue.ending(() => this.showVictory());
    }
    showVictory() {
      const g = this.g; g.state = 'victory'; show('victory', true); show('hud', false);
      $('ending-text').innerHTML = `<p>${esc(WD.STORY.epilogue)}</p>`;
      $('victory-stats').innerHTML = `시드 <b>${esc(g.seedStr)}</b> · 처치 ${g.stats.kills} · 정리한 방 ${g.stats.rooms} · ${fmtTime(g.stats.time)}<br>강화: ${Object.keys(g.player.up).filter(k => g.player.up[k] > 0).map(k => WD.UPG[k] ? WD.UPG[k].name : '').join(', ') || '없음'}`;
    }
    key(e) {
      const g = this.g, k = e.code;
      if (g.state === 'title' && !$('title').classList.contains('hidden') && (k === 'Enter' || k === 'NumpadEnter')) { this.start(); return true; }
      if (g.state === 'reward' && this.choiceCb) { const n = { Digit1: 0, Digit2: 1, Digit3: 2, Numpad1: 0, Numpad2: 1, Numpad3: 2 }[k]; if (n != null) { this.pick(n); return true; } }
      if (k === 'Escape' || k === 'KeyP') { if (g.state === 'play') { this.pause(); return true; } if (g.state === 'pause') { this.resume(); return true; } }
      if (g.state === 'dying' && !$('death').classList.contains('hidden')) { if (k === 'KeyR') { this.restart(g.seedStr); return true; } if (k === 'KeyN') { this.restart(UI.randomSeed()); return true; } }
      return false;
    }
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function fmtTime(t) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}분 ${s}초`; }
  WD.UI = UI;
})(typeof window !== 'undefined' ? window : globalThis);
