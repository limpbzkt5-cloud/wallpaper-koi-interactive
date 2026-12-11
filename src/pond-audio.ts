import { clamp } from "./math";
import type { WeatherPresetId } from "./weather";

/**
 * Weather-adaptive procedural Web Audio soundscape and subtle interactive micro-SFX.
 * Shares the app's AudioContext so mute/suspend/resume stay synchronized with zero
 * additional binary audio assets.
 */
export class PondSoundscape {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rainSource: AudioBufferSourceNode | null = null;
  private rainBandpass: BiquadFilterNode | null = null;
  private rainLowpass: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private nightTimer: ReturnType<typeof setInterval> | null = null;

  private ambientEnabled = false;
  private sfxEnabled = true;
  private weatherId: WeatherPresetId = "sunny";
  private rainEnabled = false;

  private lastPlopTime = 0;
  private lastChimeTime = 0;
  private lastCroakTime = 0;

  public attach(context: AudioContext, destination: GainNode): void {
    if (this.context === context) {
      this.syncWeatherLayers();
      return;
    }
    this.detach();
    this.context = context;
    this.masterGain = destination;

    // Pre-generate a 3-second pink-tilted rain noise loop once per session
    try {
      const sampleRate = context.sampleRate || 44100;
      const length = Math.floor(sampleRate * 3.0);
      const buffer = context.createBuffer(2, length, sampleRate);
      for (let ch = 0; ch < 2; ch += 1) {
        const data = buffer.getChannelData(ch);
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        let seed = (0x5a17f3 + ch * 9973) >>> 0;
        for (let i = 0; i < length; i += 1) {
          seed ^= seed << 13;
          seed ^= seed >>> 17;
          seed ^= seed << 5;
          const white = (seed / 0xffffffff) * 2 - 1;
          // 3-pole warm pink approximation
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.950 * b2 + white * 0.048;
          // Smooth crossfade at loop seam (first/last 512 samples)
          const env = i < 512 ? i / 512 : i > length - 512 ? (length - i) / 512 : 1;
          data[i] = (b0 + b1 + b2 + white * 0.018) * 1.45 * env;
        }
      }

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const bandpass = context.createBiquadFilter();
      bandpass.type = "bandpass";
      bandpass.frequency.value = 950;
      bandpass.Q.value = 0.65;

      const lowpass = context.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = 3400;

      const gain = context.createGain();
      gain.gain.value = 0;

      source.connect(bandpass);
      bandpass.connect(lowpass);
      lowpass.connect(gain);
      gain.connect(destination);
      source.start();

      this.rainSource = source;
      this.rainBandpass = bandpass;
      this.rainLowpass = lowpass;
      this.rainGain = gain;
    } catch {
      // Gracefully skip procedural buffer synthesis in mock/restricted audio contexts
    }

    this.syncWeatherLayers();
  }

  public setAmbientEnabled(enabled: boolean): void {
    this.ambientEnabled = enabled;
    this.syncWeatherLayers();
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
  }

  public isSfxEnabled(): boolean {
    return this.sfxEnabled;
  }

  public setWeather(weatherId: WeatherPresetId, rainEnabled: boolean): void {
    this.weatherId = weatherId;
    this.rainEnabled = rainEnabled;
    this.syncWeatherLayers();
  }

  private syncWeatherLayers(): void {
    const wantNightTimer =
      this.context !== null && this.ambientEnabled && this.weatherId === "moonlight";
    if (wantNightTimer && this.nightTimer === null) {
      this.nightTimer = setInterval(() => {
        if (!this.ambientEnabled || this.weatherId !== "moonlight") return;
        if (!this.context || this.context.state !== "running") return;
        if (Math.random() < 0.62) {
          this.playNightCricketChirp();
        }
      }, 3400);
    } else if (!wantNightTimer && this.nightTimer !== null) {
      clearInterval(this.nightTimer);
      this.nightTimer = null;
    }

    if (!this.context || !this.rainGain) return;
    const now = this.context.currentTime;
    const isRaining = this.ambientEnabled && (this.rainEnabled || this.weatherId === "rain");
    const targetRain = isRaining ? (this.weatherId === "rain" ? 0.34 : 0.22) : 0;
    try {
      this.rainGain.gain.cancelScheduledValues(now);
      this.rainGain.gain.setValueAtTime(this.rainGain.gain.value, now);
      this.rainGain.gain.linearRampToValueAtTime(targetRain, now + 1.1);
    } catch {
      this.rainGain.gain.value = targetRain;
    }
  }

  public hasActiveNightTimer(): boolean {
    return this.nightTimer !== null;
  }

  private scheduleDisconnect(osc: OscillatorNode, nodes: readonly AudioNode[]): void {
    osc.onended = () => {
      try {
        osc.disconnect();
      } catch {
        // Ignore
      }
      for (let i = 0; i < nodes.length; i += 1) {
        try {
          nodes[i].disconnect();
        } catch {
          // Ignore
        }
      }
    };
  }

  private canPlaySfx(): boolean {
    return (
      this.ambientEnabled &&
      this.sfxEnabled &&
      this.context !== null &&
      this.masterGain !== null &&
      this.context.state === "running"
    );
  }

  /**
   * Soft organic water droplet plop ("tom") with pitch-rising bubble resonance.
   */
  public playWaterPlop(intensity = 0.65): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.context!;
    const now = ctx.currentTime;
    if (now - this.lastPlopTime < 0.08) return;
    this.lastPlopTime = now;

    const vol = clamp(intensity, 0.15, 1.0) * 0.28;
    const baseFreq = 220 + Math.random() * 65;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 2.15, now + 0.068);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

    osc.connect(gain);
    gain.connect(this.masterGain!);
    this.scheduleDisconnect(osc, [gain]);
    osc.start(now);
    osc.stop(now + 0.105);
  }

  /**
   * 3 delicate staggered water plinks for dropping floating food pellets.
   */
  public playFeedPlink(): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.context!;
    const now = ctx.currentTime;
    if (now - this.lastPlopTime < 0.12) return;
    this.lastPlopTime = now;

    for (let i = 0; i < 3; i += 1) {
      const start = now + i * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      const f0 = 390 + i * 70 + Math.random() * 45;
      osc.frequency.setValueAtTime(f0, start);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.7, start + 0.045);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.14, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.065);

      osc.connect(gain);
      gain.connect(this.masterGain!);
      this.scheduleDisconnect(osc, [gain]);
      osc.start(start);
      osc.stop(start + 0.075);
    }
  }

  /**
   * Warm wooden/bronze fifth chime when dropping or hauling the boat's mini anchor.
   */
  public playAnchorChime(dropping: boolean): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.context!;
    const now = ctx.currentTime;
    if (now - this.lastChimeTime < 0.15) return;
    this.lastChimeTime = now;

    const freqs = dropping ? [528, 396] : [396, 528];
    for (let i = 0; i < freqs.length; i += 1) {
      const start = now + i * 0.08;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freqs[i], start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.16, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);

      osc.connect(gain);
      gain.connect(this.masterGain!);
      this.scheduleDisconnect(osc, [gain]);
      osc.start(start);
      osc.stop(start + 0.30);
    }
  }

  /**
   * Delicate pentatonic shimmer chime when clicking a lotus blossom.
   */
  public playLotusChime(): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.context!;
    const now = ctx.currentTime;
    if (now - this.lastChimeTime < 0.12) return;
    this.lastChimeTime = now;

    const notes = [587.33, 880.0, 1174.66]; // D5, A5, D6
    for (let i = 0; i < notes.length; i += 1) {
      const start = now + i * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(notes[i], start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.11 / (i + 1), start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.48);

      osc.connect(gain);
      gain.connect(this.masterGain!);
      this.scheduleDisconnect(osc, [gain]);
      osc.start(start);
      osc.stop(start + 0.52);
    }
  }

  /**
   * Soft dual-pulse tree-frog croak when clicking the pond frog.
   */
  public playFrogCroak(): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.context!;
    const now = ctx.currentTime;
    if (now - this.lastCroakTime < 0.22) return;
    this.lastCroakTime = now;

    for (let pulse = 0; pulse < 2; pulse += 1) {
      const start = now + pulse * 0.11;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(175 + pulse * 18, start);
      osc.frequency.exponentialRampToValueAtTime(248 + pulse * 22, start + 0.065);

      filter.type = "bandpass";
      filter.frequency.setValueAtTime(520, start);
      filter.Q.value = 3.2;

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.22, start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.085);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain!);
      this.scheduleDisconnect(osc, [filter, gain]);
      osc.start(start);
      osc.stop(start + 0.095);
    }
  }

  /**
   * Serene warm wind-chime / temple bell tone when releasing a floating paper lantern.
   */
  public playLanternBell(): void {
    if (!this.canPlaySfx()) return;
    const ctx = this.context!;
    const now = ctx.currentTime;
    if (now - this.lastChimeTime < 0.15) return;
    this.lastChimeTime = now;

    const partials = [
      { freq: 440.0, amp: 0.15, dur: 0.72 },
      { freq: 880.0, amp: 0.06, dur: 0.48 },
      { freq: 1318.5, amp: 0.03, dur: 0.34 },
    ];
    for (const p of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(p.freq, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(p.amp, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + p.dur);

      osc.connect(gain);
      gain.connect(this.masterGain!);
      this.scheduleDisconnect(osc, [gain]);
      osc.start(now);
      osc.stop(now + p.dur + 0.03);
    }
  }

  private playNightCricketChirp(): void {
    if (!this.context || !this.masterGain) return;
    const ctx = this.context;
    const now = ctx.currentTime;
    for (let i = 0; i < 3; i += 1) {
      const start = now + i * 0.065;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(4180 + (i % 2) * 90, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.028, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.052);

      osc.connect(gain);
      gain.connect(this.masterGain);
      this.scheduleDisconnect(osc, [gain]);
      osc.start(start);
      osc.stop(start + 0.06);
    }
  }

  public detach(): void {
    if (this.nightTimer !== null) {
      clearInterval(this.nightTimer);
      this.nightTimer = null;
    }
    if (this.rainSource) {
      try {
        this.rainSource.stop();
        this.rainSource.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      this.rainSource = null;
    }
    if (this.rainBandpass) {
      try {
        this.rainBandpass.disconnect();
      } catch {
        // Ignore
      }
      this.rainBandpass = null;
    }
    if (this.rainLowpass) {
      try {
        this.rainLowpass.disconnect();
      } catch {
        // Ignore
      }
      this.rainLowpass = null;
    }
    if (this.rainGain) {
      try {
        this.rainGain.disconnect();
      } catch {
        // Ignore
      }
      this.rainGain = null;
    }
    this.context = null;
    this.masterGain = null;
  }

  public dispose(): void {
    this.detach();
  }
}
