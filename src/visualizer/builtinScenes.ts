import type { VisualizerFrame } from './visualizerTypes';

const VIRGO_STARS = [
  { x: 0.16, y: 0.48, r: 2.6, name: 'Zavijava' },
  { x: 0.28, y: 0.40, r: 3.0, name: 'Porrima' },
  { x: 0.40, y: 0.46, r: 2.8, name: 'Auva' },
  { x: 0.36, y: 0.24, r: 2.8, name: 'Vindemiatrix' },
  { x: 0.54, y: 0.38, r: 3.1, name: 'Heze' },
  { x: 0.66, y: 0.56, r: 4.4, name: 'Spica' },
  { x: 0.72, y: 0.34, r: 2.7, name: 'Syrma' },
  { x: 0.84, y: 0.42, r: 2.5, name: 'Khambalia' },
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

function drawBackdrop(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, palette, bass } = frame;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, palette.bgTop);
  grad.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Ambient center glow reactive to bass
  const rad = ctx.createRadialGradient(
    w * 0.5,
    h * 0.46,
    10,
    w * 0.5,
    h * 0.46,
    Math.max(w, h) * (0.45 + bass * 0.18),
  );
  rad.addColorStop(0, `${palette.glow}2e`);
  rad.addColorStop(0.55, `${palette.secondary}12`);
  rad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, w, h);
}

/** Scene 1: Neon Rain × Virgo Constellation */
function renderNeonRain(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, time, energy, bass, kickPulse, activeNotes, palette, bloom } = frame;
  drawBackdrop(ctx, frame);

  // Horizon water reflection strip
  const waterY = h * 0.78;
  const waterGrad = ctx.createLinearGradient(0, waterY, 0, h);
  waterGrad.addColorStop(0, `${palette.primary}26`);
  waterGrad.addColorStop(1, `${palette.bgTop}ee`);
  ctx.fillStyle = waterGrad;
  ctx.fillRect(0, waterY, w, h - waterY);

  // Deterministic slanted neon rain (works identically in live & offline export!)
  const dropCount = 78;
  ctx.save();
  ctx.strokeStyle = `${palette.primary}44`;
  ctx.lineWidth = Math.max(1, w * 0.0014);
  ctx.beginPath();
  for (let i = 0; i < dropCount; i++) {
    const seedX = ((i * 197.31) % 1000) / 1000;
    const speed = 0.28 + ((i * 73.17) % 100) / 220;
    const yNorm = (seedX * 1.7 + time * speed * (1 + energy * 0.4)) % 1.15;
    const x = ((seedX * w - time * 38 * speed) % (w + 80) + w + 80) % (w + 80) - 40;
    const y = yNorm * h;
    const len = (14 + (i % 5) * 6) * (0.85 + bass * 0.5);
    ctx.moveTo(x, y);
    ctx.lineTo(x - len * 0.16, y + len);
  }
  ctx.stroke();
  ctx.restore();

  // Virgo constellation edges
  ctx.save();
  ctx.strokeStyle = `${palette.primary}40`;
  ctx.lineWidth = Math.max(1.2, w * 0.0016);
  ctx.beginPath();
  for (const [a, b] of VIRGO_EDGES) {
    ctx.moveTo(VIRGO_STARS[a].x * w, VIRGO_STARS[a].y * h);
    ctx.lineTo(VIRGO_STARS[b].x * w, VIRGO_STARS[b].y * h);
  }
  ctx.stroke();
  ctx.restore();

  // Compute star brightness from active MIDI notes
  const starBoost = VIRGO_STARS.map(() => kickPulse * 0.35);
  for (const note of activeNotes) {
    const idx = Math.abs(note.pitch) % VIRGO_STARS.length;
    starBoost[idx] = Math.min(1.4, starBoost[idx] + note.velocity * (1 - note.age * 0.5));
  }

  for (let i = 0; i < VIRGO_STARS.length; i++) {
    const s = VIRGO_STARS[i];
    const sx = s.x * w;
    const sy = s.y * h;
    const boost = starBoost[i];
    ctx.save();
    ctx.shadowBlur = (10 + boost * 28) * bloom;
    ctx.shadowColor = i === 5 ? palette.accent : palette.primary;
    ctx.fillStyle = palette.text;
    ctx.beginPath();
    ctx.arc(sx, sy, (s.r + boost * 3.8) * Math.max(0.8, w / 960), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Note ripples on the horizon + sky
  for (const note of activeNotes) {
    const nx = w * (0.1 + note.normPitch * 0.8);
    const ny = waterY + (note.pitch % 5) * (h * 0.035);
    const r = (12 + note.age * 68) * (w / 960);
    ctx.save();
    ctx.strokeStyle = note.trackColor || palette.accent;
    ctx.lineWidth = Math.max(1.5, 3 * (1 - note.age));
    ctx.globalAlpha = Math.max(0.05, (1 - note.age) * 0.85);
    ctx.shadowBlur = 16 * bloom;
    ctx.shadowColor = note.trackColor || palette.accent;
    ctx.beginPath();
    ctx.ellipse(nx, ny, r, r * 0.28, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Per-track subtle reflection bars at bottom
  const count = Math.max(1, frame.tracks.length);
  const barAreaW = w * 0.64;
  const startX = (w - barAreaW) * 0.5;
  const barW = Math.max(6, Math.min(28, barAreaW / count - 8));
  frame.tracks.forEach((tr, idx) => {
    const x = startX + (idx / Math.max(1, count - 1 || 1)) * (barAreaW - barW);
    const bh = Math.max(4, tr.level * h * 0.15 * (0.7 + energy * 0.6));
    ctx.save();
    ctx.fillStyle = tr.color || palette.primary;
    ctx.globalAlpha = 0.72;
    ctx.shadowBlur = 14 * bloom;
    ctx.shadowColor = tr.color || palette.primary;
    ctx.fillRect(x, waterY - bh, barW, bh);
    ctx.globalAlpha = 0.24;
    ctx.fillRect(x, waterY + 2, barW, bh * 0.55);
    ctx.restore();
  });
}

/** Scene 2: Cover Art Vinyl Stage */
function renderVinylStage(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
) {
  const { width: w, height: h, time, energy, bass, kickPulse, activeNotes, palette, bloom } = frame;
  drawBackdrop(ctx, frame);

  const cx = w * 0.5;
  const cy = h * 0.47;
  const minDim = Math.min(w, h);
  const discR = minDim * (0.21 + kickPulse * 0.018);

  // Outer radial harmonic spectrum halo
  const bars = 64;
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < bars; i++) {
    const a = (i / bars) * Math.PI * 2 - Math.PI / 2;
    const harmonic =
      0.35 +
      0.65 * Math.abs(Math.sin(i * 0.42 + time * 4.2) * Math.cos(i * 0.17 - time * 2.1));
    const noteBoost = activeNotes.reduce((acc, n) => {
      const dist = Math.abs((i / bars) - n.normPitch);
      return dist < 0.08 ? Math.max(acc, (1 - dist / 0.08) * n.velocity) : acc;
    }, 0);
    const len = minDim * (0.03 + (energy * harmonic * 0.11 + noteBoost * 0.12 + bass * 0.04));
    const r0 = discR + minDim * 0.025;
    const r1 = r0 + len;
    ctx.strokeStyle = i % 2 === 0 ? palette.primary : palette.secondary;
    ctx.lineWidth = Math.max(2, minDim * 0.006);
    ctx.lineCap = 'round';
    ctx.shadowBlur = 14 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }

  // Spinning vinyl disc + cover art center
  ctx.rotate(time * 0.65);
  ctx.shadowBlur = 28 * bloom;
  ctx.shadowColor = palette.glow;
  ctx.fillStyle = '#090b12';
  ctx.beginPath();
  ctx.arc(0, 0, discR, 0, Math.PI * 2);
  ctx.fill();

  // Subtle vinyl grooves
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (let g = 0.48; g <= 0.94; g += 0.08) {
    ctx.beginPath();
    ctx.arc(0, 0, discR * g, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Center label (Cover Art if present, else holographic gradient)
  const artR = discR * 0.62;
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, artR, 0, Math.PI * 2);
  ctx.clip();
  if (coverImg && coverImg.complete && coverImg.naturalWidth > 0) {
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

  // Spindle hole
  ctx.fillStyle = palette.bgTop;
  ctx.beginPath();
  ctx.arc(0, 0, discR * 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Scene 3: Synthwave 3D Horizon Grid */
function renderHorizonGrid(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, time, beat, bass, energy, activeNotes, palette, bloom } = frame;
  drawBackdrop(ctx, frame);

  const horizonY = h * 0.56;
  const cx = w * 0.5;
  const sunR = Math.min(w, h) * (0.19 + bass * 0.03);

  // Retro sliced glowing sun
  ctx.save();
  const sunGrad = ctx.createLinearGradient(cx, horizonY - sunR * 1.4, cx, horizonY);
  sunGrad.addColorStop(0, palette.accent);
  sunGrad.addColorStop(0.55, palette.secondary);
  sunGrad.addColorStop(1, palette.primary);
  ctx.fillStyle = sunGrad;
  ctx.shadowBlur = 32 * bloom;
  ctx.shadowColor = palette.accent;
  ctx.beginPath();
  ctx.arc(cx, horizonY - sunR * 0.15, sunR, Math.PI, 0);
  ctx.fill();

  // Horizontal sun cutout stripes
  ctx.fillStyle = palette.bgBottom;
  ctx.shadowBlur = 0;
  for (let i = 0; i < 6; i++) {
    const sy = horizonY - sunR * (0.12 + i * 0.12);
    const sh = Math.max(2, sunR * 0.038 * (1 - i * 0.11));
    ctx.fillRect(cx - sunR, sy, sunR * 2, sh);
  }
  ctx.restore();

  // 3D perspective floor grid scrolling on beat
  ctx.save();
  ctx.strokeStyle = `${palette.primary}99`;
  ctx.lineWidth = Math.max(1.2, w * 0.0016);
  ctx.shadowBlur = 12 * bloom;
  ctx.shadowColor = palette.primary;

  // Vertical converging lines
  const vLines = 18;
  for (let i = -vLines; i <= vLines; i++) {
    const topX = cx + i * (w * 0.045);
    const botX = cx + i * (w * 0.22);
    ctx.beginPath();
    ctx.moveTo(topX, horizonY);
    ctx.lineTo(botX, h);
    ctx.stroke();
  }

  // Horizontal perspective lines moving toward camera
  const scroll = (beat * 0.5) % 1;
  const hLines = 12;
  for (let i = 0; i < hLines; i++) {
    const depth = (i + scroll) / hLines;
    const y = horizonY + Math.pow(depth, 2.2) * (h - horizonY);
    ctx.globalAlpha = 0.2 + depth * 0.8;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.restore();

  // Floating MIDI pitch beacons above horizon
  for (const note of activeNotes) {
    const nx = w * (0.08 + note.normPitch * 0.84);
    const ny = horizonY - (0.06 + note.velocity * 0.34) * h;
    ctx.save();
    ctx.strokeStyle = note.trackColor || palette.accent;
    ctx.lineWidth = 3;
    ctx.shadowBlur = 18 * bloom;
    ctx.shadowColor = note.trackColor || palette.accent;
    ctx.globalAlpha = Math.max(0.15, 1 - note.age * 0.8);
    ctx.beginPath();
    ctx.moveTo(nx, horizonY);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    ctx.fillStyle = palette.text;
    ctx.beginPath();
    ctx.arc(nx, ny, 4 + energy * 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Subtle horizon flash line
  ctx.save();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2 + bass * 4;
  ctx.shadowBlur = 20 * bloom;
  ctx.shadowColor = palette.accent;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.lineTo(w, horizonY);
  ctx.stroke();
  ctx.restore();
}

/** Scene 4: Harmonic Prism Ribbons */
function renderPrismRibbons(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, time, energy, bass, activeNotes, tracks, palette, bloom } = frame;
  drawBackdrop(ctx, frame);

  const ribbonCount = Math.max(4, Math.min(8, tracks.length || 5));
  for (let r = 0; r < ribbonCount; r++) {
    const tr = tracks[r];
    const level = tr ? Math.max(0.15, tr.level) : 0.25 + energy * 0.65;
    const color = tr?.color || [palette.primary, palette.secondary, palette.accent, palette.glow][r % 4];
    const baseY = h * (0.28 + (r / Math.max(1, ribbonCount - 1)) * 0.44);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, (2.2 + level * 4.5) * (w / 1000));
    ctx.shadowBlur = 22 * bloom;
    ctx.shadowColor = color;
    ctx.globalAlpha = 0.55 + level * 0.4;
    ctx.beginPath();
    const pts = 64;
    for (let i = 0; i <= pts; i++) {
      const nx = i / pts;
      const x = nx * w;
      const env = Math.sin(nx * Math.PI);
      const y =
        baseY +
        Math.sin(nx * (5 + r) + time * (1.8 + r * 0.35)) * h * 0.08 * level * env +
        Math.cos(nx * 11 - time * 2.4 + r) * h * 0.03 * (0.4 + bass) * env;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Note prism diamonds
  for (const note of activeNotes) {
    const nx = w * (0.1 + note.normPitch * 0.8);
    const ny = h * (0.25 + ((note.pitch * 37) % 50) / 100);
    const sz = (10 + note.velocity * 26) * (1 - note.age * 0.45);
    ctx.save();
    ctx.translate(nx, ny);
    ctx.rotate(Math.PI / 4 + note.age * 0.6);
    ctx.strokeStyle = note.trackColor || palette.accent;
    ctx.lineWidth = 2;
    ctx.shadowBlur = 18 * bloom;
    ctx.shadowColor = note.trackColor || palette.accent;
    ctx.globalAlpha = Math.max(0.1, 1 - note.age);
    ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
    ctx.restore();
  }
}

/** Scene 5: Kinetic Lyric Stage */
function renderKineticLyrics(ctx: CanvasRenderingContext2D, frame: VisualizerFrame) {
  const { width: w, height: h, time, beat, kickPulse, energy, activeSection, activeLyric, palette, bloom } = frame;
  drawBackdrop(ctx, frame);

  // Subtle geometric beat rings behind typography
  const cx = w * 0.5;
  const cy = h * 0.5;
  const maxR = Math.min(w, h) * 0.44;
  ctx.save();
  for (let i = 0; i < 3; i++) {
    const phase = (beat * 0.25 + i / 3) % 1;
    const r = maxR * (0.25 + phase * 0.75);
    ctx.strokeStyle = i % 2 === 0 ? palette.primary : palette.secondary;
    ctx.lineWidth = 2;
    ctx.globalAlpha = (1 - phase) * (0.2 + energy * 0.35);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Giant editorial hero text (active lyric or section or title)
  const heroText = activeLyric?.word || activeSection?.name || frame.project.title;
  const subText = activeLyric?.line || frame.project.subtitle;
  const scale = 1 + kickPulse * 0.08;
  const fontSize = Math.round(Math.min(w, h) * 0.11);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `800 ${fontSize}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = palette.text;
  ctx.shadowBlur = 28 * bloom;
  ctx.shadowColor = palette.glow;
  ctx.fillText(heroText.toUpperCase().slice(0, 26), 0, -fontSize * 0.14);

  ctx.shadowBlur = 0;
  ctx.font = `500 ${Math.max(14, Math.round(fontSize * 0.26))}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = palette.primary;
  ctx.fillText(subText.slice(0, 56), 0, fontSize * 0.58);
  ctx.restore();

  // Floating subtle beat particles
  for (let i = 0; i < 18; i++) {
    const px = ((i * 131.7 + time * (22 + (i % 4) * 9)) % w + w) % w;
    const py = h * (0.15 + ((i * 59.3) % 70) / 100);
    ctx.fillStyle = i % 2 === 0 ? palette.accent : palette.primary;
    ctx.globalAlpha = 0.25 + energy * 0.35;
    ctx.beginPath();
    ctx.arc(px, py, 2 + (i % 3), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Shared Overlays: Cover Art corner badge, Synced Vocal Studio Lyrics, and Song HUD */
export function renderSharedOverlays(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
  effectiveSceneId: string,
) {
  const { width: w, height: h, palette, bloom } = frame;
  const pad = Math.round(Math.min(w, h) * 0.045);

  // 1. Track / Song HUD + optional Cover Art badge (top-left)
  if (frame.showTrackHud || (frame.showCoverArt && effectiveSceneId !== 'vinyl_stage')) {
    let textX = pad;
    const topY = pad;
    const artSize = Math.round(Math.min(w, h) * 0.095);

    if (frame.showCoverArt && coverImg && coverImg.complete && coverImg.naturalWidth > 0 && effectiveSceneId !== 'vinyl_stage') {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(pad, topY, artSize, artSize, 10);
      ctx.clip();
      ctx.drawImage(coverImg, pad, topY, artSize, artSize);
      ctx.restore();
      ctx.strokeStyle = `${palette.primary}88`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(pad, topY, artSize, artSize, 10);
      ctx.stroke();
      textX = pad + artSize + 14;
    }

    if (frame.showTrackHud) {
      const titleSize = Math.max(15, Math.round(Math.min(w, h) * 0.032));
      const subSize = Math.max(11, Math.round(titleSize * 0.56));
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = `700 ${titleSize}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = palette.text;
      ctx.shadowBlur = 10 * bloom;
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.fillText(frame.project.title, textX, topY + 2);

      ctx.shadowBlur = 0;
      ctx.font = `500 ${subSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = `${palette.text}b0`;
      ctx.fillText(frame.project.subtitle, textX, topY + titleSize + 6);

      // Active section pill (top-right)
      if (frame.activeSection) {
        ctx.textAlign = 'right';
        ctx.font = `700 ${subSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillStyle = frame.activeSection.color || palette.primary;
        ctx.fillText(frame.activeSection.name.toUpperCase(), w - pad, topY + 6);
      }
      ctx.restore();
    }
  }

  // 2. Synced Vocal Studio Lyric Captions (bottom center — skipped on kinetic_lyrics which renders hero lyrics)
  if (frame.showLyrics && frame.activeLyric && effectiveSceneId !== 'kinetic_lyrics') {
    const capSize = Math.max(18, Math.round(Math.min(w, h) * 0.044));
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.font = `700 ${capSize}px Inter, system-ui, sans-serif`;
    ctx.shadowBlur = 18 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.fillStyle = palette.text;
    ctx.fillText(frame.activeLyric.line, w * 0.5, h - pad - 14);
    ctx.restore();
  }

  // 3. Minimal progress hairline at bottom
  if (frame.showTrackHud) {
    const barH = Math.max(2, Math.round(h * 0.004));
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(0, h - barH, w, barH);
    ctx.fillStyle = palette.primary;
    ctx.fillRect(0, h - barH, w * frame.progress, barH);
  }
}

export function renderBuiltinScene(
  ctx: CanvasRenderingContext2D,
  sceneId: string,
  frame: VisualizerFrame,
  coverImg: HTMLImageElement | null,
) {
  switch (sceneId) {
    case 'vinyl_stage':
      renderVinylStage(ctx, frame, coverImg);
      break;
    case 'horizon_grid':
      renderHorizonGrid(ctx, frame);
      break;
    case 'prism_ribbons':
      renderPrismRibbons(ctx, frame);
      break;
    case 'kinetic_lyrics':
      renderKineticLyrics(ctx, frame);
      break;
    case 'neon_rain':
    default:
      renderNeonRain(ctx, frame);
      break;
  }
  renderSharedOverlays(ctx, frame, coverImg, sceneId);
}
