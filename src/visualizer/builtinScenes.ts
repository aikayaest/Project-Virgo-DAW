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

const LYRIC_FONT_STACK: Record<LyricFontId, string> = {
  sans: 'Inter, "Segoe UI", system-ui, sans-serif',
  display: '"Montserrat", "Segoe UI", system-ui, sans-serif',
  serif: 'Georgia, "Playfair Display", "Times New Roman", serif',
  mono: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
  poster: 'Impact, "Arial Black", "Segoe UI Black", sans-serif',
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

/** HiDPI Foreground Layer 1: Accurate Virgo Constellation + Uninterrupted Shooting Stars */
function renderNeonRainForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, loopPhase, kickPulse, particles, palette, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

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

  const drawMeteor = (
    startX: number,
    startY: number,
    spanX: number,
    spanY: number,
    progress: number,
    color: string,
    widthPx: number,
  ) => {
    if (progress <= 0 || progress >= 1) return;
    const alpha = Math.pow(Math.sin(progress * Math.PI), 0.75);
    if (alpha <= 0.02) return;
    const headX = startX + spanX * progress;
    const headY = startY + spanY * progress;
    const tailFrac = Math.min(progress, 0.24) * (1 - progress * 0.35);
    const tailX = headX - spanX * tailFrac;
    const tailY = headY - spanY * tailFrac;

    const g = ctx.createLinearGradient(headX, headY, tailX, tailY);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(0.28, `${color}cc`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = widthPx;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(headX, headY);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();

    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.beginPath();
    ctx.arc(headX, headY, widthPx * 0.75, 0, Math.PI * 2);
    ctx.fill();
  };

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // 2 seamless ambient periodic shooting stars in the upper sky (always alive & looping!)
  const amb1 = (loopPhase * 2.0) % 1;
  if (amb1 < 0.32) {
    drawMeteor(w * 0.14, h * 0.08, w * 0.30, h * 0.16, amb1 / 0.32, palette.primary, 2.2 * scale);
  }
  const amb2 = (loopPhase * 2.0 + 0.54) % 1;
  if (amb2 < 0.30) {
    drawMeteor(w * 0.56, h * 0.06, w * 0.26, h * 0.14, amb2 / 0.30, palette.accent, 2.0 * scale);
  }

  // Note-triggered shooting stars (capped to 10 cleanest arcs, strictly in upper sky!)
  const meteorNotes = particles.slice(0, 10);
  for (const p of meteorNotes) {
    const startX = w * (0.06 + p.normPitch * 0.62);
    const startY = h * (0.05 + p.seed * 0.20);
    drawMeteor(
      startX,
      startY,
      w * 0.24,
      h * 0.13,
      p.age,
      p.color || palette.accent,
      (1.7 + p.velocity * 1.8) * scale,
    );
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

function drawPineTree(
  ctx: CanvasRenderingContext2D,
  x: number,
  baseY: number,
  height: number,
  width: number,
  fill: string,
  snowTint: string,
) {
  const tiers = 5;
  ctx.save();
  ctx.fillStyle = fill;
  ctx.fillRect(x - width * 0.07, baseY - height * 0.14, width * 0.14, height * 0.14);

  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const ty = baseY - height * (0.14 + t * 0.78);
    const tierH = height * (0.30 - t * 0.03);
    const tierW = width * (1.0 - t * 0.68);

    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(x, ty - tierH);
    ctx.lineTo(x - tierW * 0.5, ty);
    ctx.lineTo(x + tierW * 0.5, ty);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = snowTint;
    ctx.beginPath();
    ctx.moveTo(x, ty - tierH);
    ctx.lineTo(x - tierW * 0.24, ty - tierH * 0.44);
    ctx.lineTo(x + tierW * 0.18, ty - tierH * 0.52);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** HiDPI Foreground Layer 3: Moody December Winter Pine Forest & Glowing Cozy Cabin */
function renderWinterCabinForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, loopPhase, bass, energy, kickPulse, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);
  const groundY = h * 0.70;

  const backTrees = [
    { x: 0.05, h: 0.34, w: 0.085 },
    { x: 0.13, h: 0.28, w: 0.075 },
    { x: 0.21, h: 0.31, w: 0.08 },
    { x: 0.29, h: 0.23, w: 0.065 },
    { x: 0.37, h: 0.20, w: 0.055 },
    { x: 0.66, h: 0.22, w: 0.06 },
    { x: 0.74, h: 0.29, w: 0.075 },
    { x: 0.82, h: 0.35, w: 0.09 },
    { x: 0.91, h: 0.31, w: 0.085 },
    { x: 0.97, h: 0.38, w: 0.095 },
  ];
  for (const t of backTrees) {
    drawPineTree(
      ctx,
      t.x * w,
      groundY + h * 0.02,
      t.h * h,
      t.w * w,
      '#0b1422',
      'rgba(186, 214, 245, 0.18)',
    );
  }

  const cx = w * 0.52;
  const cabinW = Math.min(w * 0.18, h * 0.30);
  const cabinH = cabinW * 0.62;
  const cabinY = groundY + h * 0.015;
  const roofPeakY = cabinY - cabinH * 1.48;

  // Gently rising chimney smoke puffs (seamlessly periodic in loopPhase!)
  const chimX = cx + cabinW * 0.27;
  const chimTopY = roofPeakY + cabinH * 0.22;
  ctx.save();
  for (let i = 0; i < 8; i++) {
    const p = (loopPhase * 3.0 + i / 8) % 1;
    const sx = chimX + Math.sin(p * Math.PI * 3 + i) * 14 * scale + p * 34 * scale;
    const sy = chimTopY - p * h * 0.22;
    const sr = (7 + p * 26) * scale;
    const alpha = Math.sin(p * Math.PI) * (0.20 + energy * 0.08);
    const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
    sg.addColorStop(0, `rgba(215, 228, 245, ${alpha})`);
    sg.addColorStop(1, 'rgba(215, 228, 245, 0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  ctx.fillStyle = '#151c28';
  ctx.fillRect(chimX - cabinW * 0.055, chimTopY, cabinW * 0.11, cabinH * 0.62);

  ctx.fillStyle = '#131620';
  ctx.fillRect(cx - cabinW * 0.5, cabinY - cabinH, cabinW, cabinH);

  ctx.fillStyle = '#0e131e';
  ctx.beginPath();
  ctx.moveTo(cx, roofPeakY);
  ctx.lineTo(cx - cabinW * 0.64, cabinY - cabinH * 0.84);
  ctx.lineTo(cx + cabinW * 0.64, cabinY - cabinH * 0.84);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = 'rgba(218, 232, 248, 0.82)';
  ctx.lineWidth = Math.max(4, cabinW * 0.045);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - cabinW * 0.63, cabinY - cabinH * 0.85);
  ctx.lineTo(cx, roofPeakY);
  ctx.lineTo(cx + cabinW * 0.63, cabinY - cabinH * 0.85);
  ctx.stroke();

  const warmth = 0.78 + bass * 0.25 + kickPulse * 0.18;
  const drawWindow = (wx: number, wy: number, ww: number, wh: number) => {
    ctx.save();
    ctx.shadowBlur = 28 * bloom * warmth;
    ctx.shadowColor = '#ff9838';
    const wg = ctx.createLinearGradient(wx, wy, wx, wy + wh);
    wg.addColorStop(0, '#ffe8a8');
    wg.addColorStop(0.55, '#ffb44c');
    wg.addColorStop(1, '#e67822');
    ctx.fillStyle = wg;
    ctx.fillRect(wx, wy, ww, wh);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#1d1614';
    ctx.lineWidth = Math.max(1.2, ww * 0.09);
    ctx.beginPath();
    ctx.moveTo(wx + ww * 0.5, wy);
    ctx.lineTo(wx + ww * 0.5, wy + wh);
    ctx.moveTo(wx, wy + wh * 0.5);
    ctx.lineTo(wx + ww, wy + wh * 0.5);
    ctx.stroke();
    ctx.restore();
  };

  const winW = cabinW * 0.21;
  const winH = cabinH * 0.36;
  drawWindow(cx - cabinW * 0.34, cabinY - cabinH * 0.64, winW, winH);
  drawWindow(cx + cabinW * 0.13, cabinY - cabinH * 0.64, winW, winH);
  drawWindow(cx - winW * 0.38, roofPeakY + cabinH * 0.36, winW * 0.76, winW * 0.76);

  const frontTrees = [
    { x: 0.02, h: 0.50, w: 0.13 },
    { x: 0.11, h: 0.40, w: 0.105 },
    { x: 0.89, h: 0.42, w: 0.11 },
    { x: 0.98, h: 0.52, w: 0.135 },
  ];
  for (const t of frontTrees) {
    drawPineTree(
      ctx,
      t.x * w,
      h * 0.86,
      t.h * h,
      t.w * w,
      '#060b14',
      'rgba(180, 210, 240, 0.12)',
    );
  }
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

/** Word-Synced Karaoke Lyrics Renderer with Font, Style, Position & Size Controls */
function renderWordSyncedLyrics(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  forceCenter = false,
) {
  const { width: w, height: h, syncedPhrase, lyricStyle, kickPulse, palette, bloom } = frame;
  if (!syncedPhrase || syncedPhrase.words.length === 0) return;

  const minDim = Math.min(w, h);
  const pad = Math.round(minDim * 0.06);
  const fontFamily = LYRIC_FONT_STACK[lyricStyle.font] || LYRIC_FONT_STACK.sans;
  const weight = lyricStyle.font === 'poster' ? '900' : lyricStyle.font === 'serif' ? '700' : '800';
  const baseFontSize = Math.round(minDim * 0.052 * lyricStyle.size);

  const posY =
    forceCenter || lyricStyle.position === 'center'
      ? h * 0.5
      : lyricStyle.position === 'top'
      ? pad + baseFontSize * 1.6
      : h - pad - baseFontSize * 0.75;

  const formatWord = (txt: string) => (lyricStyle.uppercase ? txt.toUpperCase() : txt);

  // Style: Pop Word (single/active kinetic word punch!)
  if (lyricStyle.style === 'pop_word') {
    const idx = Math.max(0, syncedPhrase.activeIndex);
    const activeTok = syncedPhrase.words[idx] || syncedPhrase.words[0];
    const popProgress = Math.max(0, Math.min(1, activeTok.progress));
    const popScale = 1 + Math.sin(Math.min(1, popProgress * 2.5) * Math.PI) * 0.14 + kickPulse * 0.04;
    const popFont = Math.round(baseFontSize * 1.48);

    ctx.save();
    ctx.translate(w * 0.5, posY);
    ctx.scale(popScale, popScale);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `${weight} ${popFont}px ${fontFamily}`;
    ctx.shadowBlur = 34 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(formatWord(activeTok.word), 0, 0);
    ctx.restore();
    return;
  }

  // Measure full phrase word-by-word for centered karaoke layout
  ctx.save();
  ctx.font = `${weight} ${baseFontSize}px ${fontFamily}`;
  const spaceW = ctx.measureText(' ').width * 1.18;
  const formatted = syncedPhrase.words.map((tok) => ({
    tok,
    text: formatWord(tok.word),
  }));
  const widths = formatted.map((f) => ctx.measureText(f.text).width);
  let totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, formatted.length - 1);

  // Auto-fit if phrase exceeds 86% of canvas width
  const maxW = w * 0.86;
  const fitScale = totalW > maxW ? maxW / totalW : 1;
  const drawFontSize = Math.max(16, Math.round(baseFontSize * fitScale));
  ctx.font = `${weight} ${drawFontSize}px ${fontFamily}`;
  const adjSpaceW = ctx.measureText(' ').width * 1.18;
  const adjWidths = formatted.map((f) => ctx.measureText(f.text).width);
  totalW = adjWidths.reduce((a, b) => a + b, 0) + adjSpaceW * Math.max(0, formatted.length - 1);

  // Optional Cinema Pill frosted backdrop
  if (lyricStyle.style === 'cinema_pill') {
    const pillPadX = Math.round(drawFontSize * 0.72);
    const pillPadY = Math.round(drawFontSize * 0.42);
    const pillW = totalW + pillPadX * 2;
    const pillH = drawFontSize + pillPadY * 2;
    ctx.save();
    ctx.fillStyle = 'rgba(7, 10, 20, 0.72)';
    ctx.strokeStyle = `${palette.primary}66`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(w * 0.5 - pillW * 0.5, posY - pillH * 0.5, pillW, pillH, pillH * 0.36);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  let cursorX = w * 0.5 - totalW * 0.5;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < formatted.length; i++) {
    const { tok, text } = formatted[i];
    const wordW = adjWidths[i];
    const isActive = tok.active || i === syncedPhrase.activeIndex;
    const wordCx = cursorX + wordW * 0.5;

    ctx.save();
    if (isActive) {
      const spring = 1 + Math.sin(Math.max(0, Math.min(1, tok.progress)) * Math.PI) * 0.09;
      ctx.translate(wordCx, posY - drawFontSize * 0.05);
      ctx.scale(spring, spring);
      ctx.translate(-wordCx, -posY);
    }

    if (lyricStyle.style === 'outline_neon') {
      ctx.lineWidth = Math.max(1.5, drawFontSize * 0.045);
      ctx.strokeStyle = isActive ? palette.accent : tok.sung ? palette.primary : 'rgba(255,255,255,0.42)';
      ctx.shadowBlur = isActive ? 28 * bloom : 8 * bloom;
      ctx.shadowColor = isActive ? palette.accent : palette.primary;
      ctx.strokeText(text, cursorX, posY);
      if (isActive || tok.sung) {
        ctx.fillStyle = isActive ? '#ffffff' : `${palette.primary}cc`;
        ctx.fillText(text, cursorX, posY);
      }
    } else {
      // karaoke_glow & cinema_pill
      if (isActive) {
        ctx.fillStyle = palette.primary;
        ctx.shadowBlur = 26 * bloom;
        ctx.shadowColor = palette.glow;
        ctx.fillText(text, cursorX, posY);
        ctx.shadowBlur = 8;
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = 0.45;
        ctx.fillText(text, cursorX, posY);
      } else if (tok.sung) {
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.shadowBlur = 10;
        ctx.shadowColor = 'rgba(0,0,0,0.75)';
        ctx.fillText(text, cursorX, posY);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.36)';
        ctx.shadowBlur = 6;
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.fillText(text, cursorX, posY);
      }
    }
    ctx.restore();
    cursorX += wordW + adjSpaceW;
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
  const fontFamily = LYRIC_FONT_STACK[lyricStyle.font] || LYRIC_FONT_STACK.sans;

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
  ctx.font = `900 ${heroSize}px ${fontFamily}`;
  ctx.shadowBlur = 38 * bloom;
  ctx.shadowColor = palette.glow;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(heroText.toUpperCase().slice(0, 24), 0, -heroSize * 0.1);

  ctx.shadowBlur = 12;
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.font = `600 ${subSize}px ${fontFamily}`;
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
