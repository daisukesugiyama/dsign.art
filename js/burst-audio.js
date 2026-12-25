/* BURST Series — AV-Locked Living Phase-Drift Acoustic Engine (v4)
 *
 * True 3-panel x 3-voice audiovisual phase shifting + Silence Gravity:
 * - Decodes sample-exact lossless 48kHz FLAC (with AAC m4a fallback) into a
 *   single stereo AudioBuffer for 0.00ms-jitter seamless looping.
 * - Maintains piecewise-exact phase integrators (phaseLeft, phaseCenter, phaseRight)
 *   matched 1:1 to AudioBufferSourceNode playbackRate so the LEFT (Black Mercury)
 *   and RIGHT (Vitreous Prism) video panels stay physically locked to their own
 *   drifting ear voices across hours of playback with zero cumulative error.
 * - Material-coupled phase rates:
 *     * LEFT  (Black Mercury):  ~0.9935x (-0.65%, ~-11c) — heavy, viscous, drags behind
 *     * CENTER (Master):         1.0000x (locked)        — intact pitch & sub-bass anchor
 *     * RIGHT (Vitreous Prism): ~1.0062x (+0.62%, ~+11c) — taut, cold, pulls ahead
 * - Loop 1 (BLOOM): begins with subtle session-unique micro-desync (~-0.26s / +0.33s)
 *   at locked 1.0000x speed & pure unaltered LOCK audio. From Loop 2 onward, both
 *   visual panels and living voices smoothly peel apart in unison.
 * - Silence Gravity: whenever CENTER enters the work's slow-motion dead-silence
 *   zone and reverse suction slam (25.45s -> 26.55s -> 29.292s), side phantom audio
 *   recedes smoothly into vacuum (gain -> 0.0, LPF closes) while the side visuals
 *   continue drifting silently — preserving the clinical shock of silence -> slam.
 * - Sub-bass (<220Hz) remains strictly locked on CENTER via a single serial highshelf
 *   (zero crossover phase notch).
 *
 * Modes (PHASE):
 *   - BLOOM (Default): Loop 1 micro-offset LOCK -> Loop 2+ AV-locked living phase drift
 *   - LOCK  : Pure unaltered lossless master audio (1:1 locked to center)
 *   - TRIAD : 3-panel spatial canon locked to fixed panel offsets + organic breathing
 *   - DRIFT : Full AV-locked living phase shifting from second 0
 */
(function (global) {
  "use strict";

  const PHASE_MODES = ["BLOOM", "LOCK", "TRIAD", "DRIFT"];

  const DEFAULT_PHASE_SHIFT = {
    initialMicroLeftRange: [0.20, 0.32],
    initialMicroRightRange: [0.26, 0.40],
    leftBaseRate: 0.9935,
    rightBaseRate: 1.0062,
    rateBreathDepth: 0.0024,
    bloomRampSec: 5.0
  };

  const DEFAULT_SILENCE_GRAVITY = {
    enabled: true,
    fadeOutStartSec: 25.45,
    silenceStartSec: 26.55,
    silenceEndSec: 29.292,
    reentryEndSec: 0.85
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep01(t) {
    const x = clamp(t, 0.0, 1.0);
    return x * x * (3.0 - 2.0 * x);
  }

  function wrapTime(t, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    let w = t % duration;
    if (w < 0) w += duration;
    return w;
  }

  function signedCircularDiff(a, b, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    let d = wrapTime(a - b, duration);
    if (d > duration * 0.5) d -= duration;
    return d;
  }

  /** Cryptographic per-session PRNG (Mulberry32 seeded from Web Crypto). */
  function createSessionRng() {
    let seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    if (global.crypto && global.crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      global.crypto.getRandomValues(buf);
      seed = buf[0] >>> 0;
    }
    let a = seed || 0x9e3779b9;
    const rng = function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    rng.seed = seed;
    return rng;
  }

  /** Smooth 2nd-order damped Ornstein-Uhlenbeck walk (C1 continuous, never jagged). */
  class OrganicWalker {
    constructor(rng, tauSec, sigma) {
      this.rng = rng;
      this.tau = Math.max(0.5, tauSec);
      this.sigma = sigma;
      this.value = (rng() * 2 - 1) * 0.45;
      this.velocity = 0.0;
    }

    step(dtSec) {
      const dt = clamp(dtSec, 0.001, 0.12);
      const g = (this.rng() + this.rng() + this.rng() - 1.5) * 1.1547;
      const accel =
        (-this.value / (this.tau * this.tau)) -
        (1.55 * this.velocity / this.tau) +
        (g * this.sigma / Math.sqrt(dt));
      this.velocity += accel * dt;
      this.value = clamp(this.value + this.velocity * dt, -1.0, 1.0);
      return this.value;
    }
  }

  /** Multi-irrational human breath envelope (never repeats cleanly). */
  class HumanBreathVoice {
    constructor(rng, basePeriodsSec) {
      this.p1 = basePeriodsSec[0] * (0.90 + rng() * 0.22);
      this.p2 = basePeriodsSec[1] * (0.90 + rng() * 0.22);
      this.p3 = basePeriodsSec[2] * (0.90 + rng() * 0.22);
      this.ph1 = rng() * Math.PI * 2;
      this.ph2 = rng() * Math.PI * 2;
      this.ph3 = rng() * Math.PI * 2;
      this.walker = new OrganicWalker(rng, 7.5 + rng() * 5.0, 0.16);
      this.panWalker = new OrganicWalker(rng, 9.0 + rng() * 6.0, 0.15);
      this.rateWalker = new OrganicWalker(rng, 13.0 + rng() * 7.0, 0.12);
      this.presence = 0.5;
      this.panDrift = 0.0;
      this.rateDrift = 0.0;
    }

    step(tSec, dtSec) {
      const w1 = Math.sin((2 * Math.PI * tSec) / this.p1 + this.ph1);
      const w2 = Math.sin((2 * Math.PI * tSec) / this.p2 + this.ph2);
      const w3 = Math.sin((2 * Math.PI * tSec) / this.p3 + this.ph3);
      const walk = this.walker.step(dtSec);

      const raw = 0.42 * w1 + 0.30 * w2 + 0.16 * w3 + 0.28 * walk;
      const norm = clamp(0.5 + raw * 0.54, 0.0, 1.0);
      this.presence = smoothstep01(norm);

      this.panDrift = this.panWalker.step(dtSec);
      this.rateDrift = this.rateWalker.step(dtSec);
      return this.presence;
    }
  }

  class BurstAudioEngine {
    constructor(options) {
      options = options || {};
      this.audioUrl = options.audioUrl || "";
      this.audioFallbackUrl = options.audioFallbackUrl || "";
      this.mode = PHASE_MODES.includes(options.initialMode)
        ? options.initialMode
        : "BLOOM";

      this.phaseShiftCfg = Object.assign({}, DEFAULT_PHASE_SHIFT, options.phaseShift || {});
      this.silenceCfg = Object.assign({}, DEFAULT_SILENCE_GRAVITY, options.silenceGravity || {});

      this.rng = createSessionRng();
      this.sessionSeed = this.rng.seed;

      // Subtle per-session initial micro-desync (Loop 1 starts with organic depth, zero comb-filter zone)
      const lRng = this.phaseShiftCfg.initialMicroLeftRange || [0.20, 0.32];
      const rRng = this.phaseShiftCfg.initialMicroRightRange || [0.26, 0.40];
      this.initialMicroLeft = -(lRng[0] + this.rng() * (lRng[1] - lRng[0]));   // -0.20s .. -0.32s
      this.initialMicroRight = +(rRng[0] + this.rng() * (rRng[1] - rRng[0]));  // +0.26s .. +0.40s

      // Independent irrational-period human breath voices (L vs R never lock into a grid)
      this.breathLeft = new HumanBreathVoice(this.rng, [6.73, 15.17, 27.41]);
      this.breathRight = new HumanBreathVoice(this.rng, [8.87, 19.31, 33.19]);
      this.tiltWalker = new OrganicWalker(this.rng, 10.5, 0.18);
      this.convergencePeriod = 31.3 + this.rng() * 14.0;
      this.convergencePhase = this.rng() * Math.PI * 2;

      this.ctx = null;
      this.buffer = null;
      this.rawBufferPromise = null;
      this.decodedUrl = "";
      this.ready = false;
      this.playing = false;
      this.muted = true;
      this.failed = false;

      // Known loop duration (updated from decoded buffer or <video> duration)
      this.knownDuration = 29.291667;

      // Piecewise-exact AV-locked phase clocks (always valid, even while muted!)
      this.phaseInitialized = false;
      this.phaseCenter = 0.0;
      this.phaseLeft = 0.0;
      this.phaseRight = 0.0;
      this.appliedRateLeft = 1.0;
      this.appliedRateRight = 1.0;
      this.lastClockCtxTime = 0.0;

      this.loopCount = 0;
      this.lastTickSec = 0.0;
      this.bloomAmount = 0.0;
      this.driftRamp = 0.0;
      this.silenceGate = 1.0;

      // Fixed visual offsets (seconds) for TRIAD mode
      this.desyncLeft = 0.42;
      this.desyncRight = 1.38;

      // Active BufferSourceNodes
      this.srcCenter = null;
      this.srcLeft = null;
      this.srcRight = null;

      // DSP nodes & telemetry
      this.nodes = {};
      this.freqBins = null;

      this.energy = {
        rms: 0.0,
        low: 0.0,
        high: 0.0,
        leftPresence: 0.0,
        rightPresence: 0.0,
        centerYield: 0.0,
        silenceGate: 1.0
      };
    }

    /** Pre-fetch encoded audio bytes without touching AudioContext (autoplay-safe). */
    preload() {
      if (this.rawBufferPromise || !this.audioUrl) return this.rawBufferPromise;
      const tryFetch = async (url) => {
        if (!url) return null;
        const res = await fetch(url, { cache: "default" });
        if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
        const ab = await res.arrayBuffer();
        return { url: url, arrayBuffer: ab };
      };

      this.rawBufferPromise = tryFetch(this.audioUrl).catch(() => {
        if (this.audioFallbackUrl) {
          return tryFetch(this.audioFallbackUrl);
        }
        return null;
      });
      return this.rawBufferPromise;
    }

    async _ensureContextAndBuffer() {
      if (this.failed) return false;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) {
        this.failed = true;
        return false;
      }

      if (!this.ctx) {
        this.ctx = new AudioCtx({ latencyHint: "interactive" });
        this._buildGraph();
      }
      if (this.ctx.state === "suspended") {
        await this.ctx.resume();
      }

      if (this.buffer) {
        this.ready = true;
        return true;
      }

      const decodeBytes = async (arrayBuffer) => {
        const copy = arrayBuffer.slice(0);
        return await this.ctx.decodeAudioData(copy);
      };

      try {
        const fetched = await (this.rawBufferPromise || this.preload());
        if (fetched && fetched.arrayBuffer) {
          try {
            this.buffer = await decodeBytes(fetched.arrayBuffer);
            this.decodedUrl = fetched.url;
          } catch (_flacErr) {
            if (this.audioFallbackUrl && fetched.url !== this.audioFallbackUrl) {
              const res = await fetch(this.audioFallbackUrl, { cache: "default" });
              if (!res.ok) throw new Error("Fallback HTTP " + res.status);
              const ab = await res.arrayBuffer();
              this.buffer = await decodeBytes(ab);
              this.decodedUrl = this.audioFallbackUrl;
            } else {
              throw _flacErr;
            }
          }
          this.knownDuration = this.buffer.duration;
          this.ready = true;
          return true;
        }
      } catch (err) {
        console.warn("[BurstAudioEngine] Decode failed, falling back to <video> audio:", err);
        this.failed = true;
      }
      return false;
    }

    _buildGraph() {
      const ctx = this.ctx;

      const masterBus = ctx.createGain();
      masterBus.gain.value = 1.0;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -4.2;
      limiter.knee.value = 8.0;
      limiter.ratio.value = 3.8;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.14;

      const masterOut = ctx.createGain();
      masterOut.gain.value = 0.0;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      this.freqBins = new Uint8Array(analyser.frequencyBinCount);

      masterBus.connect(limiter);
      limiter.connect(masterOut);
      masterOut.connect(analyser);
      analyser.connect(ctx.destination);

      // [A] CENTER VOICE: Direct master path with serial 220Hz High-Shelf yield
      // Zero crossover phase-dip: sub-bass (<220Hz) stays 100% untouched at 0dB.
      const centerYieldShelf = ctx.createBiquadFilter();
      centerYieldShelf.type = "highshelf";
      centerYieldShelf.frequency.value = 220;
      centerYieldShelf.gain.value = 0.0;

      const centerGain = ctx.createGain();
      centerGain.gain.value = 1.0;

      centerYieldShelf.connect(centerGain);
      centerGain.connect(masterBus);

      // [B] LEFT PHANTOM VOICE (Black Mercury — heavy wet cavity breath + Silence Gravity gate)
      const leftHpf = ctx.createBiquadFilter();
      leftHpf.type = "highpass";
      leftHpf.frequency.value = 185;
      leftHpf.Q.value = 0.707;

      const leftPresence = ctx.createBiquadFilter();
      leftPresence.type = "peaking";
      leftPresence.frequency.value = 3400;
      leftPresence.Q.value = 1.1;
      leftPresence.gain.value = 2.6;

      const leftDistLpf = ctx.createBiquadFilter();
      leftDistLpf.type = "lowpass";
      leftDistLpf.frequency.value = 12000;
      leftDistLpf.Q.value = 0.65;

      const leftPan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      if (leftPan.pan) leftPan.pan.value = -0.76;

      const leftGain = ctx.createGain();
      leftGain.gain.value = 0.0;

      const leftGravityGain = ctx.createGain();
      leftGravityGain.gain.value = 1.0;

      leftHpf.connect(leftPresence);
      leftPresence.connect(leftDistLpf);
      leftDistLpf.connect(leftPan);
      leftPan.connect(leftGain);
      leftGain.connect(leftGravityGain);
      leftGravityGain.connect(masterBus);

      // [C] RIGHT PHANTOM VOICE (Vitreous Prism — cold crisp glass texture + Silence Gravity gate)
      const rightHpf = ctx.createBiquadFilter();
      rightHpf.type = "highpass";
      rightHpf.frequency.value = 275;
      rightHpf.Q.value = 0.80;

      const rightBite = ctx.createBiquadFilter();
      rightBite.type = "peaking";
      rightBite.frequency.value = 4700;
      rightBite.Q.value = 1.3;
      rightBite.gain.value = 3.2;

      const rightDistLpf = ctx.createBiquadFilter();
      rightDistLpf.type = "lowpass";
      rightDistLpf.frequency.value = 11500;
      rightDistLpf.Q.value = 0.65;

      const rightPan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      if (rightPan.pan) rightPan.pan.value = 0.76;

      const rightGain = ctx.createGain();
      rightGain.gain.value = 0.0;

      const rightGravityGain = ctx.createGain();
      rightGravityGain.gain.value = 1.0;

      rightHpf.connect(rightBite);
      rightBite.connect(rightDistLpf);
      rightDistLpf.connect(rightPan);
      rightPan.connect(rightGain);
      rightGain.connect(rightGravityGain);
      rightGravityGain.connect(masterBus);

      this.nodes = {
        masterBus,
        limiter,
        masterOut,
        analyser,
        centerYieldShelf,
        centerGain,
        leftHpf,
        leftPresence,
        leftDistLpf,
        leftPan,
        leftGain,
        leftGravityGain,
        rightHpf,
        rightBite,
        rightDistLpf,
        rightPan,
        rightGain,
        rightGravityGain
      };
    }

    _stopSources() {
      [this.srcCenter, this.srcLeft, this.srcRight].forEach((src) => {
        if (!src) return;
        try {
          src.stop();
          src.disconnect();
        } catch (_e) {}
      });
      this.srcCenter = null;
      this.srcLeft = null;
      this.srcRight = null;
    }

    _ensurePhaseInitialized(centerTimeSec, durationSec) {
      if (Number.isFinite(durationSec) && durationSec > 1.0) {
        this.knownDuration = durationSec;
      }
      if (!this.phaseInitialized) {
        const dur = this.knownDuration;
        const c = wrapTime(centerTimeSec || 0, dur);
        this.phaseCenter = c;
        if (this.mode === "TRIAD") {
          const dL = this.desyncLeft >= 0.14 ? this.desyncLeft : 0.42;
          const dR = this.desyncRight >= 0.14 ? this.desyncRight : 1.38;
          this.phaseLeft = wrapTime(c - dL, dur);
          this.phaseRight = wrapTime(c + dR, dur);
        } else {
          this.phaseLeft = wrapTime(c + this.initialMicroLeft, dur);
          this.phaseRight = wrapTime(c + this.initialMicroRight, dur);
        }
        this.appliedRateLeft = 1.0;
        this.appliedRateRight = 1.0;
        this.phaseInitialized = true;
      }
    }

    /** Computes Silence Gravity gate [0..1] from CENTER's position on the loop.
     *  - Recedes smoothly as Act 4 ripples decay (fadeOutStartSec -> silenceStartSec)
     *  - Holds strict 0.0 vacuum across dead-silence slow-mo & reverse suction slam
     *  - Re-emerges smoothly right after the 0.00s loop impact (0.0 -> reentryEndSec)
     */
    _computeSilenceGate(centerPosSec) {
      const sc = this.silenceCfg;
      if (!sc || !sc.enabled) return 1.0;
      const dur = this.knownDuration;
      const fadeOutStart = sc.fadeOutStartSec;
      const silenceStart = sc.silenceStartSec;
      const silenceEnd = Math.min(sc.silenceEndSec, dur);
      const reentryEnd = sc.reentryEndSec;

      if (centerPosSec >= silenceStart && centerPosSec <= silenceEnd) {
        return 0.0;
      }
      if (centerPosSec >= fadeOutStart && centerPosSec < silenceStart) {
        const u = clamp((centerPosSec - fadeOutStart) / Math.max(0.05, silenceStart - fadeOutStart), 0.0, 1.0);
        // Steep-tail cosine curve so phantom presence retreats gracefully well before vacuum starts
        const c = 0.5 * (1.0 + Math.cos(Math.PI * u));
        return c * c;
      }
      if (centerPosSec >= 0.0 && centerPosSec < reentryEnd) {
        const u = clamp(centerPosSec / Math.max(0.05, reentryEnd), 0.0, 1.0);
        // Hold brief 80ms crisp impact window at 0.00s before side breath leans back in
        if (u < 0.09) return 0.0;
        const r = (u - 0.09) / 0.91;
        return smoothstep01(r);
      }
      return 1.0;
    }

    _computeIntensityAndDriftRamp(posSec) {
      if (this.mode === "LOCK") {
        this.bloomAmount = 0.0;
        this.driftRamp = 0.0;
        return 0.0;
      }
      if (this.mode === "TRIAD") {
        this.bloomAmount = 1.0;
        this.driftRamp = 0.0;
        return 1.0;
      }
      if (this.mode === "DRIFT") {
        this.bloomAmount = 1.0;
        this.driftRamp = 1.0;
        return 1.0;
      }
      // BLOOM:
      //   Loop 0 = pure LOCK audio, locked 1.000x speed (micro-offset panels)
      //   Loop 1 = smooth 0 -> 1 peel-apart ramp over bloomRampSec (audio 0 -> 0.72)
      //   Loop 2+ = full 1.0 AV-locked phase shifting (audio 0.72 -> 1.0)
      const rampSec = this.phaseShiftCfg.bloomRampSec || 5.0;
      let bloom = 0.0;
      let drift = 0.0;
      if (this.loopCount === 1) {
        const r = smoothstep01(posSec / rampSec);
        bloom = r * 0.72;
        drift = r;
      } else if (this.loopCount >= 2) {
        bloom = 0.72 + smoothstep01(posSec / 4.2) * 0.28;
        drift = 1.0;
      }
      this.bloomAmount = bloom;
      this.driftRamp = drift;
      return bloom;
    }

    _computeTargetRates() {
      if (this.driftRamp <= 0.0001) {
        return { leftRate: 1.0, rightRate: 1.0 };
      }
      const cfg = this.phaseShiftCfg;
      const depth = cfg.rateBreathDepth || 0.0024;
      const targetL = clamp(cfg.leftBaseRate + this.breathLeft.rateDrift * depth, 0.989, 0.9985);
      const targetR = clamp(cfg.rightBaseRate + this.breathRight.rateDrift * depth, 1.0015, 1.011);
      return {
        leftRate: lerp(1.0, targetL, this.driftRamp),
        rightRate: lerp(1.0, targetR, this.driftRamp)
      };
    }

    _spawnSourcesFromCurrentPhases() {
      if (!this.ctx || !this.buffer) return;
      this._stopSources();

      const dur = this.buffer.duration;
      this.knownDuration = dur;
      this._computeIntensityAndDriftRamp(this.phaseCenter);
      const rates = this._computeTargetRates();

      const startAt = this.ctx.currentTime + 0.012;

      const makeLoopSource = (offsetSec, rate, destNode) => {
        const src = this.ctx.createBufferSource();
        src.buffer = this.buffer;
        src.loop = true;
        src.loopStart = 0;
        src.loopEnd = dur;
        src.playbackRate.setValueAtTime(rate, startAt);
        src.connect(destNode);
        src.start(startAt, wrapTime(offsetSec, dur));
        return src;
      };

      this.srcCenter = makeLoopSource(this.phaseCenter, 1.0, this.nodes.centerYieldShelf);
      this.srcLeft = makeLoopSource(this.phaseLeft, rates.leftRate, this.nodes.leftHpf);
      this.srcRight = makeLoopSource(this.phaseRight, rates.rightRate, this.nodes.rightHpf);

      this.appliedRateLeft = rates.leftRate;
      this.appliedRateRight = rates.rightRate;
      this.lastClockCtxTime = startAt;
      this.playing = true;
    }

    /** Advance piecewise-exact audio phase clocks using the exact previously applied rates. */
    _advanceAudioPhaseClock() {
      if (!this.playing || !this.ctx || !this.buffer) return;
      const nowCtx = this.ctx.currentTime;
      if (nowCtx <= this.lastClockCtxTime) return;

      const dtCtx = nowCtx - this.lastClockCtxTime;
      const dur = this.buffer.duration;
      const prevCenter = this.phaseCenter;

      this.phaseCenter = wrapTime(this.phaseCenter + dtCtx * 1.0, dur);
      this.phaseLeft = wrapTime(this.phaseLeft + dtCtx * this.appliedRateLeft, dur);
      this.phaseRight = wrapTime(this.phaseRight + dtCtx * this.appliedRateRight, dur);
      this.lastClockCtxTime = nowCtx;

      // Track loop transitions accurately (even across background-tab skips)
      const wholeLoops = Math.floor((prevCenter + dtCtx) / dur);
      if (wholeLoops > 0) {
        this.loopCount += wholeLoops;
      }
    }

    /** Advance virtual phase clocks while muted so visuals drift seamlessly before sound unmute. */
    _advanceMutedPhaseClock(dtSec, videoCenterTimeSec, videoDurationSec, visualLoopCountHint) {
      if (Number.isFinite(videoDurationSec) && videoDurationSec > 1.0) {
        this.knownDuration = videoDurationSec;
      }
      const dur = this.knownDuration;
      if (typeof visualLoopCountHint === "number" && visualLoopCountHint >= 0) {
        this.loopCount = visualLoopCountHint;
      }

      const prevCenter = this.phaseCenter;
      if (Number.isFinite(videoCenterTimeSec)) {
        this.phaseCenter = wrapTime(videoCenterTimeSec, dur);
      } else {
        this.phaseCenter = wrapTime(this.phaseCenter + dtSec, dur);
      }

      this._computeIntensityAndDriftRamp(this.phaseCenter);
      const rates = this._computeTargetRates();
      this.appliedRateLeft = rates.leftRate;
      this.appliedRateRight = rates.rightRate;

      if (this.mode === "TRIAD") {
        const dL = this.desyncLeft >= 0.14 ? this.desyncLeft : 0.42;
        const dR = this.desyncRight >= 0.14 ? this.desyncRight : 1.38;
        this.phaseLeft = wrapTime(this.phaseCenter - dL, dur);
        this.phaseRight = wrapTime(this.phaseCenter + dR, dur);
      } else if (this.driftRamp <= 0.0001) {
        // Keep exact delta relative to center when rate is 1.000x
        const deltaCenter = signedCircularDiff(this.phaseCenter, prevCenter, dur);
        if (Math.abs(deltaCenter) < 1.5) {
          this.phaseLeft = wrapTime(this.phaseLeft + deltaCenter, dur);
          this.phaseRight = wrapTime(this.phaseRight + deltaCenter, dur);
        } else {
          this.phaseLeft = wrapTime(this.phaseCenter + this.initialMicroLeft, dur);
          this.phaseRight = wrapTime(this.phaseCenter + this.initialMicroRight, dur);
        }
      } else {
        // Advance left/right continuously at their material-coupled phase rates
        const stepDt = clamp(dtSec, 0.0, 0.25);
        this.phaseLeft = wrapTime(this.phaseLeft + stepDt * rates.leftRate, dur);
        this.phaseRight = wrapTime(this.phaseRight + stepDt * rates.rightRate, dur);
      }
    }

    async enable(videoTimeSec, loopCountHint) {
      const ok = await this._ensureContextAndBuffer();
      if (!ok) return false;

      if (typeof loopCountHint === "number" && loopCountHint >= 0) {
        this.loopCount = Math.max(this.loopCount, loopCountHint);
      }
      this._ensurePhaseInitialized(videoTimeSec || 0, this.buffer.duration);

      // Anchor center phase to exact visual center frame while preserving current L/R phase positions
      const dur = this.buffer.duration;
      const targetCenter = wrapTime(videoTimeSec || 0, dur);
      const shift = signedCircularDiff(targetCenter, this.phaseCenter, dur);
      if (Math.abs(shift) > 0.05) {
        this.phaseCenter = targetCenter;
        this.phaseLeft = wrapTime(this.phaseLeft + shift, dur);
        this.phaseRight = wrapTime(this.phaseRight + shift, dur);
      }

      this.muted = false;
      this._spawnSourcesFromCurrentPhases();
      this._applyOrganicState(this.lastTickSec, 0.016, true);

      const now = this.ctx.currentTime;
      this.nodes.masterOut.gain.cancelScheduledValues(now);
      this.nodes.masterOut.gain.setValueAtTime(this.nodes.masterOut.gain.value, now);
      this.nodes.masterOut.gain.linearRampToValueAtTime(1.0, now + 0.085);
      return true;
    }

    mute() {
      this._advanceAudioPhaseClock();
      this.muted = true;
      if (this.ctx && this.nodes.masterOut) {
        const now = this.ctx.currentTime;
        this.nodes.masterOut.gain.cancelScheduledValues(now);
        this.nodes.masterOut.gain.setValueAtTime(this.nodes.masterOut.gain.value, now);
        this.nodes.masterOut.gain.linearRampToValueAtTime(0.0, now + 0.065);
      }
    }

    setMode(nextMode, currentVideoTimeSec) {
      if (!PHASE_MODES.includes(nextMode)) return;
      const prevMode = this.mode;
      if (this.playing && !this.muted) {
        this._advanceAudioPhaseClock();
      }
      this.mode = nextMode;
      const dur = this.knownDuration;

      if (nextMode === "TRIAD" && prevMode !== "TRIAD") {
        // Snap side phases to explicit fixed TRIAD offsets
        const dL = this.desyncLeft >= 0.14 ? this.desyncLeft : 0.42;
        const dR = this.desyncRight >= 0.14 ? this.desyncRight : 1.38;
        this.phaseLeft = wrapTime(this.phaseCenter - dL, dur);
        this.phaseRight = wrapTime(this.phaseCenter + dR, dur);
        if (this.playing && !this.muted && this.ctx && this.buffer) {
          this._spawnSourcesFromCurrentPhases();
        }
      } else if (prevMode === "TRIAD" && nextMode !== "TRIAD") {
        // Seamless handover from TRIAD into living drift without jarring cut
        if (this.playing && !this.muted) {
          this._applyOrganicState(this.lastTickSec, 0.016, false);
        }
      } else if (this.playing && !this.muted) {
        // BLOOM <-> LOCK <-> DRIFT transitions are 100% glitch-free without respawning sources!
        this._applyOrganicState(this.lastTickSec, 0.016, false);
      }
    }

    setVisualDesync(desyncL, desyncR) {
      const changed =
        Math.abs(desyncL - this.desyncLeft) > 0.005 ||
        Math.abs(desyncR - this.desyncRight) > 0.005;
      this.desyncLeft = desyncL;
      this.desyncRight = desyncR;
      if (changed && this.mode === "TRIAD") {
        const dur = this.knownDuration;
        const dL = this.desyncLeft >= 0.14 ? this.desyncLeft : 0.42;
        const dR = this.desyncRight >= 0.14 ? this.desyncRight : 1.38;
        this.phaseLeft = wrapTime(this.phaseCenter - dL, dur);
        this.phaseRight = wrapTime(this.phaseCenter + dR, dur);
        if (this.playing && !this.muted && this.ctx && this.buffer) {
          this._spawnSourcesFromCurrentPhases();
        }
      }
    }

    /** Resync all 3 voices to a new center position while preserving current L/R phase separation
     *  (or explicitly setting L/R positions if provided). */
    resyncTo(centerSec, explicitLeftSec, explicitRightSec) {
      const dur = this.knownDuration;
      const newC = wrapTime(centerSec, dur);
      if (typeof explicitLeftSec === "number" && typeof explicitRightSec === "number") {
        this.phaseCenter = newC;
        this.phaseLeft = wrapTime(explicitLeftSec, dur);
        this.phaseRight = wrapTime(explicitRightSec, dur);
      } else {
        const relL = this.phaseInitialized
          ? signedCircularDiff(this.phaseLeft, this.phaseCenter, dur)
          : this.initialMicroLeft;
        const relR = this.phaseInitialized
          ? signedCircularDiff(this.phaseRight, this.phaseCenter, dur)
          : this.initialMicroRight;
        this.phaseCenter = newC;
        this.phaseLeft = wrapTime(newC + relL, dur);
        this.phaseRight = wrapTime(newC + relR, dur);
        this.phaseInitialized = true;
      }

      if (this.playing && !this.muted && this.ctx && this.buffer) {
        this._spawnSourcesFromCurrentPhases();
        this._applyOrganicState(this.lastTickSec, 0.016, true);
      }
    }

    getMasterTime() {
      if (!this.playing || this.muted || !this.ctx || !this.buffer) return null;
      this._advanceAudioPhaseClock();
      return this.phaseCenter;
    }

    /** Returns exact 1:1 AV-locked playback positions & live rates for all 3 panels. */
    getPhaseTargets() {
      if (this.playing && !this.muted && this.ctx && this.buffer) {
        this._advanceAudioPhaseClock();
      }
      const dur = this.knownDuration;
      return {
        center: this.phaseCenter,
        left: this.phaseLeft,
        right: this.phaseRight,
        rateLeft: this.appliedRateLeft,
        rateRight: this.appliedRateRight,
        offsetLeftSec: signedCircularDiff(this.phaseLeft, this.phaseCenter, dur),
        offsetRightSec: signedCircularDiff(this.phaseRight, this.phaseCenter, dur),
        silenceGate: this.silenceGate,
        driftRamp: this.driftRamp
      };
    }

    getDuration() {
      return this.buffer ? this.buffer.duration : this.knownDuration;
    }

    _applyOrganicState(nowSec, dtSec, immediate) {
      if (!this.ctx || !this.nodes.centerYieldShelf) return;

      const pos = this.phaseCenter;
      const intensity = this._computeIntensityAndDriftRamp(pos);
      const now = this.ctx.currentTime;
      const tau = immediate ? 0.018 : 0.16;

      // Advance organic human breath voices continuously so phase-rate & swells never freeze
      const rawL = this.breathLeft.step(nowSec, dtSec);
      const rawR = this.breathRight.step(nowSec, dtSec);
      const tilt = this.tiltWalker.step(dtSec);

      // Compute Silence Gravity gate from CENTER's position on the loop
      const sGate = this._computeSilenceGate(pos);
      this.silenceGate = sGate;

      // Apply exact piecewise-constant playbackRate synchronized with _advanceAudioPhaseClock()
      const rates = this._computeTargetRates();
      if (this.srcLeft && this.srcRight) {
        const applyAt = Math.max(now, this.lastClockCtxTime);
        this.srcLeft.playbackRate.setValueAtTime(rates.leftRate, applyAt);
        this.srcRight.playbackRate.setValueAtTime(rates.rightRate, applyAt);
        this.appliedRateLeft = rates.leftRate;
        this.appliedRateRight = rates.rightRate;
      }

      // Dedicated Silence Gravity gain nodes (fast, zero-click fade to absolute 0.0 in vacuum)
      const gravTau = immediate ? 0.012 : (sGate <= 0.001 ? 0.025 : 0.045);
      this.nodes.leftGravityGain.gain.setTargetAtTime(sGate, now, gravTau);
      this.nodes.rightGravityGain.gain.setTargetAtTime(sGate, now, gravTau);

      if (intensity <= 0.001) {
        // Pure LOCK: 0.0 dB flat transparent shelf, zero phantom layers
        this.nodes.centerYieldShelf.gain.setTargetAtTime(0.0, now, tau);
        this.nodes.centerGain.gain.setTargetAtTime(1.0, now, tau);
        this.nodes.leftGain.gain.setTargetAtTime(0.0, now, tau);
        this.nodes.rightGain.gain.setTargetAtTime(0.0, now, tau);
        this.energy.leftPresence = 0.0;
        this.energy.rightPresence = 0.0;
        this.energy.centerYield = 0.0;
        this.energy.silenceGate = sGate;
        return;
      }

      // Rare twin-surge convergence wave
      const convWave = Math.pow(
        0.5 + 0.5 * Math.sin((2 * Math.PI * nowSec) / this.convergencePeriod + this.convergencePhase),
        5.0
      );

      const isDrift = this.mode === "DRIFT" || this.mode === "BLOOM";
      const asymDepth = isDrift ? 1.0 : 0.62;

      const pushL = clamp(rawL * (1.0 - 0.34 * tilt * asymDepth) + convWave * 0.35 * asymDepth, 0.04, 1.0);
      const pushR = clamp(rawR * (1.0 + 0.34 * tilt * asymDepth) + convWave * 0.35 * asymDepth, 0.04, 1.0);

      // Asymmetric living volume swells (modulated downstream by leftGravityGain / rightGravityGain)
      const minGhost = isDrift ? 0.17 : 0.24;
      const maxLeft = isDrift ? 0.74 : 0.60;
      const maxRight = isDrift ? 0.70 : 0.56;

      const gainL = lerp(minGhost, maxLeft, pushL) * intensity;
      const gainR = lerp(minGhost, maxRight, pushR) * intensity;

      // Figure-ground reversal via serial 220Hz high-shelf on CENTER
      // Automatically yields 0.0 dB (100% transparent) during Silence Gravity vacuum & slam!
      const peakPhantom = Math.max(pushL, pushR);
      const yieldNorm = clamp((peakPhantom - 0.44) / 0.56, 0.0, 1.0) * intensity * sGate;
      const centerShelfDb = -(isDrift ? 3.4 : 1.8) * yieldNorm;

      this.nodes.centerYieldShelf.gain.setTargetAtTime(centerShelfDb, now, tau);
      this.nodes.centerGain.gain.setTargetAtTime(1.0 - 0.05 * intensity * sGate, now, tau);

      this.nodes.leftGain.gain.setTargetAtTime(gainL, now, tau);
      this.nodes.rightGain.gain.setTargetAtTime(gainR, now, tau);

      // Dynamic proximity filtering:
      // As Silence Gravity pulls side phantoms away, cutoff also recedes gracefully (cavern retreat)
      const gravAir = lerp(0.18, 1.0, Math.sqrt(clamp(sGate, 0.0, 1.0)));
      const leftCutoff = lerp(4200, 15800, pushL) * gravAir;
      const rightCutoff = lerp(4600, 15400, pushR) * gravAir;
      const leftPeakDb = lerp(0.8, 4.6, pushL) * sGate;
      const rightPeakDb = lerp(1.0, 5.2, pushR) * sGate;

      this.nodes.leftDistLpf.frequency.setTargetAtTime(clamp(leftCutoff, 850, 18000), now, 0.18);
      this.nodes.rightDistLpf.frequency.setTargetAtTime(clamp(rightCutoff, 950, 18000), now, 0.18);
      this.nodes.leftPresence.gain.setTargetAtTime(leftPeakDb, now, 0.20);
      this.nodes.rightBite.gain.setTargetAtTime(rightPeakDb, now, 0.20);

      // Non-periodic stereo field wandering
      if (this.nodes.leftPan && this.nodes.leftPan.pan && this.nodes.rightPan && this.nodes.rightPan.pan) {
        const panL = clamp(-0.74 - 0.18 * pushL + this.breathLeft.panDrift * (isDrift ? 0.26 : 0.12), -0.96, -0.34);
        const panR = clamp(+0.74 + 0.18 * pushR + this.breathRight.panDrift * (isDrift ? 0.26 : 0.12), +0.34, +0.96);
        this.nodes.leftPan.pan.setTargetAtTime(panL, now, 0.22);
        this.nodes.rightPan.pan.setTargetAtTime(panR, now, 0.22);
      }

      this.energy.leftPresence = pushL * intensity * sGate;
      this.energy.rightPresence = pushR * intensity * sGate;
      this.energy.centerYield = yieldNorm;
      this.energy.silenceGate = sGate;
    }

    /** Called every requestAnimationFrame to advance AV-locked phases, breath, & optical telemetry. */
    tick(nowSec, videoCenterTimeSec, videoDurationSec, visualLoopCountHint) {
      const dtSec = this.lastTickSec > 0 ? clamp(nowSec - this.lastTickSec, 0.001, 0.12) : 0.016;
      this.lastTickSec = nowSec;

      this._ensurePhaseInitialized(videoCenterTimeSec || 0, videoDurationSec || this.knownDuration);

      if (this.playing && !this.muted && this.ctx && this.buffer) {
        this._advanceAudioPhaseClock();
        this._applyOrganicState(nowSec, dtSec, false);

        if (this.nodes.analyser && this.freqBins) {
          this.nodes.analyser.getByteFrequencyData(this.freqBins);
          let lowSum = 0;
          let highSum = 0;
          let allSum = 0;
          const n = this.freqBins.length;
          for (let i = 0; i < n; i++) {
            const v = this.freqBins[i] / 255.0;
            allSum += v;
            if (i < 6) lowSum += v;
            else if (i >= 18 && i < 64) highSum += v;
          }
          this.energy.rms = allSum / n;
          this.energy.low = lowSum / 6;
          this.energy.high = highSum / 46;
        }
        return this.energy;
      }

      // Muted path: still step breath & virtual phase clock so 3 panels peel apart organically
      this.breathLeft.step(nowSec, dtSec);
      this.breathRight.step(nowSec, dtSec);
      this._advanceMutedPhaseClock(dtSec, videoCenterTimeSec, videoDurationSec, visualLoopCountHint);
      this.silenceGate = this._computeSilenceGate(this.phaseCenter);

      this.energy.rms *= 0.85;
      this.energy.low *= 0.85;
      this.energy.high *= 0.85;
      this.energy.leftPresence *= 0.85;
      this.energy.rightPresence *= 0.85;
      this.energy.centerYield *= 0.85;
      this.energy.silenceGate = this.silenceGate;
      return this.energy;
    }

    getStatus() {
      const p = this.getPhaseTargets();
      return {
        mode: this.mode,
        sessionSeed: this.sessionSeed,
        ready: this.ready,
        playing: this.playing,
        muted: this.muted,
        failed: this.failed,
        decodedUrl: this.decodedUrl,
        duration: this.getDuration(),
        masterTime: this.getMasterTime(),
        loopCount: this.loopCount,
        bloomAmount: Number(this.bloomAmount.toFixed(3)),
        driftRamp: Number(this.driftRamp.toFixed(3)),
        silenceGate: Number(this.silenceGate.toFixed(3)),
        phases: {
          left: Number(p.left.toFixed(3)),
          center: Number(p.center.toFixed(3)),
          right: Number(p.right.toFixed(3)),
          offsetLeftSec: Number(p.offsetLeftSec.toFixed(3)),
          offsetRightSec: Number(p.offsetRightSec.toFixed(3)),
          rateLeft: Number(p.rateLeft.toFixed(5)),
          rateRight: Number(p.rateRight.toFixed(5))
        },
        energy: {
          rms: Number(this.energy.rms.toFixed(3)),
          low: Number(this.energy.low.toFixed(3)),
          high: Number(this.energy.high.toFixed(3)),
          leftPresence: Number(this.energy.leftPresence.toFixed(3)),
          rightPresence: Number(this.energy.rightPresence.toFixed(3)),
          centerYield: Number(this.energy.centerYield.toFixed(3)),
          silenceGate: Number(this.energy.silenceGate.toFixed(3))
        }
      };
    }
  }

  global.BURST_PHASE_MODES = PHASE_MODES;
  global.BurstAudioEngine = BurstAudioEngine;
})(window);
