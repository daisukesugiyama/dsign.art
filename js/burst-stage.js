/* BURST Series — Integrated WebGL2 3-Panel Exhibition Stage (v4.1 for dsign.art)
 *
 * - Runs seamlessly as TOP hero altar (100svh) or standalone fullscreen room (/burst/01/).
 * - Smart media resolver: auto-uses local Range server on localhost/Tailscale and
 *   Cloudflare R2 (https://media.dsign.art/burst/...) in production.
 * - Center-first streaming priority: loads archival CRF14 Center immediately, then kicks off
 *   Left (Black Mercury) & Right (Vitreous Prism) once Center decodes its first frame.
 * - 1:1 AV-Locked Phase Shifting + Silence Gravity driven by BurstAudioEngine (js/burst-audio.js).
 */
(function () {
  "use strict";

  const DEFAULT_DESYNC_PRESETS = [
    { id: "PHASE", label: "PHASE", left: 0.26, right: 0.34, avLinked: true },
    { id: "SYNC", label: "SYNC", left: 0.0, right: 0.0, avLinked: false },
    { id: "MICRO", label: "MICRO", left: 0.26, right: 0.34, avLinked: false },
    { id: "ASYM", label: "ASYM", left: 0.42, right: 1.38, avLinked: false }
  ];

  const FALLBACK_CONFIG = {
    title: "BURST 01",
    statement: "Images about looking and the trouble with wanting.",
    videoUrl: "https://media.dsign.art/burst/01/center_web_1080x1920.mp4",
    leftVideoUrl: "https://media.dsign.art/burst/01/left_mercury_720x1280.mp4",
    rightVideoUrl: "https://media.dsign.art/burst/01/right_prism_720x1280.mp4",
    audioUrl: "https://media.dsign.art/burst/01/master_audio.flac",
    audioFallbackUrl: "https://media.dsign.art/burst/01/master_audio.m4a",
    posterUrl: "https://media.dsign.art/burst/01/poster.jpg",
    defaults: {
      mode: "triptych",
      sideFx: "CUDA",
      desyncPreset: "PHASE",
      phaseMode: "BLOOM",
      muted: true,
      uiAutoHideMs: 3200,
      transitionMs: 450
    },
    sideFxOptions: ["CUDA", "VOID", "RAW"],
    phaseModeOptions: ["BLOOM", "LOCK", "TRIAD", "DRIFT"],
    desyncPresets: DEFAULT_DESYNC_PRESETS,
    phaseShift: {
      initialMicroLeftRange: [0.20, 0.32],
      initialMicroRightRange: [0.26, 0.40],
      leftBaseRate: 0.9935,
      rightBaseRate: 1.0062,
      rateBreathDepth: 0.0024,
      bloomRampSec: 5.0
    },
    silenceGravity: {
      enabled: true,
      fadeOutStartSec: 25.45,
      silenceStartSec: 26.55,
      silenceEndSec: 29.292,
      reentryEndSec: 0.85
    },
    shaderParams: {
      slitGapPx: 10,
      outerMarginRatio: 0.02,
      parallaxScaleMax: 0.0055
    }
  };

  const rootEl = document.getElementById("burst-stage-root");
  if (!rootEl) return;

  const isStandalone = rootEl.dataset.stageContext === "standalone";
  const manifestUrl = rootEl.dataset.manifestUrl || "data/bursts.json";
  const workId = rootEl.dataset.burstId || "burst_01";

  const state = {
    config: FALLBACK_CONFIG,
    mode: "triptych",
    isMobileLayout: false,
    sideFxIndex: 0,
    desyncIndex: 0,
    phaseModeIndex: 0,
    muted: true,
    usingDedicatedSides: true,
    sideStreamsLoaded: false,
    rendererType: "none",
    videoReady: false,
    stageInView: true,

    sideVisCurrent: 1.0,
    sideVisTarget: 1.0,
    sideVisStart: 1.0,
    sideVisStartTime: 0,

    parallaxTarget: 0.0,
    parallaxCurrent: 0.0,

    visualLoopCount: 0,
    lastCenterTime: 0,

    uiTimer: null,
    hintTimer: null,
    lastSyncCheck: 0,
    frameCount: 0,
    startTimeMs: performance.now(),
    audioPulseSmooth: 0.0,
    leftBreathSmooth: 0.0,
    rightBreathSmooth: 0.0,

    videos: { center: null, left: null, right: null },
    audioEngine: null,
    gl: null,
    vao: null,
    programs: {},
    textures: {}
  };

  const dom = {
    root: rootEl,
    posterBackdrop: document.getElementById("poster-backdrop"),
    canvas: document.getElementById("stage-canvas"),
    slitLeft: document.getElementById("slit-left"),
    slitRight: document.getElementById("slit-right"),
    loadingVeil: document.getElementById("loading-veil"),
    metaTitle: document.getElementById("stage-work-code"),
    metaHint: document.getElementById("stage-hint"),
    btnMode: document.getElementById("btn-mode"),
    btnSound: document.getElementById("btn-sound"),
    btnPhaseMode: document.getElementById("btn-phase-mode"),
    btnFx: document.getElementById("btn-fx"),
    btnDesync: document.getElementById("btn-desync"),
    btnFullscreen: document.getElementById("btn-fullscreen"),
    bloomDot: document.getElementById("bloom-dot"),
    modeLabel: document.querySelector('[data-role="mode-label"]'),
    soundLabel: document.querySelector('[data-role="sound-label"]'),
    phaseModeLabel: document.querySelector('[data-role="phase-mode-label"]'),
    fxLabel: document.querySelector('[data-role="fx-label"]'),
    desyncLabel: document.querySelector('[data-role="desync-label"]'),
    fsLabel: document.querySelector('[data-role="fs-label"]')
  };

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function wrapTime(t, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    let w = t % duration;
    if (w < 0) w += duration;
    return w;
  }

  function signedCircularError(target, current, duration) {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    let diff = wrapTime(target - current, duration);
    if (diff > duration * 0.5) diff -= duration;
    return diff;
  }

  function getDesyncPresets() {
    return state.config.desyncPresets || DEFAULT_DESYNC_PRESETS;
  }

  function getCurrentDesyncPreset() {
    const presets = getDesyncPresets();
    return presets[state.desyncIndex % presets.length];
  }

  function getCurrentDesyncOffsets() {
    const p = getCurrentDesyncPreset();
    if (p.avLinked && state.audioEngine) {
      const targets = state.audioEngine.getPhaseTargets();
      return {
        avLinked: true,
        left: Math.abs(targets.offsetLeftSec),
        right: Math.abs(targets.offsetRightSec)
      };
    }
    return { avLinked: false, left: p.left || 0, right: p.right || 0 };
  }

  function getCurrentSideFx() {
    const opts = state.config.sideFxOptions || ["CUDA", "VOID", "RAW"];
    return opts[state.sideFxIndex % opts.length];
  }

  function getCurrentPhaseMode() {
    const opts = state.config.phaseModeOptions || ["BLOOM", "LOCK", "TRIAD", "DRIFT"];
    return opts[state.phaseModeIndex % opts.length];
  }

  function computeIsMobile() {
    const rect = dom.root.getBoundingClientRect();
    const w = rect.width || window.innerWidth;
    const h = rect.height || window.innerHeight;
    return w < 900 || h > w;
  }

  function getEffectiveMode() {
    return state.isMobileLayout ? "slit" : state.mode;
  }

  function flashHint(text, durationMs) {
    if (!dom.metaHint) return;
    dom.metaHint.textContent = text;
    dom.metaHint.classList.add("is-visible");
    if (state.hintTimer) clearTimeout(state.hintTimer);
    state.hintTimer = setTimeout(() => {
      dom.metaHint.classList.remove("is-visible");
    }, durationMs || 3400);
  }

  async function loadConfig() {
    let cfg = Object.assign({}, FALLBACK_CONFIG);
    try {
      const res = await fetch(manifestUrl, { cache: "no-store" });
      if (res.ok) {
        const manifest = await res.json();
        const work = (manifest.works || []).find((w) => w.id === workId) || (manifest.works || [])[0];
        if (work) {
          const params = new URLSearchParams(window.location.search);
          const forceR2 = params.get("media") === "r2";
          const forceLocal = params.get("media") === "local";
          const host = window.location.hostname || "";
          const localHosts = manifest.localHosts || ["127.0.0.1", "localhost"];
          const useLocal = !forceR2 && (forceLocal || localHosts.includes(host));
          const prefix = (useLocal && work.localPrefix) ? work.localPrefix : work.r2Prefix;
          const files = work.files || {};

          cfg = Object.assign({}, FALLBACK_CONFIG, {
            title: work.title || FALLBACK_CONFIG.title,
            statement: work.statement || FALLBACK_CONFIG.statement,
            videoUrl: prefix + "/" + (files.video || "center_web_1080x1920.mp4"),
            leftVideoUrl: prefix + "/" + (files.leftVideo || "left_mercury_720x1280.mp4"),
            rightVideoUrl: prefix + "/" + (files.rightVideo || "right_prism_720x1280.mp4"),
            audioUrl: prefix + "/" + (files.audio || "master_audio.flac"),
            audioFallbackUrl: prefix + "/" + (files.audioFallback || "master_audio.m4a"),
            posterUrl: prefix + "/" + (files.poster || "poster.jpg"),
            defaults: Object.assign({}, FALLBACK_CONFIG.defaults, work.defaults || {}),
            phaseShift: Object.assign({}, FALLBACK_CONFIG.phaseShift, work.phaseShift || {}),
            silenceGravity: Object.assign({}, FALLBACK_CONFIG.silenceGravity, work.silenceGravity || {})
          });
        }
      }
    } catch (_err) {
      // Fall back to default R2 URLs
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "slit" || params.get("mode") === "triptych") {
      cfg.defaults.mode = params.get("mode");
    }
    if (params.get("phase")) {
      const pReq = params.get("phase").toUpperCase();
      if (cfg.phaseModeOptions.includes(pReq)) cfg.defaults.phaseMode = pReq;
    }
    if (params.get("fx")) {
      const fxReq = params.get("fx").toUpperCase();
      if (cfg.sideFxOptions.includes(fxReq)) cfg.defaults.sideFx = fxReq;
    }

    state.config = cfg;
    state.mode = cfg.defaults.mode === "slit" ? "slit" : "triptych";
    state.muted = cfg.defaults.muted !== false;
    state.usingDedicatedSides = Boolean(cfg.leftVideoUrl && cfg.rightVideoUrl);

    const fxIdx = cfg.sideFxOptions.indexOf(cfg.defaults.sideFx);
    state.sideFxIndex = fxIdx >= 0 ? fxIdx : 0;

    const pIdx = cfg.phaseModeOptions.indexOf(cfg.defaults.phaseMode);
    state.phaseModeIndex = pIdx >= 0 ? pIdx : 0;

    const dIdx = cfg.desyncPresets.findIndex((p) => p.id === cfg.defaults.desyncPreset);
    state.desyncIndex = dIdx >= 0 ? dIdx : 0;

    if (dom.metaTitle) dom.metaTitle.textContent = cfg.title;
    if (dom.posterBackdrop && cfg.posterUrl) {
      dom.posterBackdrop.style.backgroundImage = 'url("' + cfg.posterUrl + '")';
    }
  }

  function createVideoElement(src) {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.loop = true;
    v.muted = true;
    v.playsInline = true;
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    v.preload = "auto";
    if (src) v.src = src;
    return v;
  }

  function safePlay(video) {
    if (!video || !video.src) return;
    const p = video.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }

  function ensureSideStreamsLoaded() {
    if (state.sideStreamsLoaded || state.isMobileLayout) return;
    const cfg = state.config;
    const fx = getCurrentSideFx();
    const useRaw = fx === "RAW" || !state.usingDedicatedSides;
    state.videos.left.src = useRaw ? cfg.videoUrl : cfg.leftVideoUrl;
    state.videos.right.src = useRaw ? cfg.videoUrl : cfg.rightVideoUrl;
    state.videos.left.load();
    state.videos.right.load();
    safePlay(state.videos.left);
    safePlay(state.videos.right);
    state.sideStreamsLoaded = true;
  }

  function updateSideVideoSourcesForFx() {
    if (!state.sideStreamsLoaded || !state.usingDedicatedSides) return;
    const cfg = state.config;
    const wantRaw = getCurrentSideFx() === "RAW";
    const wantL = wantRaw ? cfg.videoUrl : cfg.leftVideoUrl;
    const wantR = wantRaw ? cfg.videoUrl : cfg.rightVideoUrl;
    if ((state.videos.left.getAttribute("src") || "") !== wantL) {
      state.videos.left.src = wantL;
      state.videos.left.load();
      safePlay(state.videos.left);
    }
    if ((state.videos.right.getAttribute("src") || "") !== wantR) {
      state.videos.right.src = wantR;
      state.videos.right.load();
      safePlay(state.videos.right);
    }
    syncAllStreams(true);
  }

  function initVideosAndAudio() {
    const cfg = state.config;
    const vCenter = createVideoElement(cfg.videoUrl);
    const vLeft = createVideoElement("");
    const vRight = createVideoElement("");
    state.videos.center = vCenter;
    state.videos.left = vLeft;
    state.videos.right = vRight;

    // Center-first priority: start Center immediately; kick off CUDA side streams
    // the moment Center's first frame is decoded (or after 700ms fallback)
    let sideTimer = null;
    const startSidesOnceReady = () => {
      if (sideTimer) {
        clearTimeout(sideTimer);
        sideTimer = null;
      }
      if (!state.isMobileLayout && getEffectiveMode() === "triptych") {
        ensureSideStreamsLoaded();
      }
    };

    const markReady = () => {
      if (vCenter.readyState >= 2 && !state.videoReady) {
        state.videoReady = true;
        if (dom.loadingVeil) dom.loadingVeil.classList.add("is-ready");
        if (dom.posterBackdrop) dom.posterBackdrop.classList.add("is-ready");
        startSidesOnceReady();
        syncAllStreams(true);
      }
    };

    vCenter.addEventListener("loadeddata", markReady);
    vCenter.addEventListener("canplay", markReady);
    vLeft.addEventListener("loadedmetadata", () => syncAllStreams(true));
    vRight.addEventListener("loadedmetadata", () => syncAllStreams(true));

    vCenter.load();
    safePlay(vCenter);
    sideTimer = setTimeout(startSidesOnceReady, 700);

    if (window.BurstAudioEngine && cfg.audioUrl) {
      const offsets = getCurrentDesyncOffsets();
      state.audioEngine = new window.BurstAudioEngine({
        audioUrl: cfg.audioUrl,
        audioFallbackUrl: cfg.audioFallbackUrl,
        initialMode: getCurrentPhaseMode(),
        phaseShift: cfg.phaseShift,
        silenceGravity: cfg.silenceGravity
      });
      state.audioEngine.setVisualDesync(offsets.left, offsets.right);
      state.audioEngine.preload();
    }
  }

  function servoVideoToTarget(video, targetSec, dur, baseRate, forceHardSeek) {
    if (!video || video.readyState < 1 || !Number.isFinite(dur) || dur <= 0) return;
    const nominalRate = Number.isFinite(baseRate) ? baseRate : 1.0;
    const err = signedCircularError(targetSec, video.currentTime, dur);
    const absErr = Math.abs(err);

    if (forceHardSeek || absErr > 0.36) {
      try {
        video.currentTime = wrapTime(targetSec, dur);
        video.playbackRate = nominalRate;
      } catch (_e) {}
    } else if (absErr > 0.015) {
      video.playbackRate = clamp(nominalRate + err * 0.52, nominalRate - 0.048, nominalRate + 0.048);
    } else if (Math.abs(video.playbackRate - nominalRate) > 0.0005) {
      video.playbackRate = nominalRate;
    }
  }

  function syncAllStreams(forceHardSeek) {
    const vC = state.videos.center;
    if (!vC || vC.readyState < 1 || !Number.isFinite(vC.duration) || vC.duration <= 0) return;
    const durC = vC.duration;
    const ae = state.audioEngine;

    if (ae && ae.playing && !ae.muted && !ae.failed) {
      const audioPos = ae.getMasterTime();
      if (audioPos !== null) servoVideoToTarget(vC, audioPos, durC, 1.0, forceHardSeek);
    } else if (vC.playbackRate !== 1.0) {
      vC.playbackRate = 1.0;
    }

    const effectiveMode = getEffectiveMode();
    const needSides = !state.isMobileLayout && (effectiveMode === "triptych" || state.sideVisCurrent > 0.01);
    if (!needSides || !state.sideStreamsLoaded) return;

    const vL = state.videos.left;
    const vR = state.videos.right;
    const preset = getCurrentDesyncPreset();
    const fx = getCurrentSideFx();
    const durL = Number.isFinite(vL.duration) && vL.duration > 0 ? vL.duration : durC;
    const durR = Number.isFinite(vR.duration) && vR.duration > 0 ? vR.duration : durC;

    if (preset.avLinked && ae) {
      const targets = ae.getPhaseTargets();
      servoVideoToTarget(vL, targets.left, durL, targets.rateLeft, forceHardSeek);
      servoVideoToTarget(vR, targets.right, durR, targets.rateRight, forceHardSeek);
    } else {
      const offL = preset.left || 0;
      const offR = preset.right || 0;
      if (offL === 0 && offR === 0 && (fx === "RAW" || !state.usingDedicatedSides)) return;
      servoVideoToTarget(vL, wrapTime(vC.currentTime - offL, durL), durL, 1.0, forceHardSeek);
      servoVideoToTarget(vR, wrapTime(vC.currentTime + offR, durR), durR, 1.0, forceHardSeek);
    }

    if (vL.paused && !vC.paused) safePlay(vL);
    if (vR.paused && !vC.paused) safePlay(vR);
  }

  /* ---- WebGL2 Setup ---- */
  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error("Shader compile error: " + info);
    }
    return shader;
  }

  function createProgram(gl, vertSrc, fragSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog);
      gl.deleteProgram(prog);
      throw new Error("Program link error: " + info);
    }
    return {
      program: prog,
      uniforms: {
        uTex: gl.getUniformLocation(prog, "uTex"),
        uTexelSize: gl.getUniformLocation(prog, "uTexelSize"),
        uTime: gl.getUniformLocation(prog, "uTime"),
        uOpacity: gl.getUniformLocation(prog, "uOpacity"),
        uParallax: gl.getUniformLocation(prog, "uParallax"),
        uPanelSide: gl.getUniformLocation(prog, "uPanelSide"),
        uScale: gl.getUniformLocation(prog, "uScale"),
        uBoost: gl.getUniformLocation(prog, "uBoost"),
        uAudioPulse: gl.getUniformLocation(prog, "uAudioPulse")
      }
    };
  }

  function createVideoTexture(gl) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return tex;
  }

  function initWebGL2() {
    if (!dom.canvas || !window.BURST_SHADERS) return false;
    const gl = dom.canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: true
    });
    if (!gl) return false;

    try {
      const S = window.BURST_SHADERS;
      state.programs.center = createProgram(gl, S.VERTEX_SHADER_SRC, S.PASS_CENTER);
      state.programs.sideCuda = createProgram(gl, S.VERTEX_SHADER_SRC, S.PASS_SIDE_CUDA);
      state.programs.mercury = createProgram(gl, S.VERTEX_SHADER_SRC, S.PASS_BLACK_MERCURY);
      state.programs.prism = createProgram(gl, S.VERTEX_SHADER_SRC, S.PASS_PRISM_WHITE);
      state.vao = gl.createVertexArray();
      state.textures.center = createVideoTexture(gl);
      state.textures.left = createVideoTexture(gl);
      state.textures.right = createVideoTexture(gl);
      state.gl = gl;
      state.rendererType = "webgl2";
      return true;
    } catch (err) {
      console.error("WebGL2 init failed:", err);
      return false;
    }
  }

  function computeLayout(cssW, cssH) {
    const aspect = 9 / 16;
    if (state.isMobileLayout) {
      let panelH = cssH;
      let panelW = panelH * aspect;
      if (panelW > cssW) {
        panelW = cssW;
        panelH = panelW / aspect;
      }
      const x = (cssW - panelW) * 0.5;
      const y = (cssH - panelH) * 0.5;
      return { panelW, panelH, slitGap: 0, y, centerX: x, leftX: x - panelW, rightX: x + panelW };
    }

    const marginRatio = (state.config.shaderParams && state.config.shaderParams.outerMarginRatio) || 0.02;
    const slitGap = (state.config.shaderParams && state.config.shaderParams.slitGapPx) || 10;
    const availW = cssW * (1 - marginRatio * 2);
    const availH = cssH * (1 - marginRatio * 2);
    const maxPanelW = (availW - slitGap * 2) / 3;
    const panelH = Math.min(availH, maxPanelW / aspect);
    const panelW = panelH * aspect;
    const centerX = (cssW - panelW) * 0.5;
    const leftX = centerX - slitGap - panelW;
    const rightX = centerX + panelW + slitGap;
    const y = (cssH - panelH) * 0.5;
    return { panelW, panelH, slitGap, y, centerX, leftX, rightX };
  }

  function resizeCanvas() {
    const prevMobile = state.isMobileLayout;
    state.isMobileLayout = computeIsMobile();
    document.body.classList.toggle("is-mobile", state.isMobileLayout);

    if (prevMobile !== state.isMobileLayout) {
      if (!state.isMobileLayout && state.mode === "triptych" && state.videoReady) {
        ensureSideStreamsLoaded();
      }
      startSideTransition(getEffectiveMode() === "triptych" ? 1.0 : 0.0, true);
      updateControlsUI();
    }

    if (state.rendererType === "webgl2" && dom.canvas) {
      const rect = dom.root.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor((rect.width || window.innerWidth) * dpr));
      const h = Math.max(1, Math.floor((rect.height || window.innerHeight) * dpr));
      if (dom.canvas.width !== w || dom.canvas.height !== h) {
        dom.canvas.width = w;
        dom.canvas.height = h;
      }
    }
  }

  function updateSlitGuides(layout, sideVis, parallax, audioPulse) {
    if (!dom.slitLeft || !dom.slitRight) return;
    if (state.isMobileLayout || sideVis <= 0.02) {
      dom.slitLeft.style.opacity = "0";
      dom.slitRight.style.opacity = "0";
      return;
    }
    const leftGuideX = layout.centerX - layout.slitGap * 0.5;
    const rightGuideX = layout.centerX + layout.panelW + layout.slitGap * 0.5;
    const baseOpacity = 0.20 * sideVis + audioPulse * 0.18 * sideVis;
    dom.slitLeft.style.left = leftGuideX.toFixed(1) + "px";
    dom.slitLeft.style.top = layout.y.toFixed(1) + "px";
    dom.slitLeft.style.height = layout.panelH.toFixed(1) + "px";
    dom.slitLeft.style.opacity = clamp(baseOpacity - parallax * 0.20 * sideVis, 0.05, 0.54).toFixed(3);

    dom.slitRight.style.left = rightGuideX.toFixed(1) + "px";
    dom.slitRight.style.top = layout.y.toFixed(1) + "px";
    dom.slitRight.style.height = layout.panelH.toFixed(1) + "px";
    dom.slitRight.style.opacity = clamp(baseOpacity + parallax * 0.20 * sideVis, 0.05, 0.54).toFixed(3);
  }

  function uploadVideoTexture(gl, tex, video) {
    if (!video || video.readyState < 2) return false;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    return true;
  }

  function drawPanel(gl, progObj, tex, rectPx, canvasH, texW, texH, uniforms) {
    const x = Math.round(rectPx.x);
    const yBottom = Math.round(canvasH - (rectPx.y + rectPx.h));
    const w = Math.max(1, Math.round(rectPx.w));
    const h = Math.max(1, Math.round(rectPx.h));
    gl.viewport(x, yBottom, w, h);
    gl.scissor(x, yBottom, w, h);
    gl.useProgram(progObj.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(progObj.uniforms.uTex, 0);
    gl.uniform2f(progObj.uniforms.uTexelSize, 1.0 / Math.max(texW, 1), 1.0 / Math.max(texH, 1));
    gl.uniform1f(progObj.uniforms.uTime, uniforms.time);
    gl.uniform1f(progObj.uniforms.uOpacity, uniforms.opacity);
    gl.uniform1f(progObj.uniforms.uParallax, uniforms.parallax);
    gl.uniform1f(progObj.uniforms.uPanelSide, uniforms.side);
    gl.uniform1f(progObj.uniforms.uScale, uniforms.scale);
    gl.uniform1f(progObj.uniforms.uBoost, uniforms.boost);
    if (progObj.uniforms.uAudioPulse) gl.uniform1f(progObj.uniforms.uAudioPulse, uniforms.audioPulse || 0.0);
    gl.bindVertexArray(state.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function selectSidePrograms() {
    const fx = getCurrentSideFx();
    const boost = fx === "VOID" ? 1.0 : 0.0;
    if (state.usingDedicatedSides) {
      return {
        left: { prog: state.programs.sideCuda, boost },
        right: { prog: state.programs.sideCuda, boost }
      };
    }
    if (fx === "RAW") {
      return {
        left: { prog: state.programs.sideCuda, boost: 0.0 },
        right: { prog: state.programs.sideCuda, boost: 0.0 }
      };
    }
    return {
      left: { prog: state.programs.mercury, boost },
      right: { prog: state.programs.prism, boost }
    };
  }

  function renderFrame(nowMs) {
    requestAnimationFrame(renderFrame);

    const timeSec = (nowMs - state.startTimeMs) * 0.001;
    const vC = state.videos.center;

    const audioClockActive = Boolean(
      state.audioEngine && state.audioEngine.playing && !state.audioEngine.muted && !state.audioEngine.failed
    );
    if (!audioClockActive && vC && Number.isFinite(vC.duration) && vC.duration > 2.0) {
      if (state.lastCenterTime > vC.duration - 2.0 && vC.currentTime < 2.0) {
        state.visualLoopCount += 1;
      }
      state.lastCenterTime = vC.currentTime;
    }

    let targetAudioPulse = 0.0;
    let targetLeftBreath = 0.0;
    let targetRightBreath = 0.0;
    if (state.audioEngine) {
      const energy = state.audioEngine.tick(
        timeSec,
        vC ? vC.currentTime : 0,
        vC && Number.isFinite(vC.duration) ? vC.duration : 29.291667,
        state.visualLoopCount
      );
      if (audioClockActive) state.visualLoopCount = state.audioEngine.loopCount;
      targetAudioPulse = clamp(energy.low * 0.7 + energy.high * 0.65, 0.0, 1.0);
      targetLeftBreath = energy.leftPresence || 0.0;
      targetRightBreath = energy.rightPresence || 0.0;
      if (dom.bloomDot) {
        const b = state.audioEngine.bloomAmount;
        dom.bloomDot.style.opacity = !state.muted && b > 0.02 ? (0.25 + b * 0.75).toFixed(2) : "0.14";
        dom.bloomDot.classList.toggle("is-blooming", !state.muted && b > 0.2);
      }
    }

    state.audioPulseSmooth += (targetAudioPulse - state.audioPulseSmooth) * 0.18;
    state.leftBreathSmooth += (targetLeftBreath - state.leftBreathSmooth) * 0.08;
    state.rightBreathSmooth += (targetRightBreath - state.rightBreathSmooth) * 0.08;

    if (nowMs - state.lastSyncCheck >= 200) {
      state.lastSyncCheck = nowMs;
      syncAllStreams(false);
    }

    // Save GPU when hero stage is scrolled off-screen (audio & phase clocks keep running)
    if (!state.stageInView) return;

    const transMs = (state.config.defaults && state.config.defaults.transitionMs) || 450;
    if (state.sideVisCurrent !== state.sideVisTarget) {
      const t = clamp((nowMs - state.sideVisStartTime) / transMs, 0, 1);
      state.sideVisCurrent = state.sideVisStart + (state.sideVisTarget - state.sideVisStart) * easeInOutCubic(t);
      if (t >= 1) state.sideVisCurrent = state.sideVisTarget;
    }

    const targetP = state.isMobileLayout ? 0.0 : state.parallaxTarget;
    state.parallaxCurrent += (targetP - state.parallaxCurrent) * 0.08;

    const rect = dom.root.getBoundingClientRect();
    const cssW = rect.width || window.innerWidth;
    const cssH = rect.height || window.innerHeight;
    const layout = computeLayout(cssW, cssH);
    updateSlitGuides(layout, state.sideVisCurrent, state.parallaxCurrent, state.audioPulseSmooth);

    if (state.rendererType !== "webgl2" || !state.gl) return;
    if (!vC || vC.readyState < 2) return;

    const gl = state.gl;
    const dpr = dom.canvas.width / Math.max(cssW, 1);
    const canvasW = dom.canvas.width;
    const canvasH = dom.canvas.height;

    if (!state.videoReady) {
      state.videoReady = true;
      if (dom.loadingVeil) dom.loadingVeil.classList.add("is-ready");
      if (dom.posterBackdrop) dom.posterBackdrop.classList.add("is-ready");
    }

    if (!uploadVideoTexture(gl, state.textures.center, vC)) return;

    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.clearColor(0.0, 0.0, 0.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const texW = vC.videoWidth || 1080;
    const texH = vC.videoHeight || 1920;
    const maxBreath = (state.config.shaderParams && state.config.shaderParams.parallaxScaleMax) || 0.0055;

    gl.enable(gl.SCISSOR_TEST);

    if (state.sideVisCurrent > 0.002 && !state.isMobileLayout) {
      const offsets = getCurrentDesyncOffsets();
      const fx = getCurrentSideFx();
      const useSeparate = offsets.avLinked || offsets.left > 0 || offsets.right > 0 || (state.usingDedicatedSides && fx !== "RAW");

      let leftTex = state.textures.center;
      let rightTex = state.textures.center;
      let leftW = texW, leftH = texH, rightW = texW, rightH = texH;

      if (useSeparate) {
        if (uploadVideoTexture(gl, state.textures.left, state.videos.left)) {
          leftTex = state.textures.left;
          leftW = state.videos.left.videoWidth || texW;
          leftH = state.videos.left.videoHeight || texH;
        }
        if (uploadVideoTexture(gl, state.textures.right, state.videos.right)) {
          rightTex = state.textures.right;
          rightW = state.videos.right.videoWidth || texW;
          rightH = state.videos.right.videoHeight || texH;
        }
      }

      const sideProgs = selectSidePrograms();
      const scaleL = clamp(1.0 - state.parallaxCurrent * maxBreath - (1.0 - state.sideVisCurrent) * 0.012, 0.98, 1.006);
      const scaleR = clamp(1.0 + state.parallaxCurrent * maxBreath - (1.0 - state.sideVisCurrent) * 0.012, 0.98, 1.006);

      drawPanel(
        gl,
        sideProgs.left.prog,
        leftTex,
        { x: layout.leftX * dpr, y: layout.y * dpr, w: layout.panelW * dpr, h: layout.panelH * dpr },
        canvasH,
        leftW,
        leftH,
        {
          time: timeSec,
          opacity: state.sideVisCurrent,
          parallax: state.parallaxCurrent,
          side: -1.0,
          scale: scaleL,
          boost: sideProgs.left.boost,
          audioPulse: clamp(state.audioPulseSmooth * 0.65 + state.leftBreathSmooth * 0.55, 0.0, 1.2)
        }
      );

      drawPanel(
        gl,
        sideProgs.right.prog,
        rightTex,
        { x: layout.rightX * dpr, y: layout.y * dpr, w: layout.panelW * dpr, h: layout.panelH * dpr },
        canvasH,
        rightW,
        rightH,
        {
          time: timeSec,
          opacity: state.sideVisCurrent,
          parallax: state.parallaxCurrent,
          side: 1.0,
          scale: scaleR,
          boost: sideProgs.right.boost,
          audioPulse: clamp(state.audioPulseSmooth * 0.65 + state.rightBreathSmooth * 0.55, 0.0, 1.2)
        }
      );
    }

    drawPanel(
      gl,
      state.programs.center,
      state.textures.center,
      { x: layout.centerX * dpr, y: layout.y * dpr, w: layout.panelW * dpr, h: layout.panelH * dpr },
      canvasH,
      texW,
      texH,
      {
        time: timeSec,
        opacity: 1.0,
        parallax: state.parallaxCurrent,
        side: 0.0,
        scale: 1.0,
        boost: 0.0,
        audioPulse: state.audioPulseSmooth
      }
    );

    gl.disable(gl.SCISSOR_TEST);
    state.frameCount += 1;
  }

  /* ---- Controls & Interactions ---- */
  function startSideTransition(targetVal, immediate) {
    if (immediate) {
      state.sideVisCurrent = targetVal;
      state.sideVisTarget = targetVal;
      state.sideVisStart = targetVal;
      state.sideVisStartTime = performance.now();
      return;
    }
    state.sideVisStart = state.sideVisCurrent;
    state.sideVisTarget = targetVal;
    state.sideVisStartTime = performance.now();
  }

  function setMode(nextMode, immediate) {
    if (nextMode !== "triptych" && nextMode !== "slit") return;
    state.mode = nextMode;
    document.body.classList.toggle("mode-triptych", nextMode === "triptych");
    document.body.classList.toggle("mode-slit", nextMode === "slit");
    if (nextMode === "triptych" && !state.isMobileLayout) ensureSideStreamsLoaded();
    startSideTransition(getEffectiveMode() === "triptych" ? 1.0 : 0.0, Boolean(immediate));
    if (nextMode === "triptych") syncAllStreams(true);
    updateControlsUI();
  }

  async function toggleSound() {
    const nextMuted = !state.muted;
    state.muted = nextMuted;
    document.body.classList.toggle("is-muted", state.muted);
    updateControlsUI();

    const vC = state.videos.center;
    if (vC && vC.paused) safePlay(vC);

    if (!nextMuted) {
      if (state.audioEngine && !state.audioEngine.failed) {
        if (vC) vC.muted = true;
        const ok = await state.audioEngine.enable(vC ? vC.currentTime : 0, state.visualLoopCount);
        if (ok) {
          const modeLabel = getCurrentPhaseMode();
          flashHint(
            modeLabel === "BLOOM"
              ? "HEADPHONES RECOMMENDED · LOOP 1 MICRO-LOCK → LOOP 2+ AV PHASE SHIFT"
              : "HEADPHONES RECOMMENDED · PHASE " + modeLabel + " (AV-LOCKED + SILENCE GRAVITY)",
            3800
          );
          return;
        }
      }
      if (vC) {
        vC.muted = false;
        safePlay(vC);
      }
    } else {
      if (state.audioEngine) state.audioEngine.mute();
      if (vC) vC.muted = true;
    }
  }

  function cyclePhaseMode() {
    const opts = state.config.phaseModeOptions;
    state.phaseModeIndex = (state.phaseModeIndex + 1) % opts.length;
    const nextMode = getCurrentPhaseMode();
    if (state.audioEngine) {
      state.audioEngine.setMode(nextMode, state.videos.center ? state.videos.center.currentTime : 0);
    }
    const modeDesc = {
      BLOOM: "PHASE: BLOOM — LOOP 1 MICRO-LOCK → LOOP 2+ AV PHASE SHIFT",
      LOCK: "PHASE: LOCK — SINGLE LOSSLESS MASTER STREAM",
      TRIAD: "PHASE: TRIAD — 3-PANEL SPATIAL CANON",
      DRIFT: "PHASE: DRIFT — AV-LOCKED PHASE SHIFT + SILENCE GRAVITY"
    };
    flashHint(modeDesc[nextMode] || ("PHASE: " + nextMode), 3000);
    syncAllStreams(false);
    updateControlsUI();
  }

  function cycleSideFx() {
    const opts = state.config.sideFxOptions;
    state.sideFxIndex = (state.sideFxIndex + 1) % opts.length;
    updateSideVideoSourcesForFx();
    updateControlsUI();
  }

  function cycleDesync() {
    const presets = getDesyncPresets();
    state.desyncIndex = (state.desyncIndex + 1) % presets.length;
    const preset = getCurrentDesyncPreset();
    const offsets = getCurrentDesyncOffsets();
    if (state.audioEngine && !preset.avLinked) {
      state.audioEngine.setVisualDesync(offsets.left, offsets.right);
    }
    const desyncDesc = {
      PHASE: "TIME: PHASE — 3-PANEL 1:1 AV-LOCKED PHASE SHIFT",
      SYNC: "TIME: SYNC — 3-PANEL LOCKED IN UNISON",
      MICRO: "TIME: MICRO — FIXED MICRO-OFFSET DEPTH",
      ASYM: "TIME: ASYM — FIXED ASYMMETRIC CANON"
    };
    flashHint(desyncDesc[preset.id] || ("TIME: " + preset.label), 2800);
    syncAllStreams(true);
    updateControlsUI();
  }

  function toggleFullscreen() {
    const target = isStandalone ? document.documentElement : dom.root;
    if (!document.fullscreenElement) {
      if (target.requestFullscreen) target.requestFullscreen().catch(() => {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  function updateControlsUI() {
    const effective = getEffectiveMode();
    if (dom.modeLabel) dom.modeLabel.textContent = effective === "triptych" ? "3-PANEL" : "SLIT";
    if (dom.btnMode) dom.btnMode.classList.toggle("is-active", effective === "triptych");
    if (dom.soundLabel) dom.soundLabel.textContent = state.muted ? "SOUND OFF" : "SOUND ON";
    if (dom.btnSound) dom.btnSound.classList.toggle("is-active", !state.muted);
    if (dom.phaseModeLabel) dom.phaseModeLabel.textContent = "PHASE: " + getCurrentPhaseMode();
    if (dom.btnPhaseMode) dom.btnPhaseMode.classList.toggle("is-active", getCurrentPhaseMode() !== "LOCK");
    if (dom.fxLabel) dom.fxLabel.textContent = "OPTICS: " + getCurrentSideFx();
    if (dom.desyncLabel) dom.desyncLabel.textContent = "TIME: " + getCurrentDesyncPreset().label;
    if (dom.fsLabel) dom.fsLabel.textContent = document.fullscreenElement ? "EXIT FS" : "FULLSCREEN";
  }

  function revealUI() {
    document.body.classList.remove("ui-hidden");
    if (state.uiTimer) clearTimeout(state.uiTimer);
    const hideMs = (state.config.defaults && state.config.defaults.uiAutoHideMs) || 3200;
    state.uiTimer = setTimeout(() => {
      if (!state.muted && (isStandalone || window.scrollY < 40)) {
        document.body.classList.add("ui-hidden");
      }
    }, hideMs);
  }

  function bindEvents() {
    if (dom.btnMode) dom.btnMode.addEventListener("click", (e) => { e.stopPropagation(); setMode(state.mode === "triptych" ? "slit" : "triptych", false); revealUI(); });
    if (dom.btnSound) dom.btnSound.addEventListener("click", (e) => { e.stopPropagation(); toggleSound(); revealUI(); });
    if (dom.btnPhaseMode) dom.btnPhaseMode.addEventListener("click", (e) => { e.stopPropagation(); cyclePhaseMode(); revealUI(); });
    if (dom.btnFx) dom.btnFx.addEventListener("click", (e) => { e.stopPropagation(); cycleSideFx(); revealUI(); });
    if (dom.btnDesync) dom.btnDesync.addEventListener("click", (e) => { e.stopPropagation(); cycleDesync(); revealUI(); });
    if (dom.btnFullscreen) dom.btnFullscreen.addEventListener("click", (e) => { e.stopPropagation(); toggleFullscreen(); revealUI(); });

    dom.root.addEventListener("click", (e) => {
      if (e.target.closest(".control-bar, .scroll-cue, a, button")) return;
      toggleSound();
      revealUI();
    });

    window.addEventListener("mousemove", (e) => {
      if (!state.isMobileLayout && window.innerWidth > 0) {
        state.parallaxTarget = clamp((e.clientX / window.innerWidth) * 2 - 1, -1, 1);
      }
      revealUI();
    }, { passive: true });

    window.addEventListener("touchstart", revealUI, { passive: true });
    window.addEventListener("resize", resizeCanvas);
    document.addEventListener("fullscreenchange", () => {
      resizeCanvas();
      updateControlsUI();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) syncAllStreams(true);
    });

    if ("IntersectionObserver" in window && !isStandalone) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            state.stageInView = entry.isIntersecting;
            if (entry.isIntersecting) syncAllStreams(false);
          });
        },
        { threshold: 0.02 }
      );
      io.observe(dom.root);
    }

    window.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!state.stageInView && !isStandalone) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const k = e.key;
      if (k === "3") { setMode("triptych", false); revealUI(); }
      else if (k === "1") { setMode("slit", false); revealUI(); }
      else if (k === "m" || k === "M") { toggleSound(); revealUI(); }
      else if (k === "p" || k === "P" || k === "a" || k === "A") { cyclePhaseMode(); revealUI(); }
      else if (k === "f" && !e.shiftKey) { cycleSideFx(); revealUI(); }
      else if (k === "F" && e.shiftKey) { e.preventDefault(); toggleFullscreen(); revealUI(); }
      else if (k === "d" || k === "D") { cycleDesync(); revealUI(); }
    });
  }

  window.__BURST_STAGE__ = {
    getStatus: function () {
      const vC = state.videos.center;
      const vL = state.videos.left;
      const vR = state.videos.right;
      const preset = getCurrentDesyncPreset();
      const dur = (vC && Number.isFinite(vC.duration) && vC.duration > 0) ? vC.duration : 29.291667;
      const audioSt = state.audioEngine ? state.audioEngine.getStatus() : null;
      const vLTime = vL && Number.isFinite(vL.currentTime) ? Number(vL.currentTime.toFixed(3)) : null;
      const vCTime = vC && Number.isFinite(vC.currentTime) ? Number(vC.currentTime.toFixed(3)) : null;
      const vRTime = vR && Number.isFinite(vR.currentTime) ? Number(vR.currentTime.toFixed(3)) : null;
      return {
        rendererType: state.rendererType,
        mode: state.mode,
        effectiveMode: getEffectiveMode(),
        isMobileLayout: state.isMobileLayout,
        sideStreamsLoaded: state.sideStreamsLoaded,
        sideFx: getCurrentSideFx(),
        desyncPreset: preset.id,
        desyncAvLinked: Boolean(preset.avLinked),
        phaseMode: getCurrentPhaseMode(),
        muted: state.muted,
        videoReady: state.videoReady,
        videoUrl: state.config.videoUrl,
        frameCount: state.frameCount,
        visualLoopCount: state.visualLoopCount,
        videoTimes: {
          left: vLTime,
          center: vCTime,
          right: vRTime,
          avErrorLeftSec: (audioSt && vLTime !== null) ? Number(signedCircularError(audioSt.phases.left, vLTime, dur).toFixed(3)) : null,
          avErrorRightSec: (audioSt && vRTime !== null) ? Number(signedCircularError(audioSt.phases.right, vRTime, dur).toFixed(3)) : null
        },
        audio: audioSt
      };
    },
    setMode,
    setPhaseMode: function (modeName) {
      const idx = state.config.phaseModeOptions.indexOf(modeName);
      if (idx >= 0) {
        state.phaseModeIndex = idx;
        if (state.audioEngine) state.audioEngine.setMode(modeName, state.videos.center ? state.videos.center.currentTime : 0);
        syncAllStreams(false);
        updateControlsUI();
      }
    },
    toggleSound,
    revealUI,
    seek: function (sec, explicitLeftSec, explicitRightSec) {
      if (state.videos.center && Number.isFinite(sec)) {
        try {
          state.videos.center.currentTime = sec;
          if (state.audioEngine) state.audioEngine.resyncTo(sec, explicitLeftSec, explicitRightSec);
          syncAllStreams(true);
        } catch (_e) {}
      }
    }
  };

  async function boot() {
    await loadConfig();
    state.isMobileLayout = computeIsMobile();
    document.body.classList.toggle("is-mobile", state.isMobileLayout);
    document.body.classList.toggle("mode-triptych", state.mode === "triptych");
    document.body.classList.toggle("mode-slit", state.mode === "slit");
    document.body.classList.toggle("is-muted", state.muted);
    startSideTransition(getEffectiveMode() === "triptych" ? 1.0 : 0.0, true);

    initVideosAndAudio();
    initWebGL2();
    resizeCanvas();
    updateControlsUI();
    bindEvents();
    revealUI();
    requestAnimationFrame(renderFrame);
  }

  boot();
})();
