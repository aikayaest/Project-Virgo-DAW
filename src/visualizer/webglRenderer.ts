import type { VisualizerFrame } from './visualizerTypes';

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const COMMON_GLSL = `
precision highp float;
varying vec2 vUv;

uniform vec2 uRes;
uniform float uTime;
uniform float uLoopPhase;
uniform float uBeat;
uniform float uBeatPhase;
uniform float uEnergy;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uKick;
uniform float uTransient;
uniform float uBloom;
uniform vec3 uBgTop;
uniform vec3 uBgBot;
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform vec3 uAccent;
uniform vec3 uGlow;
uniform sampler2D uSpectrum;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = rot * p * 2.04 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

float spec(float x) {
  return texture2D(uSpectrum, vec2(clamp(x, 0.0, 1.0), 0.5)).r;
}

vec3 aces(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 finishGrade(vec3 col, vec2 uv) {
  // Cinematic vignette
  vec2 q = uv - 0.5;
  float vig = 1.0 - dot(q, q) * 0.72;
  col *= clamp(vig, 0.25, 1.0);
  // Subtle organic film grain
  float grain = (hash21(uv * uRes + fract(uTime * 17.3)) - 0.5) * 0.032;
  col = aces(col * (0.95 + uBloom * 0.22));
  col += grain;
  return clamp(col, 0.0, 1.0);
}
`;

// 1. Cyber Rain & Virgo Sky — Volumetric night nebula, bokeh skyline, wet puddle reflections & rain streaks
const FRAG_NEON_RAIN = COMMON_GLSL + `
void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  // Subtle camera punch on kick
  p /= (1.0 + uKick * 0.025);

  float horizon = -0.14;
  bool isWater = p.y < horizon;
  vec2 rp = p;

  // Wet puddle ripple distortion below horizon (seamlessly periodic in uLoopPhase)
  float tau = uLoopPhase * 6.2831853;
  float rippleGlow = 0.0;
  if (isWater) {
    float depth = max(0.01, horizon - p.y);
    vec2 wuv = vec2(p.x / (depth + 0.16), 0.24 / (depth + 0.04));
    float wave = sin(wuv.y * 8.0 - tau * 8.0 + fbm(wuv * 0.7) * 4.5) * 0.012 * (1.0 + uBass * 0.7);
    // Concentric raindrop puddle ripples (integer cycles per loop -> zero seam!)
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float tCycle = fract(uLoopPhase * (4.0 + floor(mod(fi, 3.0)) * 2.0) + fi * 0.29);
      vec2 center = vec2((hash11(fi * 19.1) - 0.5) * aspect * 1.4, horizon - 0.05 - hash11(fi * 7.3) * 0.28);
      vec2 d = (p - center) * vec2(1.0, 3.4);
      float dist = length(d);
      float ring = exp(-abs(dist - tCycle * 0.34) * 52.0) * (1.0 - tCycle);
      rippleGlow += ring * 0.45;
      wave += ring * 0.01;
    }
    rp.y = horizon + depth + wave;
    rp.x += wave * 1.5;
  }

  // Deep atmospheric sky + circularly-looping FBM nebula
  float skyT = clamp((rp.y - horizon) / 0.72, 0.0, 1.0);
  vec3 col = mix(uBgBot, uBgTop, pow(skyT, 0.75));
  vec2 drift = vec2(cos(tau), sin(tau)) * 0.42;
  float neb = fbm(rp * 2.6 + drift);
  float neb2 = fbm(rp * 4.6 - drift * 1.2);
  col += uSecondary * neb * 0.22 * (0.6 + uMid * 0.8) * smoothstep(0.0, 0.8, skyT);
  col += uPrimary * pow(neb2, 2.2) * 0.25 * (0.5 + uHigh * 0.9);

  // Volumetric horizon bloom & spectrum silhouette skyline
  float hDist = abs(rp.y - horizon);
  float sBand = spec(clamp(rp.x * 0.42 + 0.5, 0.0, 1.0));
  col += mix(uPrimary, uAccent, 0.4 + 0.4 * sin(tau + rp.x)) * exp(-hDist * 11.0) * (0.45 + uBass * 0.85 + sBand * 0.45);

  // Out-of-focus neon city bokeh orbs near horizon (periodic pulse)
  for (int i = 0; i < 14; i++) {
    float fi = float(i);
    float bx = (hash11(fi * 13.7 + 1.1) - 0.5) * aspect * 1.65;
    float by = horizon + 0.03 + hash11(fi * 29.3 + 2.7) * 0.24;
    float rad = 0.016 + hash11(fi * 5.9) * 0.038;
    float pulse = 0.65 + 0.35 * sin(tau * (2.0 + floor(mod(fi, 3.0))) + fi) + spec(fi / 14.0) * 0.65;
    float d = length(rp - vec2(bx, by));
    float bokeh = smoothstep(rad, rad * 0.25, d) * 0.22 * pulse;
    float rim = exp(-abs(d - rad * 0.78) * 140.0) * 0.18 * pulse;
    vec3 bCol = mod(fi, 3.0) < 1.0 ? uPrimary : (mod(fi, 3.0) < 2.0 ? uAccent : uSecondary);
    col += bCol * (bokeh + rim);
  }

  // Distant cyberpunk skyline towers driven by spectrum
  float bxCell = floor((rp.x + 2.0) * 18.0);
  float towerH = 0.02 + hash11(bxCell * 3.17) * 0.13 + spec(fract(bxCell * 0.07)) * 0.09;
  if (rp.y > horizon && rp.y < horizon + towerH) {
    col *= 0.28;
    vec2 win = fract(vec2(rp.x * 18.0, (rp.y - horizon) * 58.0));
    float wOn = step(0.68, hash21(vec2(bxCell, floor((rp.y - horizon) * 58.0))));
    float wMask = step(0.25, win.x) * step(win.x, 0.75) * step(0.3, win.y) * step(win.y, 0.7);
    col += mix(uPrimary, uAccent, hash11(bxCell * 9.1)) * wOn * wMask * 0.45 * (0.6 + uEnergy * 0.6);
  }

  // Darken & add specular shimmer on wet reflection surface
  if (isWater) {
    float fade = exp(-(horizon - p.y) * 2.6);
    col = mix(uBgTop * 0.45, col * 0.78, fade);
    col += uPrimary * rippleGlow * (0.4 + uEnergy * 0.8);
  }

  // Multi-layer slanted neon rain streaks (integer cycles per loop -> seamless loop!)
  for (int layer = 0; layer < 2; layer++) {
    float fl = float(layer);
    vec2 ruv = p * vec2(26.0 + fl * 18.0, 4.2 + fl * 2.5);
    ruv.x += ruv.y * 0.22;
    float colId = floor(ruv.x);
    float cycles = 12.0 + floor(hash11(colId * 11.3 + fl * 5.0) * 10.0);
    ruv.y += uLoopPhase * cycles + hash11(colId * 7.1) * 10.0;
    vec2 gv = fract(ruv) - 0.5;
    float streak = smoothstep(0.08, 0.0, abs(gv.x)) * smoothstep(0.45, -0.35, gv.y) * smoothstep(-0.5, -0.1, gv.y);
    float vis = step(0.58 + fl * 0.14, hash21(vec2(colId, mod(floor(ruv.y), cycles))));
    col += mix(uPrimary, vec3(1.0), 0.35) * streak * vis * (0.28 - fl * 0.1) * (0.7 + uHigh * 0.7);
  }

  // Chromatic aberration edge punch on transients
  col.r += uTransient * 0.045 * smoothstep(0.2, 0.9, length(p));
  col.b += uTransient * 0.035 * smoothstep(0.2, 0.9, length(p));

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

// 2. Holographic Vinyl Sanctuary — Volumetric iridescent nebula, caustic rays & sonic shockwaves
const FRAG_VINYL_STAGE = COMMON_GLSL + `
void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float r = length(p);
  float angle = atan(p.y, p.x);

  // Circularly-looping domain-warped cosmic nebula backdrop (seamless in uLoopPhase)
  float tau = uLoopPhase * 6.2831853;
  vec2 orbit = vec2(cos(tau), sin(tau)) * 0.55;
  vec2 q = vec2(fbm(p * 2.2 + orbit), fbm(p * 2.2 - orbit + 4.1));
  float f = fbm(p * 2.8 + q * 1.9 + orbit * 0.6);

  vec3 col = mix(uBgTop, uBgBot, clamp(r * 1.1, 0.0, 1.0));
  col += uSecondary * pow(f, 1.8) * 0.55 * (0.55 + uMid * 0.85);
  col += uPrimary * pow(fbm(p * 4.5 - q * 1.5), 2.4) * 0.45 * (0.5 + uHigh * 0.9);

  // Radial volumetric caustic rays behind the vinyl disc
  float rayVal = pow(0.5 + 0.5 * sin(angle * 8.0 + tau * 2.0 + f * 3.0), 3.0);
  float raySpec = spec(fract(angle / 6.28318 + 0.5));
  float halo = exp(-abs(r - 0.26) * 7.5) * (0.55 + uBass * 1.1 + raySpec * 0.75);
  col += mix(uPrimary, uAccent, 0.5 + 0.5 * sin(angle * 2.0 - tau)) * rayVal * exp(-r * 2.4) * (0.4 + uEnergy * 0.75);
  col += uGlow * halo * 0.9;

  // Expanding bass-locked sonic shockwave rings
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float phase = fract(uLoopPhase * 8.0 + fi * 0.333);
    float ringR = 0.22 + phase * 0.75;
    float ring = exp(-abs(r - ringR) * 38.0) * (1.0 - phase) * (0.2 + uBass * 0.75);
    col += mix(uPrimary, uSecondary, phase) * ring;
  }

  // Floating luminous dust embers (integer orbital periods -> zero seam!)
  for (int i = 0; i < 18; i++) {
    float fi = float(i);
    float a = fi * 2.39996 + tau * (1.0 + floor(mod(fi, 2.0)));
    float rad = 0.28 + mod(fi * 0.13 + uLoopPhase * 2.0, 0.58);
    vec2 ep = vec2(cos(a), sin(a)) * rad;
    float d = length(p - ep);
    col += mix(uAccent, uPrimary, mod(fi, 2.0)) * exp(-d * 65.0) * (0.35 + uHigh * 0.8);
  }

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

// 3. Solar Eclipse Outrun — 3D mountain valley, plasma solar eclipse & infinite BPM-locked neon highway
const FRAG_HORIZON_GRID = COMMON_GLSL + `
void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  // Subtle vertical kick camera bounce
  p.y += uKick * 0.012;
  float horizon = 0.04;

  vec3 col = mix(uBgBot, uBgTop, smoothstep(horizon, 0.55, p.y));

  // Starry upper night sky
  if (p.y > horizon) {
    vec2 suv = floor(p * 180.0);
    float star = step(0.994, hash21(suv)) * (0.5 + 0.5 * sin(uTime * 3.0 + suv.x));
    col += vec3(0.9, 0.95, 1.0) * star * smoothstep(horizon, 0.35, p.y) * (0.6 + uHigh * 0.7);
  }

  // Plasma Solar Eclipse sitting on the horizon
  vec2 sunPos = vec2(0.0, horizon + 0.16);
  float sunD = length(p - sunPos);
  float sunR = 0.205 + uBass * 0.018;
  float corona = exp(-abs(sunD - sunR) * 18.0) * (0.85 + uEnergy * 0.9);
  float sunGlow = exp(-sunD * 3.8) * (0.55 + uBass * 0.7);
  col += mix(uAccent, uSecondary, 0.5) * sunGlow;
  col += mix(uPrimary, uAccent, 0.65) * corona * (0.7 + 0.3 * fbm(vec2(atan(p.y - sunPos.y, p.x) * 4.0, uTime * 1.4)));

  if (sunD < sunR && p.y > horizon) {
    float sg = clamp((p.y - horizon) / (sunR * 1.85), 0.0, 1.0);
    vec3 sunCol = mix(uAccent, mix(uSecondary, uPrimary, sg), sg);
    // Crisp retro atmospheric slices near bottom of sun
    float stripe = step(0.18, fract(p.y * 28.0 - uTime * 0.4)) + smoothstep(0.28, 0.55, sg);
    col = mix(col, sunCol * 1.35, clamp(stripe, 0.0, 1.0));
  }

  // Procedural 3D-layered mountain silhouettes flanking the valley
  if (p.y > horizon) {
    float valley = smoothstep(0.14, 0.62, abs(p.x));
    float m1 = (fbm(vec2(p.x * 3.2, 1.5)) * 0.26 + spec(clamp(abs(p.x), 0.0, 1.0)) * 0.07) * valley;
    float m2 = (fbm(vec2(p.x * 6.4 + 4.2, 3.1)) * 0.16) * valley;
    if (p.y < horizon + m1) {
      float edge = exp(-abs(p.y - (horizon + m1)) * 90.0);
      col = uBgTop * 0.45 + uSecondary * edge * (0.8 + uMid * 0.9);
    }
    if (p.y < horizon + m2) {
      float edge2 = exp(-abs(p.y - (horizon + m2)) * 110.0);
      col = uBgTop * 0.25 + uPrimary * edge2 * (0.9 + uBass * 0.8);
    }
  }

  // Infinite 3D perspective neon highway grid locked to BPM
  if (p.y <= horizon) {
    float depth = max(0.006, horizon - p.y);
    float z = 0.55 / depth;
    float x = p.x * z;
    float zScroll = z + uBeat * 2.0;

    // Perspective grid lines with anti-aliased glow
    float gx = abs(fract(x * 0.75 + 0.5) - 0.5);
    float gz = abs(fract(zScroll * 0.5 + 0.5) - 0.5);
    float lineX = exp(-gx * 26.0 * (1.0 / max(0.6, z * 0.18)));
    float lineZ = exp(-gz * 22.0);
    float grid = max(lineX, lineZ);

    // Center highway specular sun reflection
    float roadRefl = exp(-abs(p.x) * (5.0 + depth * 12.0)) * (0.45 + uBass * 0.7);
    float fog = exp(-z * 0.075);

    vec3 floorCol = uBgTop * 0.35;
    floorCol += mix(uPrimary, uAccent, clamp(abs(p.x) * 1.4, 0.0, 1.0)) * grid * fog * (0.85 + uEnergy * 0.9);
    floorCol += mix(uAccent, uSecondary, 0.4) * roadRefl * fog;
    col = floorCol;
  }

  // Horizon plasma seam
  col += mix(uAccent, vec3(1.0), 0.35) * exp(-abs(p.y - horizon) * 95.0) * (0.9 + uBass * 1.1);

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

// 4. Liquid Aurora Silk — Multi-octave domain-warped FBM fluid with prismatic spectral dispersion
const FRAG_PRISM_RIBBONS = COMMON_GLSL + `
void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float tau = uLoopPhase * 6.2831853;
  // Triple domain-warped fluid silk (circularly periodic in tau -> 100% seamless loop!)
  vec2 orbit1 = vec2(cos(tau), sin(tau)) * 0.75;
  vec2 orbit2 = vec2(cos(tau * 2.0 + 1.4), sin(tau * 2.0 + 1.4)) * 0.45;
  vec2 q = vec2(
    fbm(p * 2.1 + orbit1),
    fbm(p * 2.1 - orbit1 + 5.2)
  );
  vec2 r = vec2(
    fbm(p * 2.6 + 2.4 * q + vec2(1.7, 9.2) + orbit2),
    fbm(p * 2.6 + 2.4 * q + vec2(8.3, 2.8) - orbit2)
  );
  float f = fbm(p * 2.2 + 2.2 * r);

  // Chromatic dispersion across R/G/B samples driven by bass + transient
  float disp = 0.03 + uBass * 0.055 + uTransient * 0.04;
  float fR = fbm((p + vec2(disp, 0.0)) * 2.2 + 2.2 * r);
  float fB = fbm((p - vec2(disp, 0.0)) * 2.2 + 2.2 * r);

  vec3 col = mix(uBgTop, uBgBot, clamp(f, 0.0, 1.0));
  vec3 silk = vec3(0.0);
  silk += uPrimary * smoothstep(0.25, 0.85, fR) * (0.7 + uBass * 0.85);
  silk += uSecondary * smoothstep(0.32, 0.88, f) * (0.7 + uMid * 0.85);
  silk += uAccent * smoothstep(0.38, 0.92, fB) * (0.75 + uHigh * 0.95);

  // Luminous silk fold ridges driven by audio spectrum
  float ridge = pow(1.0 - abs(f * 2.0 - 1.0), 5.0);
  float sVal = spec(clamp(uv.x, 0.0, 1.0));
  col = mix(col, silk, 0.82);
  col += mix(uGlow, vec3(1.0), 0.35) * ridge * (0.45 + uEnergy * 0.95 + sVal * 0.7);

  // Cosmic dust sparkle
  vec2 st = floor(p * 140.0 + q * 4.0);
  float spark = step(0.995, hash21(st)) * (0.4 + 0.6 * sin(uTime * 4.0 + st.x));
  col += vec3(1.0) * spark * (0.4 + uHigh * 0.9);

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

// 5. Concert Stage & Lyrics — Volumetric sweeping spotlights, anamorphic lens flares & stage haze
const FRAG_KINETIC_LYRICS = COMMON_GLSL + `
float beam(vec2 p, vec2 origin, float angle, float spread) {
  vec2 d = p - origin;
  float dist = length(d);
  vec2 dir = vec2(cos(angle), sin(angle));
  float proj = dot(d, dir);
  if (proj <= 0.0) return 0.0;
  float perp = abs(d.x * (-dir.y) + d.y * dir.x);
  float width = 0.04 + proj * spread;
  float core = exp(-pow(perp / width, 2.0));
  return core * exp(-dist * 0.95);
}

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  float tau = uLoopPhase * 6.2831853;
  // Atmospheric stage haze (circularly periodic in tau)
  float haze = fbm(p * 2.5 + vec2(cos(tau), sin(tau)) * 0.5);
  vec3 col = mix(uBgBot, uBgTop, clamp(uv.y, 0.0, 1.0)) * (0.75 + haze * 0.45);

  // 4 sweeping volumetric concert spotlights from stage truss (seamless integer cycles)
  float a1 = -1.25 + sin(tau * 2.0) * 0.48;
  float a2 = -1.62 + cos(tau * 2.0 + 1.2) * 0.42;
  float a3 = -1.52 + sin(tau * 3.0 + 2.4) * 0.42;
  float a4 = -1.88 + cos(tau * 2.0 + 3.6) * 0.48;

  float b1 = beam(p, vec2(-aspect * 0.42, 0.58), a1, 0.22);
  float b2 = beam(p, vec2(-aspect * 0.14, 0.58), a2, 0.18);
  float b3 = beam(p, vec2(aspect * 0.14, 0.58), a3, 0.18);
  float b4 = beam(p, vec2(aspect * 0.42, 0.58), a4, 0.22);

  float dust = 0.65 + 0.55 * haze;
  col += uPrimary * (b1 + b3) * dust * (0.42 + uBass * 0.75);
  col += uSecondary * (b2 + b4) * dust * (0.42 + uMid * 0.75);

  // Anamorphic horizontal concert lens flare pulsing on kick
  float flare = exp(-abs(p.y) * (36.0 - uKick * 14.0)) * exp(-abs(p.x) * 1.45);
  col += mix(uAccent, vec3(1.0), 0.4) * flare * (0.28 + uKick * 0.85 + uTransient * 0.5);

  // Bottom spectrum stage floor wash
  float sBand = spec(clamp(uv.x, 0.0, 1.0));
  float floorWash = exp(-uv.y * 5.2) * (0.25 + sBand * 0.85 + uBass * 0.5);
  col += mix(uPrimary, uAccent, uv.x) * floorWash * 0.65;

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

const SHADERS: Record<string, string> = {
  neon_rain: FRAG_NEON_RAIN,
  vinyl_stage: FRAG_VINYL_STAGE,
  horizon_grid: FRAG_HORIZON_GRID,
  prism_ribbons: FRAG_PRISM_RIBBONS,
  kinetic_lyrics: FRAG_KINETIC_LYRICS,
};

function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const n = parseInt(clean, 16);
    if (!Number.isNaN(n)) {
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
  }
  return [0.22, 0.74, 0.97];
}

export class VirgoWebGLRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null;
  private programs = new Map<string, WebGLProgram>();
  private quadBuf: WebGLBuffer | null = null;
  private specTex: WebGLTexture | null = null;
  private specBytes = new Uint8Array(64 * 4);

  constructor(canvas?: HTMLCanvasElement) {
    this.canvas = canvas || document.createElement('canvas');
    const opts: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    };
    this.gl =
      (this.canvas.getContext('webgl', opts) as WebGLRenderingContext | null) ||
      (this.canvas.getContext('experimental-webgl', opts) as WebGLRenderingContext | null);

    if (this.gl) {
      this.initResources();
    }
  }

  get available(): boolean {
    return Boolean(this.gl);
  }

  private initResources() {
    const gl = this.gl!;
    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    this.specTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.specBytes);
  }

  private getProgram(sceneId: string): WebGLProgram | null {
    const gl = this.gl;
    if (!gl) return null;
    const key = SHADERS[sceneId] ? sceneId : 'neon_rain';
    const existing = this.programs.get(key);
    if (existing) return existing;

    const vs = this.compileShader(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, SHADERS[key]);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    this.programs.set(key, prog);
    return prog;
  }

  private compileShader(type: number, src: string): WebGLShader | null {
    const gl = this.gl!;
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  render(sceneId: string, frame: VisualizerFrame): boolean {
    const gl = this.gl;
    if (!gl) return false;
    const prog = this.getProgram(sceneId);
    if (!prog) return false;

    const w = Math.max(2, Math.floor(frame.width));
    const h = Math.max(2, Math.floor(frame.height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    gl.viewport(0, 0, w, h);
    gl.useProgram(prog);

    // Upload 64-band smoothed audio/MIDI spectrum into 1D texture
    for (let i = 0; i < 64; i++) {
      const v = Math.max(0, Math.min(255, Math.round((frame.spectrum[i] || 0) * 255)));
      const idx = i * 4;
      this.specBytes[idx] = v;
      this.specBytes[idx + 1] = v;
      this.specBytes[idx + 2] = v;
      this.specBytes[idx + 3] = 255;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.specTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.specBytes);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const u = (name: string) => gl.getUniformLocation(prog, name);
    gl.uniform2f(u('uRes'), w, h);
    gl.uniform1f(u('uTime'), frame.time);
    gl.uniform1f(u('uLoopPhase'), frame.loopPhase);
    gl.uniform1f(u('uBeat'), frame.beat);
    gl.uniform1f(u('uBeatPhase'), frame.beatPhase);
    gl.uniform1f(u('uEnergy'), frame.energy);
    gl.uniform1f(u('uBass'), frame.bass);
    gl.uniform1f(u('uMid'), frame.mid);
    gl.uniform1f(u('uHigh'), frame.high);
    gl.uniform1f(u('uKick'), frame.kickPulse);
    gl.uniform1f(u('uTransient'), frame.transient);
    gl.uniform1f(u('uBloom'), frame.bloom);
    gl.uniform1i(u('uSpectrum'), 0);

    const [bgTR, bgTG, bgTB] = hexToRgb01(frame.palette.bgTop);
    const [bgBR, bgBG, bgBB] = hexToRgb01(frame.palette.bgBottom);
    const [pR, pG, pB] = hexToRgb01(frame.palette.primary);
    const [sR, sG, sB] = hexToRgb01(frame.palette.secondary);
    const [aR, aG, aB] = hexToRgb01(frame.palette.accent);
    const [gR, gG, gB] = hexToRgb01(frame.palette.glow);

    gl.uniform3f(u('uBgTop'), bgTR, bgTG, bgTB);
    gl.uniform3f(u('uBgBot'), bgBR, bgBG, bgBB);
    gl.uniform3f(u('uPrimary'), pR, pG, pB);
    gl.uniform3f(u('uSecondary'), sR, sG, sB);
    gl.uniform3f(u('uAccent'), aR, aG, aB);
    gl.uniform3f(u('uGlow'), gR, gG, gB);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    for (const p of this.programs.values()) {
      gl.deleteProgram(p);
    }
    this.programs.clear();
    if (this.quadBuf) gl.deleteBuffer(this.quadBuf);
    if (this.specTex) gl.deleteTexture(this.specTex);
    this.gl = null;
  }
}
