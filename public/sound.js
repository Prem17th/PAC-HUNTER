(() => {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let ctx = null;
  let masterOut = null;
  let wakaStep = 0;
  let nextHeartbeatAt = 0;
  let warmedUp = false;
  const savedVol = Number(localStorage.getItem('pacHunterVolume'));
  let volume = Number.isFinite(savedVol) ? Math.max(0, Math.min(100, savedVol)) : 80;

  function ensureCtx() {
    if (!ctx && AudioCtx) {
      try {
        ctx = new AudioCtx({ latencyHint: 'interactive' });
      } catch {
        ctx = new AudioCtx();
      }
      masterOut = ctx.createGain();
      masterOut.gain.value = (volume / 100) * 0.75;
      masterOut.connect(ctx.destination);
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function unlock() {
    const ac = ensureCtx();
    if (ac && !warmedUp) {
      warmedUp = true;
      // 1-sample silent pulse wakes up mobile audio hardware
      const buf = ac.createBuffer(1, 1, ac.sampleRate);
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.connect(masterOut);
      src.start(ac.currentTime);
    }
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => {
    window.addEventListener(ev, unlock, { passive: true });
  });

  function tone(type, f1, f2, durSec, vol = 0.14, delaySec = 0) {
    const ac = ensureCtx();
    if (!ac || !masterOut) return;
    const t0 = ac.currentTime + delaySec;
    const attackEnd = t0 + Math.min(0.002, durSec * 0.25);
    const end = t0 + durSec;

    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f1, t0);
    if (f2 !== f1) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), end);
    }

    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(vol, attackEnd);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(gain);
    gain.connect(masterOut);
    osc.start(t0);
    osc.stop(end + 0.01);
  }

  function noiseBurst(durSec, vol = 0.12) {
    const ac = ensureCtx();
    if (!ac || !masterOut) return;
    const len = Math.floor(ac.sampleRate * durSec);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    const src = ac.createBufferSource();
    src.buffer = buf;
    const filter = ac.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1400;

    const gain = ac.createGain();
    const t0 = ac.currentTime;
    const end = t0 + durSec;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(masterOut);
    src.start(t0);
    src.stop(end + 0.01);
  }

  window.SFX = {
    getVolume: () => volume,
    setVolume(level) {
      volume = Math.max(0, Math.min(100, Math.round(level)));
      localStorage.setItem('pacHunterVolume', String(volume));
      if (masterOut && ctx) {
        masterOut.gain.setValueAtTime((volume / 100) * 0.75, ctx.currentTime);
      }
    },
    click() {
      tone('square', 600, 900, 0.045, 0.1);
    },
    chime() {
      tone('square', 523, 523, 0.09, 0.11, 0);
      tone('square', 784, 784, 0.09, 0.11, 0.09);
    },
    matchStart() {
      const notes = [261.6, 329.6, 392.0, 523.3, 392.0, 523.3];
      notes.forEach((f, i) => tone('square', f, f, 0.16, 0.12, i * 0.18));
    },
    eatPellet() {
      const ac = ensureCtx();
      if (ac && ac.state === 'suspended') {
        ac.resume().catch(() => {});
      }
      if (wakaStep === 0) {
        tone('triangle', 260, 390, 0.065, 0.16);
      } else {
        tone('triangle', 390, 240, 0.065, 0.16);
      }
      wakaStep = 1 - wakaStep;
    },
    pellet() {
      this.eatPellet();
    },
    tickHeartbeat(dist) {
      const now = performance.now();
      if (now < nextHeartbeatAt) return;
      const t = Math.max(0, Math.min(1, (dist - 2.5) / (7 - 2.5)));
      const interval = 260 + t * (850 - 260);
      nextHeartbeatAt = now + interval;
      tone('triangle', 95, 75, 0.06, 0.24, 0);
      tone('triangle', 70, 55, 0.08, 0.2, 0.09);
    },
    dash() {
      tone('sawtooth', 220, 980, 0.22, 0.13);
      noiseBurst(0.18, 0.1);
    },
    dashLocked() {
      tone('square', 130, 110, 0.11, 0.12);
    },
    error() {
      tone('square', 160, 110, 0.14, 0.13);
    },
    runnerEaten() {
      const ac = ensureCtx();
      if (!ac || !masterOut) return;
      const t0 = ac.currentTime;
      const dur = 0.55;
      const end = t0 + dur;
      const osc = ac.createOscillator();
      const lfo = ac.createOscillator();
      const lfoGain = ac.createGain();
      const gain = ac.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(750, t0);
      osc.frequency.exponentialRampToValueAtTime(110, end);

      lfo.frequency.value = 18;
      lfoGain.gain.value = 35;
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.16, t0 + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);

      osc.connect(gain);
      gain.connect(masterOut);
      osc.start(t0);
      lfo.start(t0);
      osc.stop(end + 0.01);
      lfo.stop(end + 0.01);
    },
    clockTick() {
      tone('sine', 880, 660, 0.055, 0.18);
    },
    sonarOpen() {
      tone('sine', 320, 960, 0.38, 0.15, 0);
      tone('triangle', 960, 960, 0.18, 0.08, 0.22);
    },
    sonarClose() {
      tone('sine', 640, 240, 0.35, 0.12, 0);
    },
    shoot() {
      tone('square', 920, 280, 0.075, 0.11);
    },
    hit() {
      tone('triangle', 160, 60, 0.09, 0.18);
      noiseBurst(0.05, 0.08);
    },
    gameOver(winner) {
      if (winner === 'runners') {
        const notes = [392.0, 523.3, 659.3, 784.0, 659.3, 784.0];
        notes.forEach((f, i) => tone('square', f, f, 0.14, 0.12, i * 0.14));
      } else {
        const notes = [146.8, 138.6, 130.8, 123.5];
        notes.forEach((f, i) => tone('sawtooth', f, f * 0.96, 0.24, 0.13, i * 0.22));
      }
    },
  };
})();
