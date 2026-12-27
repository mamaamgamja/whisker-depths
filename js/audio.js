// Procedural WebAudio: synthesized SFX + per-zone generative music (lookahead scheduler).
(function (root) {
  const WD = (root.WD = root.WD || {});
  class Audio {
    constructor() { this.ctx = null; this.muted = false; this.musicOn = true; this.zone = -1; this.nextT = 0; this.step = 0; this.mode = 'title'; }
    init() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain(); this.master.gain.value = 0.55; this.master.connect(this.ctx.destination);
      this.sfxG = this.ctx.createGain(); this.sfxG.gain.value = 0.8; this.sfxG.connect(this.master);
      this.musG = this.ctx.createGain(); this.musG.gain.value = 0.32; this.musG.connect(this.master);
      // tiny feedback delay for space
      this.dl = this.ctx.createDelay(); this.dl.delayTime.value = 0.27; const fb = this.ctx.createGain(); fb.gain.value = 0.32;
      const lp = this.ctx.createBiquadFilter(); lp.frequency.value = 1800;
      this.musG.connect(this.dl); this.dl.connect(lp); lp.connect(fb); fb.connect(this.dl); lp.connect(this.master);
      const n = this.ctx.sampleRate; this.noise = this.ctx.createBuffer(1, n, n); const d = this.noise.getChannelData(0);
      let s = 12345; for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) >>> 0; d[i] = (s / 2147483648) - 1; }
      this.timer = setInterval(() => this.sched(), 60);
    }
    setMuted(m) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : 0.55; }
    tone(f, t, dur, type, vol, slide, dest) {
      const c = this.ctx, o = c.createOscillator(), g = c.createGain();
      o.type = type || 'square'; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, slide), t + dur);
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(dest || this.sfxG); o.start(t); o.stop(t + dur + 0.02);
    }
    nz(t, dur, vol, freq, q, dest) {
      const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
      s.buffer = this.noise; f.type = 'bandpass'; f.frequency.value = freq || 1200; f.Q.value = q || 1;
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f); f.connect(g); g.connect(dest || this.sfxG); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
    }
    sfx(name) {
      if (!this.ctx || this.muted) return; const t = this.ctx.currentTime;
      switch (name) {
        case 'swipe': this.nz(t, 0.09, 0.35, 3200, 2); this.tone(900, t, 0.06, 'triangle', 0.08, 500); break;
        case 'swipe3': this.nz(t, 0.14, 0.4, 2200, 1.5); this.tone(500, t, 0.12, 'sawtooth', 0.07, 1200); break;
        case 'hit': this.nz(t, 0.08, 0.5, 900, 1); this.tone(180, t, 0.08, 'square', 0.12, 80); break;
        case 'kill': this.tone(660, t, 0.08, 'square', 0.08); this.tone(990, t + 0.06, 0.12, 'square', 0.07); this.nz(t, 0.2, 0.25, 600); break;
        case 'hurt': this.tone(300, t, 0.25, 'sawtooth', 0.18, 90); this.nz(t, 0.18, 0.4, 500); break;
        case 'roll': this.nz(t, 0.18, 0.25, 700, 0.8); break;
        case 'pulse': for (let i = 0; i < 4; i++) this.tone(1200 + i * 330, t + i * 0.03, 0.4, 'sine', 0.07, 2400 + i * 300); break;
        case 'parry': this.tone(1800, t, 0.25, 'triangle', 0.15, 900); this.tone(2700, t + 0.04, 0.3, 'sine', 0.1); break;
        case 'windup': this.tone(220, t, 0.25, 'triangle', 0.05, 330); break;
        case 'shoot': this.tone(700, t, 0.12, 'square', 0.05, 300); break;
        case 'slam': this.tone(90, t, 0.35, 'sine', 0.4, 40); this.nz(t, 0.3, 0.5, 300); break;
        case 'beam': this.tone(400, t, 0.5, 'sawtooth', 0.08, 1600); break;
        case 'trap': this.tone(1400, t, 0.05, 'square', 0.06); this.nz(t + 0.05, 0.15, 0.3, 2500); break;
        case 'sense': this.tone(2400, t, 0.08, 'sine', 0.05); this.tone(3200, t + 0.06, 0.1, 'sine', 0.04); break;
        case 'door': this.tone(120, t, 0.3, 'square', 0.1, 80); this.nz(t, 0.25, 0.3, 400); break;
        case 'pick': [523, 659, 784].forEach((f, i) => this.tone(f, t + i * 0.06, 0.18, 'triangle', 0.1)); break;
        case 'chest': [392, 523, 659, 1047].forEach((f, i) => this.tone(f, t + i * 0.08, 0.3, 'triangle', 0.1)); break;
        case 'heal': [440, 554, 659, 880].forEach((f, i) => this.tone(f, t + i * 0.07, 0.3, 'sine', 0.1)); break;
        case 'stairs': [659, 523, 392, 330].forEach((f, i) => this.tone(f, t + i * 0.1, 0.3, 'triangle', 0.09)); break;
        case 'death': [392, 370, 311, 233].forEach((f, i) => this.tone(f, t + i * 0.22, 0.4, 'triangle', 0.13)); break;
        case 'bossroar': this.tone(160, t, 0.9, 'sawtooth', 0.15, 60); this.nz(t, 0.9, 0.3, 400, 0.6); break;
        case 'bell': [1568, 2093, 2637, 3136].forEach((f, i) => this.tone(f, t + i * 0.005, 3.5, 'sine', 0.12)); this.tone(784, t, 4, 'sine', 0.15); break;
        case 'shard': this.tone(1318 + (this.step % 4) * 110, t, 0.07, 'triangle', 0.05, 1900); break;
        case 'sense2': this.tone(1318, t, 0.14, 'sine', 0.05); this.tone(1976, t + 0.09, 0.2, 'sine', 0.045); break;
        case 'crumble': this.nz(t, 0.5, 0.6, 260, 0.6); this.nz(t + 0.12, 0.35, 0.4, 700); [659, 880, 1175].forEach((f, i) => this.tone(f, t + 0.3 + i * 0.09, 0.3, 'triangle', 0.08)); break;
        case 'buy': this.tone(988, t, 0.07, 'square', 0.06); this.tone(1319, t + 0.07, 0.22, 'square', 0.06); break;
        case 'legend': [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => this.tone(f, t + i * 0.07, 0.7, 'sine', 0.09)); break;
        case 'chime': this.tone(1568, t, 0.6, 'sine', 0.08); this.tone(2349, t, 0.5, 'sine', 0.05); break;
        case 'bolt': this.nz(t, 0.16, 0.45, 3800, 0.8); this.tone(1600, t, 0.15, 'sawtooth', 0.07, 200); break;
        case 'dig': this.nz(t, 0.16, 0.3, 220, 0.8); this.tone(70, t, 0.14, 'triangle', 0.12, 50); break;
        case 'ui': this.tone(880, t, 0.05, 'square', 0.04); break;
      }
    }
    setMusic(mode, zone) { this.mode = mode; this.zone = zone; }
    sched() {
      if (!this.ctx || !this.musicOn) return;
      const c = this.ctx; if (this.nextT < c.currentTime) this.nextT = c.currentTime + 0.05;
      const Z = WD.ZONES[Math.max(0, this.zone)] || WD.ZONES[0];
      const boss = this.mode === 'boss', title = this.mode === 'title', end = this.mode === 'end';
      const tempo = boss ? 132 : title ? 70 : end ? 80 : Z.music.tempo;
      const sp = 60 / tempo / 2; const sc = end ? [0, 4, 7, 9, 11] : Z.music.scale; const rootN = title || end ? 52 : Z.music.root;
      const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
      while (this.nextT < c.currentTime + 0.25) {
        const s = this.step++, t = this.nextT;
        if (this.mode !== 'silent') {
          const bar = Math.floor(s / 16) % 4; const prog = [0, 3, 4, 2][bar]; // degrees
          if (s % 16 === 0) { // pad
            const f = mtof(rootN - 12 + sc[prog % sc.length]);
            this.tone(f, t, sp * 15, 'triangle', 0.09, null, this.musG); this.tone(f * 1.5, t, sp * 15, 'sine', 0.05, null, this.musG);
          }
          const h = (s * 7 + bar * 3) % 11;
          if (h < (boss ? 8 : 5)) {
            const deg = (prog + [0, 2, 4, 1, 3, 5, 2, 4][s % 8]) % sc.length; const oct = Math.floor((prog + [0, 2, 4, 1, 3, 5, 2, 4][s % 8]) / sc.length);
            this.tone(mtof(rootN + sc[deg] + 12 * oct + (boss ? 0 : 12)), t, sp * 1.6, boss ? 'square' : 'triangle', boss ? 0.035 : 0.045, null, this.musG);
          }
          if (boss && s % 4 === 0) this.nz(t, 0.08, 0.18, 120, 0.7, this.musG);
          if (boss && s % 8 === 4) this.nz(t, 0.06, 0.12, 2500, 1, this.musG);
          if (!boss && !title && s % 8 === 0) this.tone(mtof(rootN - 24 + sc[prog % sc.length]), t, sp * 2, 'sine', 0.08, null, this.musG);
        }
        this.nextT += sp;
      }
    }
  }
  WD.Audio = new Audio();
})(typeof window !== 'undefined' ? window : globalThis);
