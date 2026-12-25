/* BURST Series — GLSL ES 3.00 Shader Suite (v2)
 * Clean, noise-free, flicker-free exhibition shaders:
 *   1. PASS_CENTER        — Faithful BT.709 9:16 master with delicate slit-seam optical guard
 *   2. PASS_SIDE_CUDA     — Dedicated CUDA side-stream presenter (CUDA / VOID modes + slit pulse)
 *   3. PASS_BLACK_MERCURY — Real-time WebGL2 fallback for single-stream setups
 *   4. PASS_PRISM_WHITE   — Real-time WebGL2 fallback for single-stream setups
 */
(function (global) {
  "use strict";

  const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

out vec2 vUv;

void main() {
  vec2 pos;
  if (gl_VertexID == 0) {
    pos = vec2(-1.0, -1.0);
  } else if (gl_VertexID == 1) {
    pos = vec2(1.0, -1.0);
  } else if (gl_VertexID == 2) {
    pos = vec2(-1.0, 1.0);
  } else {
    pos = vec2(1.0, 1.0);
  }
  vUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

  const FRAG_PASS_CENTER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uTime;
uniform float uOpacity;
uniform float uParallax;
uniform float uPanelSide;
uniform float uScale;
uniform float uBoost;
uniform float uAudioPulse;

void main() {
  vec2 uv = (vUv - 0.5) / max(uScale, 0.001) + 0.5;
  uv = clamp(uv, vec2(0.001), vec2(0.999));

  vec3 col = texture(uTex, uv).rgb;

  // Razor-clean optical edge guard along left/right slit boundaries
  float seamL = smoothstep(0.0, 0.008, vUv.x);
  float seamR = smoothstep(0.0, 0.008, 1.0 - vUv.x);
  float edgeProtect = mix(0.93, 1.0, seamL * seamR);

  col *= edgeProtect * uOpacity;
  fragColor = vec4(col, 1.0);
}
`;

  const FRAG_PASS_SIDE_CUDA = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uTime;
uniform float uOpacity;
uniform float uParallax;
uniform float uPanelSide;
uniform float uScale;
uniform float uBoost;
uniform float uAudioPulse;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec2 uv = (vUv - 0.5) / max(uScale, 0.001) + 0.5;
  uv = clamp(uv, vec2(0.001), vec2(0.999));

  vec3 col = texture(uTex, uv).rgb;
  float y = luma(col);

  // Preserve absolute black guillotines cleanly
  if (y < 0.004) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // Subtle parallax breathing + organic voice-presence coupling (never gimmicky)
  float sideFocus = 0.85 + 0.10 * clamp(uPanelSide * uParallax * 0.5 + 0.5, 0.0, 1.0);
  float audioLift = 1.0 + clamp(uAudioPulse, 0.0, 1.2) * 0.14 * (0.35 + 0.65 * smoothstep(0.22, 0.90, y));

  // uBoost > 0.5 activates VOID mode: sink midtones into deep abyss, leave luminous specular edges
  if (uBoost > 0.5) {
    float voidMask = pow(smoothstep(0.14, 0.92, y), 1.65);
    col = col * (0.12 + 0.96 * voidMask);
    // Faint cold optical rim along inner slit
    float innerDist = (uPanelSide < 0.0) ? (1.0 - vUv.x) : vUv.x;
    float slitKiss = exp(-innerDist * 38.0) * (0.04 + 0.14 * clamp(uAudioPulse, 0.0, 1.0)) * smoothstep(0.08, 0.5, y);
    col += vec3(0.76, 0.92, 1.0) * slitKiss;
  } else {
    // Default CUDA mode: faithful RTX 4090 Black Mercury / Vitreous Prism with quiet peripheral vignette
    col *= sideFocus * audioLift;
  }

  // Razor-clean inner slit seam, velvety outer falloff into OLED pitch black
  float innerSeam = (uPanelSide < 0.0)
    ? smoothstep(0.0, 0.010, 1.0 - vUv.x)
    : smoothstep(0.0, 0.010, vUv.x);
  float outerSeam = (uPanelSide < 0.0)
    ? smoothstep(0.0, 0.085, vUv.x)
    : smoothstep(0.0, 0.085, 1.0 - vUv.x);
  float vertVignette = smoothstep(0.0, 0.035, vUv.y) * smoothstep(0.0, 0.035, 1.0 - vUv.y);

  col *= mix(0.86, 1.0, innerSeam) * mix(0.58, 1.0, outerSeam) * mix(0.84, 1.0, vertVignette) * uOpacity;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

  const FRAG_PASS_BLACK_MERCURY = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uTime;
uniform float uOpacity;
uniform float uParallax;
uniform float uPanelSide;
uniform float uScale;
uniform float uBoost;
uniform float uAudioPulse;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float smoothLuma(vec2 uv, vec2 stepUv) {
  float c0 = luma(texture(uTex, uv).rgb) * 0.40;
  float c1 = luma(texture(uTex, uv + vec2(stepUv.x, 0.0)).rgb) * 0.15;
  float c2 = luma(texture(uTex, uv - vec2(stepUv.x, 0.0)).rgb) * 0.15;
  float c3 = luma(texture(uTex, uv + vec2(0.0, stepUv.y)).rgb) * 0.15;
  float c4 = luma(texture(uTex, uv - vec2(0.0, stepUv.y)).rgb) * 0.15;
  return c0 + c1 + c2 + c3 + c4;
}

void main() {
  vec2 uv = (vUv - 0.5) / max(uScale, 0.001) + 0.5;
  uv = clamp(uv, vec2(0.002), vec2(0.998));

  vec2 t = uTexelSize * 2.1;
  vec2 pre = uTexelSize * 1.3;

  float tl = smoothLuma(uv + vec2(-t.x, -t.y), pre);
  float tc = smoothLuma(uv + vec2( 0.0, -t.y), pre);
  float tr = smoothLuma(uv + vec2( t.x, -t.y), pre);
  float ml = smoothLuma(uv + vec2(-t.x,  0.0), pre);
  float mc = smoothLuma(uv,                    pre);
  float mr = smoothLuma(uv + vec2( t.x,  0.0), pre);
  float bl = smoothLuma(uv + vec2(-t.x,  t.y), pre);
  float bc = smoothLuma(uv + vec2( 0.0,  t.y), pre);
  float br = smoothLuma(uv + vec2( t.x,  t.y), pre);

  if (mc < 0.008) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  vec2 grad = vec2(gx, gy);
  float gradMag = length(grad);

  float obsidian = smoothstep(0.12, 0.94, mc);
  float liquidBody = pow(obsidian, 2.05) * 0.52;

  vec3 normal = normalize(vec3(-gx * 2.1, -gy * 2.1, 0.48));
  vec3 lightDir = normalize(vec3(0.32 * uPanelSide + uParallax * 0.35, -0.45, 0.82));
  vec3 halfVec = normalize(lightDir + vec3(0.0, 0.0, 1.0));

  float spec = pow(max(dot(normal, halfVec), 0.0), 22.0);
  float fresnelRim = smoothstep(0.10, 0.48, gradMag);

  vec3 deepMercury = vec3(0.018, 0.024, 0.036);
  vec3 coldSilver = vec3(0.80, 0.88, 0.98);
  vec3 brightEdge = vec3(0.94, 0.97, 1.00);

  vec3 col = mix(vec3(0.0), deepMercury, smoothstep(0.06, 0.38, mc));
  col += coldSilver * liquidBody * (0.62 + 0.38 * spec);
  col += brightEdge * (fresnelRim * 0.44 + spec * fresnelRim * 0.48);

  float innerSeam = (uPanelSide < 0.0)
    ? smoothstep(0.0, 0.010, 1.0 - vUv.x)
    : smoothstep(0.0, 0.010, vUv.x);
  float outerSeam = (uPanelSide < 0.0)
    ? smoothstep(0.0, 0.08, vUv.x)
    : smoothstep(0.0, 0.08, 1.0 - vUv.x);

  col *= mix(0.88, 1.0, innerSeam) * mix(0.60, 1.0, outerSeam) * uOpacity;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

  const FRAG_PASS_PRISM_WHITE = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uTime;
uniform float uOpacity;
uniform float uParallax;
uniform float uPanelSide;
uniform float uScale;
uniform float uBoost;
uniform float uAudioPulse;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 spectralWeight(int idx) {
  if (idx == 0) return vec3(0.18, 0.04, 0.34);
  if (idx == 1) return vec3(0.06, 0.12, 0.36);
  if (idx == 2) return vec3(0.04, 0.26, 0.24);
  if (idx == 3) return vec3(0.12, 0.30, 0.06);
  if (idx == 4) return vec3(0.26, 0.20, 0.00);
  if (idx == 5) return vec3(0.22, 0.08, 0.00);
  return vec3(0.12, 0.00, 0.00);
}

void main() {
  vec2 uv = (vUv - 0.5) / max(uScale, 0.001) + 0.5;
  uv = clamp(uv, vec2(0.003), vec2(0.997));

  vec3 baseCol = texture(uTex, uv).rgb;
  float mc = luma(baseCol);
  if (mc < 0.008) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec2 t = uTexelSize * 2.0;
  float tl = luma(texture(uTex, uv + vec2(-t.x, -t.y)).rgb);
  float tc = luma(texture(uTex, uv + vec2( 0.0, -t.y)).rgb);
  float tr = luma(texture(uTex, uv + vec2( t.x, -t.y)).rgb);
  float ml = luma(texture(uTex, uv + vec2(-t.x,  0.0)).rgb);
  float mr = luma(texture(uTex, uv + vec2( t.x,  0.0)).rgb);
  float bl = luma(texture(uTex, uv + vec2(-t.x,  t.y)).rgb);
  float bc = luma(texture(uTex, uv + vec2( 0.0,  t.y)).rgb);
  float br = luma(texture(uTex, uv + vec2( t.x,  t.y)).rgb);

  float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  vec2 grad = vec2(gx, gy);
  float gradMag = length(grad);
  vec2 refrDir = (gradMag > 0.001) ? (grad / gradMag) : vec2(1.0, 0.0);

  vec2 dispAxis = normalize(refrDir * 0.72 + vec2(uPanelSide * 0.45 + uParallax * 0.25, 0.12));
  float dispStrength = (0.006 + 0.011 * smoothstep(0.06, 0.45, gradMag)) * (1.0 + 0.25 * uBoost);

  vec3 prismCol = vec3(0.0);
  for (int i = 0; i < 7; i++) {
    float frac = (float(i) - 3.0) / 3.0;
    vec2 tapUv = clamp(uv + dispAxis * (frac * dispStrength), vec2(0.001), vec2(0.999));
    prismCol += texture(uTex, tapUv).rgb * spectralWeight(i);
  }

  vec3 glassCol = mix(baseCol * 0.56, prismCol * 1.05, 0.78) * vec3(0.76, 0.92, 1.08);
  float rim = smoothstep(0.10, 0.48, gradMag) * smoothstep(0.22, 0.88, mc);
  glassCol += vec3(0.84, 0.94, 1.00) * rim * 0.46;

  float innerSeam = (uPanelSide < 0.0)
    ? smoothstep(0.0, 0.010, 1.0 - vUv.x)
    : smoothstep(0.0, 0.010, vUv.x);
  float outerSeam = (uPanelSide < 0.0)
    ? smoothstep(0.0, 0.08, vUv.x)
    : smoothstep(0.0, 0.08, 1.0 - vUv.x);

  glassCol *= mix(0.88, 1.0, innerSeam) * mix(0.60, 1.0, outerSeam) * uOpacity;
  fragColor = vec4(clamp(glassCol, 0.0, 1.0), 1.0);
}
`;

  global.BURST_SHADERS = {
    VERTEX_SHADER_SRC: VERTEX_SHADER_SRC,
    PASS_CENTER: FRAG_PASS_CENTER,
    PASS_SIDE_CUDA: FRAG_PASS_SIDE_CUDA,
    PASS_BLACK_MERCURY: FRAG_PASS_BLACK_MERCURY,
    PASS_PRISM_WHITE: FRAG_PASS_PRISM_WHITE
  };
})(window);
