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
  vec2 q = uv - 0.5;
  float vig = 1.0 - dot(q, q) * 0.68;
  col *= clamp(vig, 0.3, 1.0);
  float grain = (hash21(uv * uRes + fract(uTime * 17.3)) - 0.5) * 0.024;
  col = aces(col * (0.96 + uBloom * 0.20));
  col += grain;
  return clamp(col, 0.0, 1.0);
}
`;

// 1. Cyber Rain & Virgo Sky — Lower skyline strictly below 60% from top, vivid pouring 3-layer rain, wet reflections
const FRAG_NEON_RAIN = COMMON_GLSL + `
void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  p /= (1.0 + uKick * 0.018);

  // Horizon low in frame so upper 58% sky stays 100% open for Virgo constellation & shooting stars
  float horizon = -0.22;
  bool isWater = p.y < horizon;
  vec2 rp = p;

  float tau = uLoopPhase * 6.2831853;
  float rippleGlow = 0.0;
  if (isWater) {
    float depth = max(0.008, horizon - p.y);
    vec2 wuv = vec2(p.x / (depth + 0.18), 0.22 / (depth + 0.04));
    float wave = sin(wuv.y * 8.0 - tau * 10.0 + fbm(wuv * 0.7) * 4.0) * 0.011 * (1.0 + uBass * 0.6);
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float tCycle = fract(uLoopPhase * (6.0 + floor(mod(fi, 3.0)) * 2.0) + fi * 0.29);
      vec2 center = vec2((hash11(fi * 19.1) - 0.5) * aspect * 1.4, horizon - 0.04 - hash11(fi * 7.3) * 0.20);
      vec2 d = (p - center) * vec2(1.0, 3.6);
      float dist = length(d);
      float ring = exp(-abs(dist - tCycle * 0.30) * 56.0) * (1.0 - tCycle);
      rippleGlow += ring * 0.48;
      wave += ring * 0.009;
    }
    rp.y = horizon + depth + wave;
    rp.x += wave * 1.4;
  }

  // Deep atmospheric sky + circularly-looping FBM nebula
  float skyT = clamp((rp.y - horizon) / 0.78, 0.0, 1.0);
  vec3 col = mix(uBgBot, uBgTop, pow(skyT, 0.72));
  vec2 drift = vec2(cos(tau), sin(tau)) * 0.45;
  float neb = fbm(rp * 2.4 + drift);
  float neb2 = fbm(rp * 4.4 - drift * 1.2);
  col += uSecondary * neb * 0.20 * (0.6 + uMid * 0.7) * smoothstep(0.0, 0.85, skyT);
  col += uPrimary * pow(neb2, 2.2) * 0.22 * (0.5 + uHigh * 0.8);

  // Subtle background starfield dust in upper sky
  if (!isWater && p.y > -0.04) {
    vec2 suv = floor(p * 170.0);
    float st = step(0.994, hash21(suv)) * (0.45 + 0.55 * sin(tau * 3.0 + suv.x * 1.7));
    col += vec3(0.85, 0.92, 1.0) * st * smoothstep(-0.04, 0.25, p.y) * 0.55;
  }

  // Volumetric horizon bloom
  float hDist = abs(rp.y - horizon);
  float sBand = spec(clamp(rp.x * 0.42 + 0.5, 0.0, 1.0));
  col += mix(uPrimary, uAccent, 0.4 + 0.4 * sin(tau + rp.x)) * exp(-hDist * 13.0) * (0.42 + uBass * 0.75 + sBand * 0.4);

  // Out-of-focus neon city bokeh strictly near horizon
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float bx = (hash11(fi * 13.7 + 1.1) - 0.5) * aspect * 1.65;
    float by = horizon + 0.02 + hash11(fi * 29.3 + 2.7) * 0.12;
    float rad = 0.014 + hash11(fi * 5.9) * 0.026;
    float pulse = 0.65 + 0.35 * sin(tau * (2.0 + floor(mod(fi, 3.0))) + fi) + spec(fi / 12.0) * 0.55;
    float d = length(rp - vec2(bx, by));
    float bokeh = smoothstep(rad, rad * 0.25, d) * 0.20 * pulse;
    float rim = exp(-abs(d - rad * 0.78) * 140.0) * 0.16 * pulse;
    vec3 bCol = mod(fi, 3.0) < 1.0 ? uPrimary : (mod(fi, 3.0) < 2.0 ? uAccent : uSecondary);
    col += bCol * (bokeh + rim);
  }

  // Distant low skyline towers strictly capped below p.y = -0.08 (never clips Virgo constellation!)
  float bxCell = floor((rp.x + 2.0) * 20.0);
  float towerH = 0.015 + hash11(bxCell * 3.17) * 0.085 + spec(fract(bxCell * 0.07)) * 0.038;
  if (rp.y > horizon && rp.y < horizon + towerH) {
    col *= 0.26;
    vec2 win = fract(vec2(rp.x * 20.0, (rp.y - horizon) * 68.0));
    float wOn = step(0.68, hash21(vec2(bxCell, floor((rp.y - horizon) * 68.0))));
    float wMask = step(0.25, win.x) * step(win.x, 0.75) * step(0.3, win.y) * step(win.y, 0.7);
    col += mix(uPrimary, uAccent, hash11(bxCell * 9.1)) * wOn * wMask * 0.45 * (0.65 + uEnergy * 0.55);
  }

  // Wet asphalt reflection plane
  if (isWater) {
    float fade = exp(-(horizon - p.y) * 2.8);
    col = mix(uBgTop * 0.42, col * 0.78, fade);
    col += uPrimary * rippleGlow * (0.42 + uEnergy * 0.75);
  }

  // 3 vivid pouring rain layers (fast downward motion, seamless periodic wrap!)
  for (int layer = 0; layer < 3; layer++) {
    float fl = float(layer);
    float scaleX = 24.0 + fl * 16.0;
    float scaleY = 3.2 + fl * 1.8;
    vec2 ruv = vec2(p.x * scaleX + p.y * (4.5 + fl * 2.0), p.y * scaleY);
    float colId = floor(ruv.x);
    // High integer cycle counts so rain visibly pours down continuously
    float cycles = 26.0 + floor(hash11(colId * 11.3 + fl * 7.0) * 18.0);
    ruv.y += uLoopPhase * cycles + hash11(colId * 5.7 + fl) * 17.0;
    vec2 gv = fract(ruv) - 0.5;
    float streak = smoothstep(0.085, 0.0, abs(gv.x)) * smoothstep(0.46, -0.36, gv.y) * smoothstep(-0.5, -0.05, gv.y);
    float vis = step(0.52 + fl * 0.12, hash21(vec2(colId, mod(floor(ruv.y), cycles))));
    col += mix(uPrimary, vec3(0.92, 0.96, 1.0), 0.45) * streak * vis * (0.34 - fl * 0.08) * (0.75 + uHigh * 0.6);
  }

  col.r += uTransient * 0.038 * smoothstep(0.25, 0.9, length(p));
  col.b += uTransient * 0.030 * smoothstep(0.25, 0.9, length(p));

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

  float tau = uLoopPhase * 6.2831853;
  vec2 orbit = vec2(cos(tau), sin(tau)) * 0.58;
  vec2 q = vec2(fbm(p * 2.2 + orbit), fbm(p * 2.2 - orbit + 4.1));
  float f = fbm(p * 2.8 + q * 1.9 + orbit * 0.6);

  vec3 col = mix(uBgTop, uBgBot, clamp(r * 1.1, 0.0, 1.0));
  col += uSecondary * pow(f, 1.8) * 0.55 * (0.55 + uMid * 0.85);
  col += uPrimary * pow(fbm(p * 4.5 - q * 1.5), 2.4) * 0.45 * (0.5 + uHigh * 0.9);

  float rayVal = pow(0.5 + 0.5 * sin(angle * 8.0 + tau * 2.0 + f * 3.0), 3.0);
  float raySpec = spec(fract(angle / 6.28318 + 0.5));
  float halo = exp(-abs(r - 0.26) * 7.5) * (0.55 + uBass * 1.1 + raySpec * 0.75);
  col += mix(uPrimary, uAccent, 0.5 + 0.5 * sin(angle * 2.0 - tau)) * rayVal * exp(-r * 2.4) * (0.4 + uEnergy * 0.75);
  col += uGlow * halo * 0.9;

  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float phase = fract(uLoopPhase * 8.0 + fi * 0.333);
    float ringR = 0.22 + phase * 0.75;
    float ring = exp(-abs(r - ringR) * 38.0) * (1.0 - phase) * (0.2 + uBass * 0.75);
    col += mix(uPrimary, uSecondary, phase) * ring;
  }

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

// 3. Moody December Winter Forest & Cabin — Twilight alpine ridges, crescent moon, northern aurora, warm cabin snow glow & 3-layer snowfall
const FRAG_WINTER_CABIN = COMMON_GLSL + `
float snowLayer(vec2 p, float scale, float speedCycles, float wind, float phase, float size) {
  vec2 uv = p * scale;
  uv.x += sin(phase * 6.2831853 + uv.y * 0.45) * wind - phase * speedCycles * 0.32;
  uv.y += phase * speedCycles;
  vec2 id = floor(uv);
  vec2 gv = fract(uv) - 0.5;
  vec2 rnd = vec2(hash21(id), hash21(id + 47.2));
  vec2 pos = (rnd - 0.5) * 0.72;
  float d = length(gv - pos);
  float flake = smoothstep(size, size * 0.18, d);
  float alpha = 0.45 + 0.55 * hash21(id + 13.7);
  return flake * alpha;
}

void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float tau = uLoopPhase * 6.2831853;

  // Deep moody December winter twilight sky
  vec3 skyDeep = mix(vec3(0.025, 0.045, 0.095), uBgTop, 0.35);
  vec3 skyHorizon = mix(vec3(0.08, 0.14, 0.22), uBgBot, 0.35);
  float skyGrad = clamp(uv.y * 1.15, 0.0, 1.0);
  vec3 col = mix(skyHorizon, skyDeep, pow(skyGrad, 0.85));

  // Subtle winter northern aurora ribbons dancing softly in the upper sky
  vec2 aUv = vec2(p.x * 1.7 + cos(tau) * 0.35, p.y * 2.4 - sin(tau) * 0.18);
  float aurWave = fbm(aUv + vec2(fbm(aUv * 1.4), 0.0));
  float aurCurtain = smoothstep(0.04, 0.45, p.y) * smoothstep(0.55, 0.18, p.y) * pow(aurWave, 2.3);
  vec3 aurCol = mix(vec3(0.20, 0.78, 0.68), uPrimary, 0.55);
  col += aurCol * aurCurtain * (0.38 + uMid * 0.55 + uHigh * 0.45);

  // Soft winter starfield in upper sky
  if (p.y > 0.05) {
    vec2 stId = floor(p * 165.0);
    float st = step(0.993, hash21(stId)) * (0.45 + 0.55 * sin(tau * 2.0 + stId.x));
    col += vec3(0.86, 0.93, 1.0) * st * smoothstep(0.05, 0.38, p.y) * 0.65;
  }

  // Luminous winter crescent moon + atmospheric ice halo (upper left)
  vec2 moonPos = vec2(-aspect * 0.31, 0.30);
  float md = length(p - moonPos);
  float moonGlow = exp(-md * 5.8) * (0.42 + uHigh * 0.25);
  float iceHalo = exp(-abs(md - 0.145) * 42.0) * 0.12;
  col += vec3(0.75, 0.88, 1.0) * (moonGlow + iceHalo);
  float moonDisc = smoothstep(0.048, 0.044, md);
  float moonCut = smoothstep(0.044, 0.040, length(p - (moonPos + vec2(0.017, 0.008))));
  col = mix(col, vec3(0.96, 0.98, 1.0), clamp(moonDisc - moonCut * 0.92, 0.0, 1.0));

  // Distant misty alpine mountain ridges (2 layers)
  float ridge1 = -0.02 + fbm(vec2(p.x * 1.9 + 2.1, 0.7)) * 0.24;
  float ridge2 = -0.10 + fbm(vec2(p.x * 3.1 + 6.4, 1.8)) * 0.17;
  if (p.y < ridge1) {
    float mist = smoothstep(-0.22, ridge1, p.y);
    col = mix(vec3(0.06, 0.10, 0.17), vec3(0.11, 0.17, 0.26), mist);
  }
  if (p.y < ridge2) {
    float mist2 = smoothstep(-0.26, ridge2, p.y);
    col = mix(vec3(0.035, 0.06, 0.11), vec3(0.075, 0.12, 0.19), mist2);
  }

  // Snow-covered forest clearing ground (bottom 32% of frame)
  float snowHill = -0.18 + sin(p.x * 2.2 + 0.5) * 0.025 + fbm(vec2(p.x * 3.5, 4.2)) * 0.03;
  if (p.y < snowHill) {
    float snowDepth = clamp((snowHill - p.y) / 0.34, 0.0, 1.0);
    vec3 coldSnow = mix(vec3(0.14, 0.21, 0.32), vec3(0.07, 0.11, 0.18), snowDepth);
    // Subtle moonlit snow sheen
    float sparkle = step(0.985, hash21(floor(p * 240.0))) * (0.4 + 0.6 * sin(tau * 4.0 + p.x * 30.0));
    col = coldSnow + vec3(0.65, 0.82, 1.0) * sparkle * 0.22;

    // Warm golden light spill from the cozy cabin windows onto the snow clearing!
    vec2 cabinSpillPos = vec2(0.04, snowHill - 0.02);
    vec2 sd = (p - cabinSpillPos) * vec2(1.0, 2.4);
    float warmSpill = exp(-length(sd) * 4.8) * (0.72 + uBass * 0.55 + uEnergy * 0.35);
    col += vec3(1.0, 0.62, 0.24) * warmSpill * 0.85;
  }

  // Warm atmospheric hearth glow behind the cabin
  vec2 hearthPos = vec2(0.04, -0.12);
  float hearthGlow = exp(-length(p - hearthPos) * 4.6) * (0.42 + uBass * 0.45 + uKick * 0.25);
  col += vec3(1.0, 0.58, 0.20) * hearthGlow * 0.65;

  // Low valley ground mist drifting smoothly
  float valleyMist = exp(-abs(p.y - (-0.16)) * 12.0) * fbm(vec2(p.x * 2.8 + cos(tau) * 0.5, p.y * 4.0));
  col += vec3(0.28, 0.42, 0.58) * valleyMist * 0.26;

  // 3-layer depth-of-field falling winter snow (seamless periodic loop!)
  float snowFar = snowLayer(p, 22.0, 6.0, 0.55, uLoopPhase, 0.14) * 0.42;
  float snowMid = snowLayer(p + vec2(3.1, 1.7), 12.0, 9.0, 0.75, uLoopPhase, 0.18) * 0.70;
  float snowNear = snowLayer(p + vec2(7.4, 4.3), 6.2, 14.0, 0.95, uLoopPhase, 0.26) * 0.45;
  col += vec3(0.88, 0.94, 1.0) * (snowFar + snowMid + snowNear) * (0.8 + uHigh * 0.35);

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

// 4. Liquid Aurora Silk — Triple domain-warped FBM fluid with prismatic spectral dispersion
const FRAG_PRISM_RIBBONS = COMMON_GLSL + `
void main() {
  vec2 uv = vUv;
  float aspect = uRes.x / max(1.0, uRes.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float tau = uLoopPhase * 6.2831853;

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

  float disp = 0.03 + uBass * 0.055 + uTransient * 0.04;
  float fR = fbm((p + vec2(disp, 0.0)) * 2.2 + 2.2 * r);
  float fB = fbm((p - vec2(disp, 0.0)) * 2.2 + 2.2 * r);

  vec3 col = mix(uBgTop, uBgBot, clamp(f, 0.0, 1.0));
  vec3 silk = vec3(0.0);
  silk += uPrimary * smoothstep(0.25, 0.85, fR) * (0.7 + uBass * 0.85);
  silk += uSecondary * smoothstep(0.32, 0.88, f) * (0.7 + uMid * 0.85);
  silk += uAccent * smoothstep(0.38, 0.92, fB) * (0.75 + uHigh * 0.95);

  float ridge = pow(1.0 - abs(f * 2.0 - 1.0), 5.0);
  float sVal = spec(clamp(uv.x, 0.0, 1.0));
  col = mix(col, silk, 0.82);
  col += mix(uGlow, vec3(1.0), 0.35) * ridge * (0.45 + uEnergy * 0.95 + sVal * 0.7);

  vec2 st = floor(p * 140.0 + q * 4.0);
  float spark = step(0.995, hash21(st)) * (0.4 + 0.6 * sin(tau * 4.0 + st.x));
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

  float haze = fbm(p * 2.5 + vec2(cos(tau), sin(tau)) * 0.5);
  vec3 col = mix(uBgBot, uBgTop, clamp(uv.y, 0.0, 1.0)) * (0.75 + haze * 0.45);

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

  float flare = exp(-abs(p.y) * (36.0 - uKick * 14.0)) * exp(-abs(p.x) * 1.45);
  col += mix(uAccent, vec3(1.0), 0.4) * flare * (0.28 + uKick * 0.85 + uTransient * 0.5);

  float sBand = spec(clamp(uv.x, 0.0, 1.0));
  float floorWash = exp(-uv.y * 5.2) * (0.25 + sBand * 0.85 + uBass * 0.5);
  col += mix(uPrimary, uAccent, uv.x) * floorWash * 0.65;

  gl_FragColor = vec4(finishGrade(col, uv), 1.0);
}
`;

const SHADERS: Record<string, string> = {
  neon_rain: FRAG_NEON_RAIN,
  vinyl_stage: FRAG_VINYL_STAGE,
  winter_cabin: FRAG_WINTER_CABIN,
  horizon_grid: FRAG_WINTER_CABIN, // legacy alias seamlessly upgraded to Winter Forest & Cabin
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

    const vs = this.compileShader(gl.VERTEX_SHADER, VERT_SRC, `${key}:vs`);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, SHADERS[key], `${key}:fs`);
    if (!vs || !fs) return null;

    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('[VirgoWebGL] Program link failed:', key, gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    this.programs.set(key, prog);
    return prog;
  }

  private compileShader(type: number, src: string, label: string): WebGLShader | null {
    const gl = this.gl!;
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('[VirgoWebGL] Shader compile failed:', label, gl.getShaderInfoLog(sh));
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
