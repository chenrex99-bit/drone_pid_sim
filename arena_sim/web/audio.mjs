/**
 * audio.mjs — 零外部音檔 Web Audio 程序化遊戲音效引擎
 * 預設關閉持續馬達聲（僅播按鈕音、倒數哨音、撞擊聲與進球歡呼），可於 Setting 自由切換。
 */

const AUDIO_STORAGE_KEY = "arena_sim_v2_audio";

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.motorOsc = null;
    this.motorGain = null;
    this._lastImpactMs = 0;

    const saved = this._loadPrefs();
    this.muted = saved.muted;
    this.volume = saved.volume;
    this.motorAudioEnabled = saved.motorAudioEnabled;
  }

  _loadPrefs() {
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
        if (raw) {
          const p = JSON.parse(raw);
          return {
            muted: Boolean(p.muted ?? false),
            volume: Math.max(0, Math.min(1, Number(p.volume ?? 0.65))),
            motorAudioEnabled: Boolean(p.motorAudioEnabled ?? false),
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return { muted: false, volume: 0.65, motorAudioEnabled: false };
  }

  _savePrefs() {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          AUDIO_STORAGE_KEY,
          JSON.stringify({
            muted: this.muted,
            volume: this.volume,
            motorAudioEnabled: this.motorAudioEnabled,
          })
        );
      }
    } catch {
      // ignore storage errors
    }
  }

  unlock() {
    if (typeof window === "undefined") return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return true;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
    if (this.muted) this._silenceMotor();
    this._savePrefs();
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol) || 0));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
    this._savePrefs();
  }

  setMotorAudioEnabled(enabled) {
    this.motorAudioEnabled = Boolean(enabled);
    if (!this.motorAudioEnabled) this._silenceMotor();
    this._savePrefs();
  }

  _silenceMotor() {
    if (this.motorGain && this.ctx) {
      this.motorGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  _canPlay() {
    return Boolean(!this.muted && this.ctx && this.masterGain && this.ctx.state === "running");
  }

  playClick() {
    if (!this.unlock() || !this._canPlay()) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(780, t + 0.045);
    g.gain.setValueAtTime(0.14, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  playConfirm() {
    if (!this.unlock() || !this._canPlay()) return;
    const t = this.ctx.currentTime;
    for (const [offset, freq] of [[0, 523.25], [0.065, 659.25]]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t + offset);
      g.gain.setValueAtTime(0.18, t + offset);
      g.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.14);
      osc.connect(g).connect(this.masterGain);
      osc.start(t + offset);
      osc.stop(t + offset + 0.15);
    }
  }

  playCountdownBeep(isGo = false) {
    if (!this.unlock() || !this._canPlay()) return;
    const t = this.ctx.currentTime;
    if (!isGo) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, t);
      g.gain.setValueAtTime(0.24, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.15);
      return;
    }

    // 哨音起飛（雙高頻微顫音）
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc1.type = "sine";
    osc2.type = "triangle";
    osc1.frequency.setValueAtTime(2450, t);
    osc2.frequency.setValueAtTime(2515, t);
    g.gain.setValueAtTime(0.01, t);
    g.gain.linearRampToValueAtTime(0.2, t + 0.03);
    g.gain.setValueAtTime(0.18, t + 0.28);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.44);
    osc1.connect(g);
    osc2.connect(g);
    g.connect(this.masterGain);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.45);
    osc2.stop(t + 0.45);
  }

  playCollision(type = "drone", relSpeed = 2.0) {
    if (!this._canPlay()) return;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (nowMs - this._lastImpactMs < 60) return;
    this._lastImpactMs = nowMs;

    const t = this.ctx.currentTime;
    const norm = Math.max(0.2, Math.min(1.0, (relSpeed || 1.5) / 5.5));
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();

    if (type === "goal_rim" || type === "goal_post") {
      // 球門金屬清脆噹聲
      osc.type = "triangle";
      osc.frequency.setValueAtTime(980, t);
      osc.frequency.exponentialRampToValueAtTime(420, t + 0.16);
      g.gain.setValueAtTime(0.26 * norm, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.19);
    } else if (type === "net" || type === "ground") {
      // 護網 / 地板彈性悶響
      osc.type = "sine";
      osc.frequency.setValueAtTime(165, t);
      osc.frequency.exponentialRampToValueAtTime(68, t + 0.11);
      g.gain.setValueAtTime(0.22 * norm, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.13);
    } else {
      // 球籠互撞清脆塑膠彈擊聲
      osc.type = "triangle";
      osc.frequency.setValueAtTime(420 + norm * 160, t);
      osc.frequency.exponentialRampToValueAtTime(150, t + 0.085);
      g.gain.setValueAtTime(0.28 * norm, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
      osc.connect(g).connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.1);
    }
  }

  playGoalHorn() {
    if (!this.unlock() || !this._canPlay()) return;
    const t = this.ctx.currentTime;
    // 明亮運動會大三和弦歡呼號角 (C5 - E5 - G5 - C6)
    const notes = [
      [0.0, 523.25, 0.14],
      [0.11, 659.25, 0.14],
      [0.22, 783.99, 0.16],
      [0.34, 1046.5, 0.42],
    ];
    for (const [offset, freq, dur] of notes) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, t + offset);
      g.gain.setValueAtTime(0.24, t + offset);
      g.gain.exponentialRampToValueAtTime(0.001, t + offset + dur);
      osc.connect(g).connect(this.masterGain);
      osc.start(t + offset);
      osc.stop(t + offset + dur + 0.02);
    }
  }

  playSuccess() {
    if (!this.unlock() || !this._canPlay()) return;
    const t = this.ctx.currentTime;
    for (const [idx, freq] of [587.33, 739.99, 880.0].entries()) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t + idx * 0.07);
      g.gain.setValueAtTime(0.2, t + idx * 0.07);
      g.gain.exponentialRampToValueAtTime(0.001, t + idx * 0.07 + 0.18);
      osc.connect(g).connect(this.masterGain);
      osc.start(t + idx * 0.07);
      osc.stop(t + idx * 0.07 + 0.19);
    }
  }

  updateMotorHum(motorNormAvg = 0, isBrushed = false, active = false) {
    if (!this.motorAudioEnabled || !active || !this._canPlay()) {
      this._silenceMotor();
      return;
    }
    if (!this.motorOsc) {
      this.motorOsc = this.ctx.createOscillator();
      this.motorGain = this.ctx.createGain();
      this.motorOsc.type = "sawtooth";
      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 460;
      this.motorGain.gain.value = 0;
      this.motorOsc.connect(filter).connect(this.motorGain).connect(this.masterGain);
      this.motorOsc.start();
    }
    const baseFreq = isBrushed ? 115 : 145;
    const freq = baseFreq + Math.max(0, Math.min(1, motorNormAvg)) * (isBrushed ? 190 : 260);
    const t = this.ctx.currentTime;
    this.motorOsc.frequency.setTargetAtTime(freq, t, 0.04);
    this.motorGain.gain.setTargetAtTime(0.045, t, 0.05);
  }
}
