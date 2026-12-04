import type { LyricFontId, VisualizerFrame } from './visualizerTypes';
import type { VirgoWebGLRenderer } from './webglRenderer';

const VIRGO_STARS = [
  { x: 0.17, y: 0.44, r: 2.8, name: 'Zavijava' },
  { x: 0.29, y: 0.36, r: 3.2, name: 'Porrima' },
  { x: 0.41, y: 0.42, r: 2.9, name: 'Auva' },
  { x: 0.37, y: 0.21, r: 3.0, name: 'Vindemiatrix' },
  { x: 0.54, y: 0.34, r: 3.2, name: 'Heze' },
  { x: 0.65, y: 0.50, r: 4.8, name: 'Spica' },
  { x: 0.72, y: 0.30, r: 2.9, name: 'Syrma' },
  { x: 0.83, y: 0.38, r: 2.7, name: 'Khambalia' },
];
const VIRGO_EDGES: Array<[number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [2, 4],
  [4, 5],
  [4, 6],
  [6, 7],
  [5, 6],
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

/** HiDPI Foreground Layer 1: Cyber Rain & Virgo Star Constellation (persistent smooth meteors!) */
function renderNeonRainForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, kickPulse, particles, palette, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = `${palette.primary}4d`;
  ctx.lineWidth = 1.4 * scale;
  ctx.shadowBlur = 12 * bloom * scale;
  ctx.shadowColor = palette.primary;
  ctx.beginPath();
  for (const [a, b] of VIRGO_EDGES) {
    ctx.moveTo(VIRGO_STARS[a].x * w, VIRGO_STARS[a].y * h);
    ctx.lineTo(VIRGO_STARS[b].x * w, VIRGO_STARS[b].y * h);
  }
  ctx.stroke();
  ctx.restore();

  // Persistent decaying starlight boosts (smooth release, never pops!)
  const starBoost = VIRGO_STARS.map(() => kickPulse * 0.38);
  for (const p of particles) {
    const idx = Math.abs(p.pitch) % VIRGO_STARS.length;
    const decay = Math.pow(1 - p.age, 1.8);
    starBoost[idx] = Math.min(1.5, starBoost[idx] + p.velocity * decay);
  }
  for (let i = 0; i < VIRGO_STARS.length; i++) {
    const s = VIRGO_STARS[i];
    drawStarFlare(
      ctx,
      s.x * w,
      s.y * h,
      s.r * scale * (1 + starBoost[i] * 0.35),
      i === 5 ? palette.accent : palette.primary,
      starBoost[i],
    );
  }

  // Persistent ease-out shooting meteors (always finish their full graceful arc!)
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const p of particles) {
    const t = easeOutCubic(p.age);
    const alpha = Math.sin(p.age * Math.PI) * 0.9; // smooth fade-in AND fade-out
    if (alpha <= 0.02) continue;

    const startX = w * (0.08 + p.normPitch * 0.72);
    const startY = h * (0.06 + p.seed * 0.28);
    const headX = startX + w * 0.18 * t;
    const headY = startY + h * 0.11 * t;
    const tailLen = 0.075 * (1 - p.age * 0.55);
    const tailX = headX - w * tailLen;
    const tailY = headY - h * tailLen * 0.62;

    const g = ctx.createLinearGradient(headX, headY, tailX, tailY);
    g.addColorStop(0, `rgba(255,255,255,${alpha})`);
    g.addColorStop(0.35, `${p.color || palette.accent}bb`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = (1.8 + p.velocity * 2.2) * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(headX, headY);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();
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

/** HiDPI Foreground Layer 3: Solar Eclipse Persistent Laser Beams */
function renderHorizonForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, particles, palette, bloom } = frame;
  const horizonY = h * 0.46;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const p of particles) {
    const fade = Math.pow(1 - p.age, 1.5);
    if (fade <= 0.03) continue;
    const nx = w * (0.08 + p.normPitch * 0.84);
    const beamH = h * (0.12 + p.velocity * 0.30) * easeOutCubic(Math.min(1, p.age * 4)) * fade;
    const g = ctx.createLinearGradient(nx, horizonY, nx, horizonY - beamH);
    g.addColorStop(0, `${p.color || palette.accent}cc`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = fade;
    ctx.strokeStyle = g;
    ctx.lineWidth = (2.2 + p.velocity * 3.2) * scale;
    ctx.shadowBlur = 16 * bloom * scale;
    ctx.shadowColor = p.color || palette.accent;
    ctx.beginPath();
    ctx.moveTo(nx, horizonY);
    ctx.lineTo(nx, horizonY - beamH);
    ctx.stroke();
  }
  ctx.restore();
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
    case 'horizon_grid':
      renderHorizonForeground(ctx, frame);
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
    case 'horizon_grid':
      renderHorizonForeground(ctx, frame);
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
