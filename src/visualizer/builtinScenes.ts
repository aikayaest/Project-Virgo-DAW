import type { LyricFontId, VisualizerFrame } from './visualizerTypes';
import type { VirgoWebGLRenderer } from './webglRenderer';

// Accurate astronomical Virgo constellation strictly in upper sky (y = 0.10..0.37, zero building overlap!)
const VIRGO_STARS = [
  { x: 0.22, y: 0.25, r: 2.4, name: 'Zavijava' },      // 0: beta Vir
  { x: 0.30, y: 0.30, r: 2.2, name: 'Zaniah' },        // 1: eta Vir
  { x: 0.38, y: 0.27, r: 3.1, name: 'Porrima' },       // 2: gamma Vir
  { x: 0.48, y: 0.20, r: 2.7, name: 'Auva' },          // 3: delta Vir
  { x: 0.44, y: 0.10, r: 3.0, name: 'Vindemiatrix' },  // 4: epsilon Vir
  { x: 0.58, y: 0.25, r: 2.8, name: 'Heze' },          // 5: zeta Vir
  { x: 0.56, y: 0.36, r: 4.6, name: 'Spica' },         // 6: alpha Vir (brightest!)
  { x: 0.67, y: 0.17, r: 2.2, name: 'Tau Vir' },       // 7: tau Vir
  { x: 0.70, y: 0.30, r: 2.5, name: 'Syrma' },         // 8: iota Vir
  { x: 0.78, y: 0.26, r: 2.3, name: 'Rijl al Awwa' },  // 9: mu Vir
];
const VIRGO_EDGES: Array<[number, number]> = [
  [0, 1], // Zavijava -> Zaniah
  [1, 2], // Zaniah -> Porrima
  [2, 3], // Porrima -> Auva
  [3, 4], // Auva -> Vindemiatrix (upper arm)
  [3, 5], // Auva -> Heze
  [2, 6], // Porrima -> Spica (diamond bottom)
  [5, 6], // Heze -> Spica (diamond right)
  [5, 7], // Heze -> Tau Vir
  [6, 8], // Spica -> Syrma
  [8, 9], // Syrma -> Rijl al Awwa
];

const LYRIC_FONT_STACK: Record<
  LyricFontId,
  { family: string; weight: string; italic?: boolean; letterSpace?: string }
> = {
  cinema_wide: {
    family: '"Segoe UI Light", "Helvetica Neue", Arial, sans-serif',
    weight: '300',
    letterSpace: '0.14em',
  },
  editorial_italic: {
    family: '"Bodoni MT", Didot, Georgia, "Times New Roman", serif',
    weight: '700',
    italic: true,
  },
  bold_grotesk: {
    family: 'Impact, "Arial Black", "Segoe UI Black", sans-serif',
    weight: '900',
  },
  handwritten: {
    family: '"Segoe Script", Gabriola, "Brush Script MT", cursive',
    weight: '600',
    italic: true,
  },
  studio_mono: {
    family: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
    weight: '600',
  },
  classic_serif: {
    family: 'Garamond, "Palatino Linotype", "Book Antiqua", Georgia, serif',
    weight: '600',
  },
};

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function drawStarFlare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  intensity: number,
) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 5.2);
  glow.addColorStop(0, `rgba(255,255,255,${Math.min(1, 0.78 + intensity * 0.22)})`);
  glow.addColorStop(0.26, `${color}aa`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(x, y, radius * 5.2, 0, Math.PI * 2);
  ctx.fill();

  const spikeLen = radius * (3.2 + intensity * 5.0);
  ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.95, 0.42 + intensity * 0.52)})`;
  ctx.lineWidth = Math.max(1, radius * 0.32);
  ctx.beginPath();
  ctx.moveTo(x - spikeLen, y);
  ctx.lineTo(x + spikeLen, y);
  ctx.moveTo(x, y - spikeLen * 0.85);
  ctx.lineTo(x, y + spikeLen * 0.85);
  ctx.stroke();
  ctx.restore();
}

let cachedWinterCabinImg: HTMLImageElement | null = null;
function getWinterCabinImage(): HTMLImageElement | null {
  if (typeof Image === 'undefined') return null;
  if (!cachedWinterCabinImg) {
    const img = new Image();
    img.src = './visualizer/winter-cabin.jpg';
    cachedWinterCabinImg = img;
  }
  return cachedWinterCabinImg;
}

/** Deterministic pseudo-random helper in [0, 1) */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/** HiDPI Foreground Layer 1: Accurate Virgo Constellation + Realistic Pouring Rain + Unbroken Shooting Stars */
function renderNeonRainForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, time, kickPulse, energy, high, particles, palette, bloom, state } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  // 1. Accurate astronomical Virgo constellation strictly in upper sky (y = 0.10..0.36)
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = `${palette.primary}52`;
  ctx.lineWidth = 1.3 * scale;
  ctx.shadowBlur = 10 * bloom * scale;
  ctx.shadowColor = palette.primary;
  ctx.beginPath();
  for (const [a, b] of VIRGO_EDGES) {
    ctx.moveTo(VIRGO_STARS[a].x * w, VIRGO_STARS[a].y * h);
    ctx.lineTo(VIRGO_STARS[b].x * w, VIRGO_STARS[b].y * h);
  }
  ctx.stroke();
  ctx.restore();

  const starBoost = VIRGO_STARS.map(() => kickPulse * 0.35);
  for (const p of particles) {
    const idx = Math.abs(p.pitch) % VIRGO_STARS.length;
    const decay = Math.pow(1 - p.age, 1.8);
    starBoost[idx] = Math.min(1.4, starBoost[idx] + p.velocity * decay);
  }
  for (let i = 0; i < VIRGO_STARS.length; i++) {
    const s = VIRGO_STARS[i];
    drawStarFlare(
      ctx,
      s.x * w,
      s.y * h,
      s.r * scale * (1 + starBoost[i] * 0.32),
      i === 6 ? palette.accent : palette.primary,
      starBoost[i],
    );
  }

  // 2. Unbroken, graceful shooting stars (persistent pool — each star ALWAYS finishes its full arc!)
  interface ShootingStar {
    startX: number;
    startY: number;
    spanX: number;
    spanY: number;
    bornTime: number;
    duration: number;
    color: string;
    width: number;
  }
  const mState = (state.__meteors ??= {
    list: [] as ShootingStar[],
    lastSpawnTime: -10,
    seq: 1,
  });

  // Handle rewind/seek cleanly
  if (time < mState.lastSpawnTime - 0.5) {
    mState.list = [];
    mState.lastSpawnTime = time - 2.0;
  }
  // Remove only meteors that have genuinely finished 100% of their flight
  mState.list = mState.list.filter((m: ShootingStar) => time >= m.bornTime && time <= m.bornTime + m.duration);

  const shouldSpawn =
    mState.list.length < 2 &&
    (time - mState.lastSpawnTime >= 3.4 || (time - mState.lastSpawnTime >= 1.8 && kickPulse > 0.55));
  if (shouldSpawn) {
    const idx = mState.seq++;
    const r1 = hash01(idx * 13.37);
    const r2 = hash01(idx * 29.71);
    const dir = r1 > 0.5 ? 1 : -1;
    mState.list.push({
      startX: dir > 0 ? w * (0.08 + r2 * 0.48) : w * (0.44 + r2 * 0.48),
      startY: h * (0.04 + hash01(idx * 7.13) * 0.16),
      spanX: dir * w * (0.24 + hash01(idx * 41.9) * 0.14),
      spanY: h * (0.12 + hash01(idx * 19.3) * 0.08),
      bornTime: time,
      duration: 1.25 + hash01(idx * 5.3) * 0.45,
      color: idx % 2 === 0 ? palette.accent : palette.primary,
      width: (1.9 + hash01(idx * 11.1) * 1.2) * scale,
    });
    mState.lastSpawnTime = time;
  }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const m of mState.list as ShootingStar[]) {
    const progress = (time - m.bornTime) / m.duration;
    const alpha = Math.pow(Math.sin(progress * Math.PI), 0.7);
    if (alpha <= 0.015) continue;
    const headX = m.startX + m.spanX * progress;
    const headY = m.startY + m.spanY * progress;
    const tailFrac = Math.min(progress, 0.26) * (1 - progress * 0.3);
    const tailX = headX - m.spanX * tailFrac;
    const tailY = headY - m.spanY * tailFrac;

    const g = ctx.createLinearGradient(headX, headY, tailX, tailY);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(0.28, `${m.color}cc`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = m.width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(headX, headY);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();

    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.beginPath();
    ctx.arc(headX, headY, m.width * 0.72, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 3. Realistic 3-layer fast pouring rain (continuous physical velocity driven by frame.time!)
  const rainCount = 210;
  const horizonY = h * 0.72;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < rainCount; i++) {
    const layer = i % 3; // 0 = far/fine, 1 = mid, 2 = near/fast
    const s1 = hash01(i * 17.13 + 1.3);
    const s2 = hash01(i * 31.71 + 4.7);
    const s3 = hash01(i * 53.29 + 9.1);

    // Constant per-drop physical speed (NEVER modulate speed inside time*speed or rain jumps backwards!)
    const speed = 1.65 + layer * 0.8 + s3 * 0.55;
    const yNorm = ((s2 + time * speed) % 1.18 + 1.18) % 1.18 - 0.12;
    const slant = 0.14 + layer * 0.02;
    const xBase = ((s1 - time * speed * slant) % 1.2 + 1.2) % 1.2 - 0.1;

    const x = xBase * w;
    const y = yNorm * h;
    const len = (18 + layer * 14 + s3 * 16) * scale;
    const dx = -len * slant;
    const dy = len;
    const alpha = (0.14 + layer * 0.11 + high * 0.08) * (0.65 + s3 * 0.35);

    const rg = ctx.createLinearGradient(x, y, x + dx, y + dy);
    rg.addColorStop(0, 'rgba(180,220,255,0)');
    rg.addColorStop(0.75, `rgba(200,232,255,${alpha * 0.65})`);
    rg.addColorStop(1, `rgba(240,250,255,${alpha})`);
    ctx.strokeStyle = rg;
    ctx.lineWidth = (0.75 + layer * 0.45) * scale;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();

    // Subtle puddle splash spark when near-layer raindrop hits the wet ground
    if (layer === 2 && y + dy > horizonY && y + dy < horizonY + h * 0.16 && s1 > 0.35) {
      const splashY = horizonY + ((s1 * 13.7) % 1) * h * 0.22;
      const splashPhase = ((y + dy - horizonY) / (h * 0.16)) % 1;
      const sr = (2 + splashPhase * 10) * scale;
      ctx.strokeStyle = `rgba(210,238,255,${(1 - splashPhase) * 0.28})`;
      ctx.lineWidth = 0.9 * scale;
      ctx.beginPath();
      ctx.ellipse(x + dx, splashY, sr, sr * 0.26, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** HiDPI Foreground Layer 2: Physically-Lit Holographic Vinyl Sanctuary (seamless loop rotation!) */
function renderVinylForeground(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
) {
  const { width: w, height: h, loopPhase, bass, kickPulse, spectrum, palette, bloom } = frame;
  const cx = w * 0.5;
  const cy = h * 0.47;
  const minDim = Math.min(w, h);
  const discR = minDim * (0.22 + kickPulse * 0.015);

  const bars = 96;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < bars; i++) {
    const a = (i / bars) * Math.PI * 2 - Math.PI / 2;
    const mir = i < bars / 2 ? i / (bars / 2) : (bars - i) / (bars / 2);
    const specIdx = Math.min(63, Math.floor(mir * 63));
    const mag = spectrum[specIdx] || 0;
    const len = minDim * (0.016 + Math.pow(mag, 1.15) * 0.145 + bass * 0.02);
    const r0 = discR + minDim * 0.024;
    const r1 = r0 + len;

    const grad = ctx.createLinearGradient(
      Math.cos(a) * r0,
      Math.sin(a) * r0,
      Math.cos(a) * r1,
      Math.sin(a) * r1,
    );
    grad.addColorStop(0, palette.primary);
    grad.addColorStop(0.6, palette.secondary);
    grad.addColorStop(1, palette.accent);

    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(1.8, minDim * 0.0046);
    ctx.lineCap = 'round';
    ctx.shadowBlur = 12 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.translate(cx, cy);
  const dropShadow = ctx.createRadialGradient(0, 0, discR * 0.85, 0, 0, discR * 1.28);
  dropShadow.addColorStop(0, 'rgba(0,0,0,0.75)');
  dropShadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = dropShadow;
  ctx.beginPath();
  ctx.arc(0, 0, discR * 1.28, 0, Math.PI * 2);
  ctx.fill();

  // Exact 4 full rotations per loop cycle -> 100% seamless loop!
  ctx.save();
  ctx.rotate(loopPhase * Math.PI * 2 * 4);

  const vinylGrad = ctx.createRadialGradient(0, 0, discR * 0.1, 0, 0, discR);
  vinylGrad.addColorStop(0, '#12151f');
  vinylGrad.addColorStop(0.7, '#090b12');
  vinylGrad.addColorStop(1, '#181c2a');
  ctx.fillStyle = vinylGrad;
  ctx.beginPath();
  ctx.arc(0, 0, discR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255,255,255,0.065)';
  ctx.lineWidth = Math.max(0.8, minDim * 0.0012);
  for (let g = 0.56; g <= 0.96; g += 0.045) {
    ctx.beginPath();
    ctx.arc(0, 0, discR * g, 0, Math.PI * 2);
    ctx.stroke();
  }

  const artR = discR * 0.54;
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, artR, 0, Math.PI * 2);
  ctx.clip();
  if (coverImg && coverImg.complete && coverImg.naturalWidth > 0) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(coverImg, -artR, -artR, artR * 2, artR * 2);
  } else {
    const cg = ctx.createLinearGradient(-artR, -artR, artR, artR);
    cg.addColorStop(0, palette.primary);
    cg.addColorStop(0.5, palette.secondary);
    cg.addColorStop(1, palette.accent);
    ctx.fillStyle = cg;
    ctx.fillRect(-artR, -artR, artR * 2, artR * 2);
  }
  ctx.restore();
  ctx.restore();

  const sheen = ctx.createLinearGradient(-discR, -discR, discR, discR);
  sheen.addColorStop(0, 'rgba(255,255,255,0.22)');
  sheen.addColorStop(0.35, 'rgba(255,255,255,0.02)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(0.75, 'rgba(255,255,255,0.06)');
  sheen.addColorStop(1, 'rgba(255,255,255,0.16)');
  ctx.fillStyle = sheen;
  ctx.beginPath();
  ctx.arc(0, 0, discR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `${palette.primary}99`;
  ctx.lineWidth = Math.max(1.5, minDim * 0.0028);
  ctx.beginPath();
  ctx.arc(0, 0, discR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#070910';
  ctx.beginPath();
  ctx.arc(0, 0, discR * 0.065, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

/** HiDPI Cinema Scene 3: Moody December Winter Forest & Cabin Plate + Live Hearth Glow, Chimney Smoke & 3-Layer Snowfall */
function renderWinterCabinForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, time, loopPhase, bass, mid, high, energy, kickPulse, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);
  const img = getWinterCabinImage();

  // 1. Cover-fit the painterly December twilight cabin artwork with gentle cinema zoom breathing
  const breathe = 1.02 + Math.sin(loopPhase * Math.PI * 2) * 0.012 + bass * 0.014;
  let drawX = 0;
  let drawY = 0;
  let drawW = w;
  let drawH = h;

  if (img && img.complete && img.naturalWidth > 0) {
    const imgAspect = img.naturalWidth / img.naturalHeight;
    const viewAspect = w / h;
    if (viewAspect > imgAspect) {
      drawW = w * breathe;
      drawH = drawW / imgAspect;
    } else {
      drawH = h * breathe;
      drawW = drawH * imgAspect;
    }
    drawX = (w - drawW) * 0.5;
    drawY = (h - drawH) * 0.5;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, drawX, drawY, drawW, drawH);
    ctx.restore();
  }

  // Helper mapping normalized artwork coords (0..1) into cover-fitted canvas pixels
  const px = (nx: number) => drawX + nx * drawW;
  const py = (ny: number) => drawY + ny * drawH;

  // 2. Live warm amber hearthlight pulsing softly from the cabin windows & onto the snow clearing
  const warmth = 0.28 + bass * 0.42 + kickPulse * 0.22;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const winX = px(0.625);
  const winY = py(0.678);
  const winR = drawW * (0.11 + bass * 0.035);
  const wg = ctx.createRadialGradient(winX, winY, 0, winX, winY, winR);
  wg.addColorStop(0, `rgba(255, 200, 110, ${Math.min(0.65, warmth * 0.72 * bloom)})`);
  wg.addColorStop(0.45, `rgba(255, 140, 48, ${Math.min(0.42, warmth * 0.36 * bloom)})`);
  wg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = wg;
  ctx.beginPath();
  ctx.arc(winX, winY, winR, 0, Math.PI * 2);
  ctx.fill();

  // Subtle aurora shimmer breathing gently in the upper sky
  const aurX = px(0.55);
  const aurY = py(0.16);
  const aurR = drawW * 0.28;
  const ag = ctx.createRadialGradient(aurX, aurY, 0, aurX, aurY, aurR);
  const aurAlpha = (0.08 + mid * 0.14 + high * 0.12) * bloom;
  ag.addColorStop(0, `rgba(56, 224, 212, ${aurAlpha})`);
  ag.addColorStop(0.55, `rgba(45, 140, 220, ${aurAlpha * 0.45})`);
  ag.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = ag;
  ctx.beginPath();
  ctx.arc(aurX, aurY, aurR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 3. Soft curling translucent chimney smoke rising from the cabin chimney (0.658, 0.555)
  const chimX = px(0.658);
  const chimY = py(0.552);
  ctx.save();
  for (let i = 0; i < 10; i++) {
    const p = ((time * 0.16 + i / 10) % 1 + 1) % 1;
    const sx = chimX + Math.sin(p * Math.PI * 3 + i) * 10 * scale + p * 32 * scale;
    const sy = chimY - p * drawH * 0.24;
    const sr = (6 + p * 26) * scale;
    const alpha = Math.sin(p * Math.PI) * (0.14 + energy * 0.06);
    const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
    sg.addColorStop(0, `rgba(220, 234, 250, ${alpha})`);
    sg.addColorStop(1, 'rgba(220, 234, 250, 0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 4. 170 ultra-realistic, zero-clipping 3-layer wind-drifted falling snowflakes
  const snowCount = 170;
  ctx.save();
  for (let i = 0; i < snowCount; i++) {
    const layer = i % 3; // 0 = distant crisp, 1 = mid, 2 = near soft bokeh
    const s1 = hash01(i * 19.7 + 2.1);
    const s2 = hash01(i * 43.3 + 7.9);
    const s3 = hash01(i * 67.1 + 3.3);

    const fallSpeed = 0.085 + layer * 0.065 + s3 * 0.04;
    const yNorm = ((s2 + time * fallSpeed) % 1.12 + 1.12) % 1.12 - 0.06;
    const sway = Math.sin(time * (0.9 + s3 * 0.9) + i * 1.7) * (0.018 + layer * 0.012);
    const windDrift = -time * (0.022 + layer * 0.014);
    const xNorm = (((s1 + sway + windDrift) % 1.12) + 1.12) % 1.12 - 0.06;

    const fx = xNorm * w;
    const fy = yNorm * h;
    const r = (1.1 + layer * 1.55 + s3 * (layer === 2 ? 2.8 : 1.0)) * scale;
    const alpha = (layer === 2 ? 0.42 : 0.55 + layer * 0.14) * (0.6 + s3 * 0.4);

    if (layer === 2) {
      // Soft out-of-focus bokeh snowflake
      const fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, r * 2.1);
      fg.addColorStop(0, `rgba(240, 248, 255, ${alpha})`);
      fg.addColorStop(0.5, `rgba(220, 238, 255, ${alpha * 0.45})`);
      fg.addColorStop(1, 'rgba(220, 238, 255, 0)');
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(fx, fy, r * 2.1, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = `rgba(235, 245, 255, ${alpha})`;
      ctx.beginPath();
      ctx.arc(fx, fy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // Subtle cinematic edge vignette
  const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.34, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(3,6,14,0.48)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);
}

/** HiDPI Foreground Layer 4: Liquid Aurora Persistent Prismatic Shockwaves */
function renderPrismForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, particles, palette, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const p of particles) {
    const t = easeOutCubic(p.age);
    const alpha = Math.pow(1 - p.age, 1.4) * 0.72;
    if (alpha <= 0.02) continue;
    const nx = w * (0.12 + p.normPitch * 0.76);
    const ny = h * (0.24 + p.seed * 0.52);
    const r = (14 + t * 135) * scale;
    ctx.strokeStyle = p.color || palette.accent;
    ctx.lineWidth = Math.max(1.1, 3.0 * (1 - p.age) * scale);
    ctx.globalAlpha = alpha;
    ctx.shadowBlur = 20 * bloom * scale;
    ctx.shadowColor = p.color || palette.glow;
    ctx.beginPath();
    ctx.arc(nx, ny, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * 6 Radically Distinct Production-Grade Caption Engines:
 * - highlight_box: gliding colored highlighter pill that morphs & slides behind each active word
 * - blur_focus: real optical rack-focus (unfocused words blurred via ctx.filter, active word razor-sharp)
 * - karaoke_wipe: true pixel-accurate left-to-right clipped fill sweep across each word
 * - kinetic_impact: 2-line editorial split-card with huge tilted hero word & RGB chromatic slam
 * - typewriter_cursor: character-by-character live reveal with blinking glowing block cursor
 * - spotlight_beam: radial stage light beam gliding horizontally across the sentence
 */
function renderWordSyncedLyrics(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  forceCenter = false,
) {
  const { width: w, height: h, time, beat, syncedPhrase, lyricStyle, kickPulse, palette, bloom, state } = frame;
  if (!syncedPhrase || syncedPhrase.words.length === 0) return;

  const minDim = Math.min(w, h);
  const pad = Math.round(minDim * 0.065);
  const fontSpec = LYRIC_FONT_STACK[lyricStyle.font] || LYRIC_FONT_STACK.editorial_italic;
  const fontPrefix = `${fontSpec.italic ? 'italic ' : ''}${fontSpec.weight}`;
  const baseFontSize = Math.round(minDim * 0.052 * lyricStyle.size);

  const posY =
    forceCenter || lyricStyle.position === 'center'
      ? h * 0.5
      : lyricStyle.position === 'top'
      ? pad + baseFontSize * 1.65
      : h - pad - baseFontSize * 0.85;

  const enterT = Math.max(0, Math.min(1, (beat - (syncedPhrase.startBeat - 0.40)) / 0.45));
  const exitT = Math.max(0, Math.min(1, ((syncedPhrase.endBeat + 0.65) - beat) / 0.40));
  const phraseAlpha = Math.min(easeOutCubic(enterT), easeOutCubic(exitT));
  const formatWord = (txt: string) => (lyricStyle.uppercase ? txt.toUpperCase() : txt);

  // =========================================================================
  // ENGINE 1: KINETIC IMPACT — 2-Line Split Card + Tilted Huge Word + RGB Slam
  // =========================================================================
  if (lyricStyle.style === 'kinetic_impact') {
    const idx = Math.max(0, syncedPhrase.activeIndex);
    const activeTok = syncedPhrase.words[idx] || syncedPhrase.words[0];
    const prog = Math.max(0, Math.min(1, activeTok.progress));
    const slam = Math.max(0, 1 - prog * 5.0); // crisp 200ms impact decay
    const scale = 1 + slam * 0.22 + kickPulse * 0.03;
    const tilt = ((idx % 2 === 0 ? -1 : 1) * 0.045) * (1 - prog * 0.5);
    const heroFont = Math.round(baseFontSize * 1.62);
    const ctxFont = Math.max(13, Math.round(baseFontSize * 0.44));
    const heroWord = formatWord(activeTok.word);

    ctx.save();
    ctx.globalAlpha = phraseAlpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Upper wide-tracked context line
    ctx.font = `600 ${ctxFont}px "Segoe UI", Inter, sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.shadowBlur = 8;
    ctx.shadowColor = 'rgba(0,0,0,0.8)';
    ctx.fillText(syncedPhrase.line.toUpperCase(), w * 0.5, posY - heroFont * 0.68);

    // Tilted slamming hero word with RGB chromatic split echo on onset
    ctx.translate(w * 0.5, posY + heroFont * 0.08);
    ctx.rotate(tilt);
    ctx.scale(scale, scale);
    ctx.font = `${fontPrefix} ${heroFont}px ${fontSpec.family}`;

    if (slam > 0.04) {
      const splitPx = slam * 10;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = phraseAlpha * slam * 0.75;
      ctx.fillStyle = '#22d3ee';
      ctx.fillText(heroWord, -splitPx, -splitPx * 0.25);
      ctx.fillStyle = '#f43f5e';
      ctx.fillText(heroWord, splitPx, splitPx * 0.25);
      ctx.restore();
    }

    ctx.shadowBlur = 28 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(heroWord, 0, 0);
    ctx.restore();
    return;
  }

  // =========================================================================
  // ENGINE 2: TYPEWRITER CURSOR — Character-by-Character Reveal + Blinking Block
  // =========================================================================
  if (lyricStyle.style === 'typewriter_cursor') {
    const drawFontSize = Math.round(baseFontSize * 0.92);
    let revealed = '';
    for (let i = 0; i < syncedPhrase.words.length; i++) {
      const tok = syncedPhrase.words[i];
      const wTxt = formatWord(tok.word);
      if (tok.sung) {
        revealed += (revealed ? ' ' : '') + wTxt;
      } else if (tok.active) {
        const chars = Math.max(1, Math.ceil(Math.max(0, Math.min(1, tok.progress)) * wTxt.length));
        revealed += (revealed ? ' ' : '') + wTxt.slice(0, chars);
        break;
      } else {
        break;
      }
    }

    ctx.save();
    ctx.globalAlpha = phraseAlpha;
    ctx.font = `${fontPrefix} ${drawFontSize}px ${fontSpec.family}`;
    const fullW = ctx.measureText(formatWord(syncedPhrase.line)).width;
    const fitScale = fullW > w * 0.84 ? (w * 0.84) / fullW : 1;
    const finalSize = Math.max(16, Math.round(drawFontSize * fitScale));
    ctx.font = `${fontPrefix} ${finalSize}px ${fontSpec.family}`;

    const measuredW = ctx.measureText(revealed).width;
    const startX = w * 0.5 - Math.min(w * 0.84, fullW * fitScale) * 0.5;

    // Subtle film-script rule bar underneath
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(startX, posY + finalSize * 0.68, Math.min(w * 0.84, fullW * fitScale), 1.5);
    ctx.fillStyle = palette.primary;
    ctx.fillRect(startX, posY + finalSize * 0.68, measuredW, 2);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.shadowBlur = 16 * bloom;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(revealed, startX, posY);

    // Blinking glowing block cursor
    const blink = Math.floor(time * 3.5) % 2 === 0;
    if (blink) {
      ctx.fillStyle = palette.primary;
      ctx.shadowBlur = 18 * bloom;
      ctx.shadowColor = palette.primary;
      ctx.fillRect(startX + measuredW + 4, posY - finalSize * 0.45, Math.max(6, finalSize * 0.24), finalSize * 0.9);
    }
    ctx.restore();
    return;
  }

  // Measure full phrase word-by-word for inline multi-word engines (highlight_box, blur_focus, karaoke_wipe, spotlight_beam)
  ctx.save();
  ctx.globalAlpha = phraseAlpha;
  ctx.font = `${fontPrefix} ${baseFontSize}px ${fontSpec.family}`;
  const spaceMult = lyricStyle.font === 'cinema_wide' ? 1.55 : 1.2;
  const formatted = syncedPhrase.words.map((tok) => ({
    tok,
    text: formatWord(tok.word),
  }));
  const spaceW = ctx.measureText(' ').width * spaceMult;
  const widths = formatted.map((f) => ctx.measureText(f.text).width);
  let totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, formatted.length - 1);

  const maxW = w * 0.86;
  const fitScale = totalW > maxW ? maxW / totalW : 1;
  const drawFontSize = Math.max(16, Math.round(baseFontSize * fitScale));
  ctx.font = `${fontPrefix} ${drawFontSize}px ${fontSpec.family}`;
  const adjSpaceW = ctx.measureText(' ').width * spaceMult;
  const adjWidths = formatted.map((f) => ctx.measureText(f.text).width);
  totalW = adjWidths.reduce((a, b) => a + b, 0) + adjSpaceW * Math.max(0, formatted.length - 1);

  const wordXs: number[] = [];
  let cxCursor = w * 0.5 - totalW * 0.5;
  for (let i = 0; i < formatted.length; i++) {
    wordXs.push(cxCursor);
    cxCursor += adjWidths[i] + adjSpaceW;
  }

  const activeIdx = Math.max(0, Math.min(formatted.length - 1, syncedPhrase.activeIndex));

  // =========================================================================
  // ENGINE 3: HIGHLIGHT BOX — Gliding Colored Highlighter Pill Behind Active Word
  // =========================================================================
  if (lyricStyle.style === 'highlight_box') {
    const padX = Math.round(drawFontSize * 0.28);
    const padY = Math.round(drawFontSize * 0.18);
    const targetX = wordXs[activeIdx] - padX;
    const targetW = adjWidths[activeIdx] + padX * 2;
    const pillState = (state.__hlPill ??= { x: targetX, w: targetW, phrase: syncedPhrase.line });
    if (pillState.phrase !== syncedPhrase.line) {
      pillState.x = targetX;
      pillState.w = targetW;
      pillState.phrase = syncedPhrase.line;
    } else {
      pillState.x += (targetX - pillState.x) * 0.28;
      pillState.w += (targetW - pillState.w) * 0.28;
    }

    // Gliding luminous highlighter bar
    ctx.save();
    ctx.fillStyle = palette.primary;
    ctx.shadowBlur = 24 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.beginPath();
    ctx.roundRect(
      pillState.x,
      posY - drawFontSize * 0.56 - padY * 0.4,
      pillState.w,
      drawFontSize * 1.12 + padY * 0.8,
      Math.round(drawFontSize * 0.24),
    );
    ctx.fill();
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < formatted.length; i++) {
      const isAct = i === activeIdx;
      ctx.save();
      ctx.shadowBlur = isAct ? 0 : 12;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.fillStyle = isAct ? '#060913' : formatted[i].tok.sung ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.48)';
      ctx.fillText(formatted[i].text, wordXs[i], posY);
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // =========================================================================
  // ENGINE 4: RACK-FOCUS BLUR — Real Optical Depth-of-Field Blur on Inactive Words
  // =========================================================================
  if (lyricStyle.style === 'blur_focus') {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < formatted.length; i++) {
      const isAct = i === activeIdx;
      const dist = Math.abs(i - activeIdx);
      const blurPx = isAct ? 0 : Math.min(5.0, dist * 2.0 + 1.2);
      ctx.save();
      if (blurPx > 0.1) {
        ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
      }
      ctx.fillStyle = isAct ? '#ffffff' : formatted[i].tok.sung ? 'rgba(255,255,255,0.68)' : 'rgba(255,255,255,0.42)';
      ctx.shadowBlur = isAct ? 26 * bloom : 8;
      ctx.shadowColor = isAct ? palette.glow : 'rgba(0,0,0,0.8)';
      const lift = isAct ? -drawFontSize * 0.08 : 0;
      ctx.fillText(formatted[i].text, wordXs[i], posY + lift);
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // =========================================================================
  // ENGINE 5: SPOTLIGHT BEAM — Gliding Radial Light Sweeping Across the Phrase
  // =========================================================================
  if (lyricStyle.style === 'spotlight_beam') {
    const activeTok = formatted[activeIdx].tok;
    const sweepX = wordXs[activeIdx] + adjWidths[activeIdx] * Math.max(0, Math.min(1, activeTok.progress));
    const spotRadius = Math.max(drawFontSize * 3.2, totalW * 0.28);

    // Subtle horizontal light pool behind text
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const pool = ctx.createRadialGradient(sweepX, posY, 0, sweepX, posY, spotRadius);
    pool.addColorStop(0, `${palette.primary}38`);
    pool.addColorStop(0.5, `${palette.accent}18`);
    pool.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = pool;
    ctx.fillRect(w * 0.5 - totalW * 0.65, posY - drawFontSize * 1.4, totalW * 1.3, drawFontSize * 2.8);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < formatted.length; i++) {
      const wordCenter = wordXs[i] + adjWidths[i] * 0.5;
      const lit = Math.exp(-Math.pow((wordCenter - sweepX) / (spotRadius * 0.65), 2));
      ctx.save();
      ctx.shadowBlur = (8 + lit * 26) * bloom;
      ctx.shadowColor = lit > 0.4 ? '#ffdfa0' : 'rgba(0,0,0,0.85)';
      ctx.fillStyle = `rgba(255, ${Math.round(235 + lit * 20)}, ${Math.round(200 + lit * 55)}, ${0.22 + lit * 0.78})`;
      ctx.fillText(formatted[i].text, wordXs[i], posY);
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // =========================================================================
  // ENGINE 6: KARAOKE WIPE — True Pixel-Accurate Left-to-Right Clipped Fill Sweep
  // =========================================================================
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < formatted.length; i++) {
    const { tok, text } = formatted[i];
    const wx = wordXs[i];
    const ww = adjWidths[i];
    const fillFrac = tok.sung ? 1 : tok.active ? Math.max(0, Math.min(1, tok.progress)) : 0;

    // 1. Base dimmed word
    ctx.save();
    ctx.shadowBlur = 10;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.fillStyle = 'rgba(255,255,255,0.30)';
    ctx.fillText(text, wx, posY);
    ctx.restore();

    // 2. Clipped bright glowing fill swept left-to-right pixel-by-pixel!
    if (fillFrac > 0.005) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(wx - 4, posY - drawFontSize, ww * fillFrac + 4, drawFontSize * 2);
      ctx.clip();
      ctx.shadowBlur = 22 * bloom;
      ctx.shadowColor = palette.glow;
      ctx.fillStyle = fillFrac < 0.99 ? palette.primary : '#ffffff';
      ctx.fillText(text, wx, posY);
      ctx.restore();
    }
  }
  ctx.restore();
}

/** HiDPI Foreground Layer 5: Concert Stage Typography (shows word-synced lyrics or section hero) */
function renderKineticForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  if (frame.showLyrics && frame.syncedPhrase) {
    renderWordSyncedLyrics(ctx, frame, true);
    return;
  }
  const { width: w, height: h, kickPulse, activeSection, palette, bloom, lyricStyle } = frame;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const fontSpec = LYRIC_FONT_STACK[lyricStyle.font] || LYRIC_FONT_STACK.editorial_italic;

  const heroText = activeSection?.name || frame.project.title;
  const subText = frame.project.subtitle;
  const scale = 1 + kickPulse * 0.045;
  const heroSize = Math.round(minDim * 0.115 * Math.max(0.75, Math.min(1.4, lyricStyle.size)));
  const subSize = Math.max(16, Math.round(minDim * 0.03));

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${heroSize}px ${fontSpec.family}`;
  ctx.shadowBlur = 38 * bloom;
  ctx.shadowColor = palette.glow;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(heroText.toUpperCase().slice(0, 24), 0, -heroSize * 0.1);

  ctx.shadowBlur = 12;
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.font = `600 ${subSize}px ${fontSpec.family}`;
  ctx.fillStyle = palette.primary;
  ctx.fillText(subText.slice(0, 62), 0, heroSize * 0.6);
  ctx.restore();
}

/** Shared Cinema Overlays: Glassmorphic Cover Art, Crisp HUD, Word-Synced Lyrics */
export function renderSharedOverlays(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
  effectiveSceneId: string,
) {
  const { width: w, height: h, palette, bloom } = frame;
  const minDim = Math.min(w, h);
  const pad = Math.round(minDim * 0.048);

  if (frame.showTrackHud || (frame.showCoverArt && effectiveSceneId !== 'vinyl_stage')) {
    let textX = pad;
    const topY = pad;
    const artSize = Math.round(minDim * 0.1);

    if (
      frame.showCoverArt &&
      coverImg &&
      coverImg.complete &&
      coverImg.naturalWidth > 0 &&
      effectiveSceneId !== 'vinyl_stage'
    ) {
      ctx.save();
      ctx.shadowBlur = 24;
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.beginPath();
      ctx.roundRect(pad, topY, artSize, artSize, Math.round(artSize * 0.16));
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(coverImg, pad, topY, artSize, artSize);
      ctx.restore();

      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = Math.max(1.2, minDim * 0.002);
      ctx.beginPath();
      ctx.roundRect(pad, topY, artSize, artSize, Math.round(artSize * 0.16));
      ctx.stroke();
      textX = pad + artSize + Math.round(minDim * 0.022);
    }

    if (frame.showTrackHud) {
      const titleSize = Math.max(18, Math.round(minDim * 0.036));
      const subSize = Math.max(12, Math.round(titleSize * 0.54));
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `800 ${titleSize}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = '#ffffff';
      ctx.shadowBlur = 16 * bloom;
      ctx.shadowColor = 'rgba(0,0,0,0.78)';
      ctx.fillText(frame.project.title, textX, topY + 2);

      ctx.shadowBlur = 8;
      ctx.font = `500 ${subSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = 'rgba(255,255,255,0.78)';
      ctx.fillText(frame.project.subtitle, textX, topY + titleSize + Math.round(minDim * 0.01));

      if (frame.activeSection) {
        ctx.textAlign = 'right';
        ctx.font = `700 ${subSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillStyle = frame.activeSection.color || palette.primary;
        ctx.shadowBlur = 14 * bloom;
        ctx.shadowColor = frame.activeSection.color || palette.primary;
        ctx.fillText(frame.activeSection.name.toUpperCase(), w - pad, topY + 6);
      }
      ctx.restore();
    }
  }

  // Word-Synced Karaoke Lyrics (rendered on all scenes except kinetic_lyrics which renders centered)
  if (frame.showLyrics && frame.syncedPhrase && effectiveSceneId !== 'kinetic_lyrics') {
    renderWordSyncedLyrics(ctx, frame, false);
  }

  // Ultra-sleek progress hairline
  if (frame.showTrackHud) {
    const barH = Math.max(2, Math.round(h * 0.0035));
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(0, h - barH, w, barH);
    const pg = ctx.createLinearGradient(0, 0, w, 0);
    pg.addColorStop(0, palette.primary);
    pg.addColorStop(0.5, palette.secondary);
    pg.addColorStop(1, palette.accent);
    ctx.fillStyle = pg;
    ctx.fillRect(0, h - barH, w * frame.progress, barH);
  }
}

/**
 * Transparent HiDPI 2D Overlay Pass (stacked directly over the live WebGL GPU canvas — zero readback!)
 */
export function renderBuiltinOverlay(
  ctx: CanvasRenderingContext2D,
  sceneId: string,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
) {
  ctx.clearRect(0, 0, frame.width, frame.height);
  switch (sceneId) {
    case 'vinyl_stage':
      renderVinylForeground(ctx, frame, coverImg);
      break;
    case 'winter_cabin':
    case 'horizon_grid':
      renderWinterCabinForeground(ctx, frame);
      break;
    case 'prism_ribbons':
      renderPrismForeground(ctx, frame);
      break;
    case 'kinetic_lyrics':
      renderKineticForeground(ctx, frame);
      break;
    case 'neon_rain':
    default:
      renderNeonRainForeground(ctx, frame);
      break;
  }
  renderSharedOverlays(ctx, frame, coverImg, sceneId);
}

/**
 * Unified Compositor for Offline MP4 Export (WebGL GPU shader + HiDPI foreground + word-synced lyrics).
 */
export function renderBuiltinScene(
  ctx: CanvasRenderingContext2D,
  sceneId: string,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
  webgl?: VirgoWebGLRenderer | null,
) {
  const { width: w, height: h, palette } = frame;

  if (webgl && webgl.available && webgl.render(sceneId, frame)) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(webgl.canvas, 0, 0, w, h);
  } else {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, palette.bgTop);
    grad.addColorStop(1, palette.bgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  switch (sceneId) {
    case 'vinyl_stage':
      renderVinylForeground(ctx, frame, coverImg);
      break;
    case 'winter_cabin':
    case 'horizon_grid':
      renderWinterCabinForeground(ctx, frame);
      break;
    case 'prism_ribbons':
      renderPrismForeground(ctx, frame);
      break;
    case 'kinetic_lyrics':
      renderKineticForeground(ctx, frame);
      break;
    case 'neon_rain':
    default:
      renderNeonRainForeground(ctx, frame);
      break;
  }

  renderSharedOverlays(ctx, frame, coverImg, sceneId);
}
