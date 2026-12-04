import type { VisualizerFrame } from './visualizerTypes';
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
  const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 5.5);
  glow.addColorStop(0, `rgba(255,255,255,${Math.min(1, 0.75 + intensity * 0.25)})`);
  glow.addColorStop(0.25, `${color}aa`);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(x, y, radius * 5.5, 0, Math.PI * 2);
  ctx.fill();

  // Crisp 4-point optical diffraction spikes
  const spikeLen = radius * (3.5 + intensity * 5.5);
  ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.95, 0.45 + intensity * 0.5)})`;
  ctx.lineWidth = Math.max(1, radius * 0.35);
  ctx.beginPath();
  ctx.moveTo(x - spikeLen, y);
  ctx.lineTo(x + spikeLen, y);
  ctx.moveTo(x, y - spikeLen * 0.85);
  ctx.lineTo(x, y + spikeLen * 0.85);
  ctx.stroke();
  ctx.restore();
}

/** HiDPI Foreground Layer 1: Cyber Rain & Virgo Star Constellation */
function renderNeonRainForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, kickPulse, activeNotes, palette, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  // Delicate luminous constellation threads
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = `${palette.primary}4a`;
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

  // Star optical flares reactive to active MIDI notes + kick
  const starBoost = VIRGO_STARS.map(() => kickPulse * 0.35);
  for (const note of activeNotes) {
    const idx = Math.abs(note.pitch) % VIRGO_STARS.length;
    starBoost[idx] = Math.min(1.5, starBoost[idx] + note.velocity * (1 - note.age * 0.5));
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

  // Shooting starlight meteors triggered by fresh MIDI notes
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const note of activeNotes) {
    if (note.age > 0.65) continue;
    const t = note.age / 0.65;
    const startX = w * (0.12 + note.normPitch * 0.72);
    const startY = h * (0.08 + ((note.pitch * 23) % 28) / 100);
    const dx = w * 0.14 * t;
    const dy = h * 0.09 * t;
    const headX = startX + dx;
    const headY = startY + dy;
    const tailX = headX - w * 0.075 * (1 - t * 0.4);
    const tailY = headY - h * 0.048 * (1 - t * 0.4);

    const g = ctx.createLinearGradient(headX, headY, tailX, tailY);
    g.addColorStop(0, `rgba(255,255,255,${(1 - t) * 0.95})`);
    g.addColorStop(0.35, `${note.trackColor || palette.accent}cc`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = (2.2 + note.velocity * 2.2) * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(headX, headY);
    ctx.lineTo(tailX, tailY);
    ctx.stroke();
  }
  ctx.restore();
}

/** HiDPI Foreground Layer 2: Physically-Lit Holographic Vinyl Sanctuary */
function renderVinylForeground(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
) {
  const { width: w, height: h, time, bass, kickPulse, spectrum, palette, bloom } = frame;
  const cx = w * 0.5;
  const cy = h * 0.47;
  const minDim = Math.min(w, h);
  const discR = minDim * (0.22 + kickPulse * 0.015);

  // 96-bar mirrored silky optical spectrum ring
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

  // Deep ambient shadow under vinyl disc
  ctx.save();
  ctx.translate(cx, cy);
  const dropShadow = ctx.createRadialGradient(0, 0, discR * 0.85, 0, 0, discR * 1.28);
  dropShadow.addColorStop(0, 'rgba(0,0,0,0.75)');
  dropShadow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = dropShadow;
  ctx.beginPath();
  ctx.arc(0, 0, discR * 1.28, 0, Math.PI * 2);
  ctx.fill();

  // Spinning glossy vinyl body
  ctx.save();
  ctx.rotate(time * 0.58);

  const vinylGrad = ctx.createRadialGradient(0, 0, discR * 0.1, 0, 0, discR);
  vinylGrad.addColorStop(0, '#12151f');
  vinylGrad.addColorStop(0.7, '#090b12');
  vinylGrad.addColorStop(1, '#181c2a');
  ctx.fillStyle = vinylGrad;
  ctx.beginPath();
  ctx.arc(0, 0, discR, 0, Math.PI * 2);
  ctx.fill();

  // Micro-grooves
  ctx.strokeStyle = 'rgba(255,255,255,0.065)';
  ctx.lineWidth = Math.max(0.8, minDim * 0.0012);
  for (let g = 0.56; g <= 0.96; g += 0.045) {
    ctx.beginPath();
    ctx.arc(0, 0, discR * g, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Center Album Cover Art / Holographic Disc Label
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

  // Non-rotating anisotropic specular sheen across the vinyl glass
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

  // Outer luminous rim + center spindle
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

/** HiDPI Foreground Layer 3: Solar Eclipse MIDI Laser Beams */
function renderHorizonForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, activeNotes, palette, bloom } = frame;
  const horizonY = h * 0.46;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const note of activeNotes) {
    const nx = w * (0.08 + note.normPitch * 0.84);
    const beamH = h * (0.12 + note.velocity * 0.32) * (1 - note.age * 0.55);
    const g = ctx.createLinearGradient(nx, horizonY, nx, horizonY - beamH);
    g.addColorStop(0, `${note.trackColor || palette.accent}cc`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = (2.5 + note.velocity * 3.5) * scale;
    ctx.shadowBlur = 16 * bloom * scale;
    ctx.shadowColor = note.trackColor || palette.accent;
    ctx.beginPath();
    ctx.moveTo(nx, horizonY);
    ctx.lineTo(nx, horizonY - beamH);
    ctx.stroke();
  }
  ctx.restore();
}

/** HiDPI Foreground Layer 4: Liquid Aurora Prismatic Note Shockwaves */
function renderPrismForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, activeNotes, palette, bloom } = frame;
  const scale = Math.max(0.75, Math.min(w, h) / 720);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const note of activeNotes) {
    const nx = w * (0.12 + note.normPitch * 0.76);
    const ny = h * (0.28 + ((note.pitch * 37) % 44) / 100);
    const r = (18 + note.age * 115) * scale;
    ctx.strokeStyle = note.trackColor || palette.accent;
    ctx.lineWidth = Math.max(1.2, (3.2 * (1 - note.age)) * scale);
    ctx.globalAlpha = Math.max(0.02, (1 - note.age) * 0.75);
    ctx.shadowBlur = 22 * bloom * scale;
    ctx.shadowColor = note.trackColor || palette.glow;
    ctx.beginPath();
    ctx.arc(nx, ny, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** HiDPI Foreground Layer 5: Concert Stage Kinetic Typography */
function renderKineticForeground(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, kickPulse, activeSection, activeLyric, palette, bloom } = frame;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);

  const heroText = activeLyric?.word || activeSection?.name || frame.project.title;
  const subText = activeLyric?.line || frame.project.subtitle;
  const scale = 1 + kickPulse * 0.055;
  const heroSize = Math.round(minDim * 0.125);
  const subSize = Math.max(16, Math.round(minDim * 0.032));

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Soft volumetric glow pass
  ctx.font = `900 ${heroSize}px Inter, system-ui, -apple-system, sans-serif`;
  ctx.shadowBlur = 42 * bloom;
  ctx.shadowColor = palette.glow;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(heroText.toUpperCase().slice(0, 24), 0, -heroSize * 0.1);

  // Subtle metallic gradient subtitle
  ctx.shadowBlur = 14 * bloom;
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.font = `600 ${subSize}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = palette.primary;
  ctx.fillText(subText.slice(0, 62), 0, heroSize * 0.62);
  ctx.restore();
}

/** Shared Cinema Overlays: Glassmorphic Cover Art, Crisp HUD, Synced Vocal Captions */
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

  // Synced Vocal Studio Lyric Captions (bottom center)
  if (frame.showLyrics && frame.activeLyric && effectiveSceneId !== 'kinetic_lyrics') {
    const capSize = Math.max(22, Math.round(minDim * 0.048));
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.font = `800 ${capSize}px Inter, system-ui, sans-serif`;
    ctx.shadowBlur = 24 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(frame.activeLyric.line, w * 0.5, h - pad - Math.round(minDim * 0.02));
    ctx.restore();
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
 * Full-GPU + HiDPI 2D Cinema Compositor.
 * Renders the GLSL WebGL shader backdrop first, then composites crisp foreground layers & HUD.
 */
export function renderBuiltinScene(
  ctx: CanvasRenderingContext2D,
  sceneId: string,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
  webgl?: VirgoWebGLRenderer | null,
) {
  const { width: w, height: h, palette } = frame;

  // 1. GPU GLSL Shader Pass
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

  // 2. Scene-specific HiDPI Foreground Art Pass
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

  // 3. Cinema Overlays (Cover Art, Synced Vocal Lyrics, Track HUD)
  renderSharedOverlays(ctx, frame, coverImg, sceneId);
}
