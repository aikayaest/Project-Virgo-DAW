import type { VisualizerFrame } from './visualizerTypes';
import { resolveFontDef } from './lyricCatalog';

function easeOutQuint(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 5);
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/** Measure & draw centered text with exact letter-spacing in pixels (works in all Chromium/WebView2 builds). */
function measureTracked(ctx: CanvasRenderingContext2D, text: string, trackingPx: number): number {
  if (Math.abs(trackingPx) < 0.1 || text.length <= 1) {
    return ctx.measureText(text).width;
  }
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    total += ctx.measureText(text[i]).width;
    if (i < text.length - 1) total += trackingPx;
  }
  return total;
}

function fillTrackedCentered(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  y: number,
  trackingPx: number,
) {
  if (Math.abs(trackingPx) < 0.1 || text.length <= 1) {
    ctx.textAlign = 'center';
    ctx.fillText(text, cx, y);
    return;
  }
  const total = measureTracked(ctx, text, trackingPx);
  let x = cx - total * 0.5;
  ctx.textAlign = 'left';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    ctx.fillText(ch, x, y);
    x += ctx.measureText(ch).width + trackingPx;
  }
}

/**
 * Refined 12-Engine Production Lyric Renderer supporting BOTH:
 * - Word-Synced Mode (`syncMode === 'word'`)
 * - Whole-Line Non-Synced Mode (`syncMode === 'line'`) — stays smoothly on screen for the entire line!
 */
export function renderRefinedLyrics(
  ctx: CanvasRenderingContext2D,
  frame: VisualizerFrame,
  forceCenter = false,
) {
  const { width: w, height: h, time, beat, syncedPhrase, lyricStyle, kickPulse, palette, bloom, state } = frame;
  if (!syncedPhrase || syncedPhrase.words.length === 0) return;

  const minDim = Math.min(w, h);
  const pad = Math.round(minDim * 0.068);
  const fontDef = resolveFontDef(lyricStyle.font);
  const fontPrefix = `${fontDef.italic ? 'italic ' : ''}${fontDef.weight}`;
  const baseFontSize = Math.round(minDim * 0.052 * lyricStyle.size);

  const posY =
    forceCenter || lyricStyle.position === 'center'
      ? h * 0.5
      : lyricStyle.position === 'top'
      ? pad + baseFontSize * 1.65
      : h - pad - baseFontSize * 0.85;

  const phraseStart = syncedPhrase.startBeat - 0.38;
  const phraseEnd = syncedPhrase.endBeat + 0.62;
  const phraseDur = Math.max(0.5, phraseEnd - phraseStart);
  const lineProgress = Math.max(0, Math.min(1, (beat - phraseStart) / phraseDur));

  const enterT = easeOutQuint((beat - phraseStart) / 0.55);
  const exitT = easeOutQuint((phraseEnd - beat) / 0.45);
  const phraseAlpha = Math.min(enterT, exitT);
  if (phraseAlpha <= 0.01) return;

  const formatTxt = (txt: string) => (lyricStyle.uppercase ? txt.toUpperCase() : txt);
  const fullLine = formatTxt(syncedPhrase.line);

  // Determine whether to render as Whole-Line (non-synced) or Word-Synced
  const isWholeLineStyle =
    lyricStyle.syncMode === 'line' ||
    lyricStyle.style === 'cinema_letterbox' ||
    lyricStyle.style === 'editorial_mask' ||
    lyricStyle.style === 'whisper_blur' ||
    lyricStyle.style === 'tracking_expand' ||
    lyricStyle.style === 'split_bar_card';

  // Fit helper for single whole-line rendering
  const fitWholeLine = (extraTrackingPx = 0) => {
    ctx.font = `${fontPrefix} ${baseFontSize}px ${fontDef.family}`;
    const baseTrack = (fontDef.letterSpaceEm || 0) * baseFontSize + extraTrackingPx;
    const rawW = measureTracked(ctx, fullLine, baseTrack);
    const maxW = w * 0.86;
    const sc = rawW > maxW ? maxW / rawW : 1;
    const size = Math.max(16, Math.round(baseFontSize * sc));
    const tracking = baseTrack * sc;
    ctx.font = `${fontPrefix} ${size}px ${fontDef.family}`;
    const finalW = measureTracked(ctx, fullLine, tracking);
    return { size, tracking, finalW };
  };

  // =========================================================================
  // WHOLE-LINE / NON-SYNCED CINEMA ENGINES (stays steady for entire line!)
  // =========================================================================
  if (isWholeLineStyle) {
    ctx.save();
    ctx.textBaseline = 'middle';

    // 1. Gaussian Blur Dissolve (emerges from soft blur into razor focus, dissolves back out)
    if (lyricStyle.style === 'whisper_blur') {
      const { size, tracking } = fitWholeLine();
      const blurAmt = (1 - phraseAlpha) * 10;
      const driftY = (1 - enterT) * size * 0.18;
      ctx.globalAlpha = phraseAlpha;
      if (blurAmt > 0.15) ctx.filter = `blur(${blurAmt.toFixed(1)}px)`;
      ctx.shadowBlur = 22 * bloom;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.fillStyle = '#ffffff';
      fillTrackedCentered(ctx, fullLine, w * 0.5, posY + driftY, tracking);
      ctx.restore();
      return;
    }

    // 2. Editorial Mask Reveal (clean vertical horizon clip reveal upward, dissolves downward)
    if (lyricStyle.style === 'editorial_mask') {
      const { size, tracking } = fitWholeLine();
      const slideIn = (1 - enterT) * size * 1.15;
      const slideOut = (1 - exitT) * size * 0.65;
      ctx.globalAlpha = phraseAlpha;
      ctx.beginPath();
      ctx.rect(0, posY - size * 0.82, w, size * 1.64);
      ctx.clip();
      ctx.shadowBlur = 16 * bloom;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.fillStyle = '#ffffff';
      fillTrackedCentered(ctx, fullLine, w * 0.5, posY + slideIn - slideOut, tracking);
      ctx.restore();
      return;
    }

    // 3. Cinematic Tracking Drift (letter-spacing gently expands across the entire line duration)
    if (lyricStyle.style === 'tracking_expand') {
      const extraTrack = (0.04 + easeInOutCubic(lineProgress) * 0.16) * baseFontSize;
      const { size, tracking } = fitWholeLine(extraTrack);
      ctx.globalAlpha = phraseAlpha;
      ctx.shadowBlur = 20 * bloom;
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.fillStyle = '#f8fafc';
      fillTrackedCentered(ctx, fullLine, w * 0.5, posY, tracking);
      ctx.restore();
      return;
    }

    // 4. Lower-Third Accent Bar (vertical glowing accent rule + frosted editorial card)
    if (lyricStyle.style === 'split_bar_card') {
      const { size, finalW } = fitWholeLine();
      const padX = Math.round(size * 0.65);
      const padY = Math.round(size * 0.42);
      const boxW = finalW + padX * 2 + 12;
      const boxH = size + padY * 2;
      const boxX = w * 0.5 - boxW * 0.5;
      const boxY = posY - boxH * 0.5;
      const slideX = (1 - enterT) * -28;

      ctx.globalAlpha = phraseAlpha;
      ctx.translate(slideX, 0);
      ctx.fillStyle = 'rgba(6, 10, 22, 0.72)';
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 8);
      ctx.fill();

      // Glowing vertical left accent rule
      ctx.fillStyle = palette.primary;
      ctx.shadowBlur = 16 * bloom;
      ctx.shadowColor = palette.glow;
      ctx.fillRect(boxX, boxY + 6, 4, boxH - 12);

      ctx.shadowBlur = 8;
      ctx.shadowColor = 'rgba(0,0,0,0.8)';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(fullLine, boxX + padX + 8, posY);
      ctx.restore();
      return;
    }

    // 5. Warm Film Halation (champagne-gold analog double-pass glow)
    if (lyricStyle.style === 'neon_halo') {
      const { size, tracking } = fitWholeLine();
      const g = ctx.createLinearGradient(0, posY - size * 0.55, 0, posY + size * 0.55);
      g.addColorStop(0, '#fff9e6');
      g.addColorStop(0.5, '#f6d688');
      g.addColorStop(1, '#d49a42');

      ctx.globalAlpha = phraseAlpha;
      // Soft wide halation under-pass
      ctx.save();
      ctx.shadowBlur = 36 * bloom;
      ctx.shadowColor = 'rgba(255, 178, 72, 0.85)';
      ctx.fillStyle = 'rgba(255, 220, 140, 0.35)';
      fillTrackedCentered(ctx, fullLine, w * 0.5, posY, tracking);
      ctx.restore();
      // Crisp foreground metallic pass
      ctx.shadowBlur = 10;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.fillStyle = g;
      fillTrackedCentered(ctx, fullLine, w * 0.5, posY, tracking);
      ctx.restore();
      return;
    }

    // 6. Default Whole-Line: Cinema Film Fade (pure festival-film subtitle, rock-steady)
    const { size, tracking } = fitWholeLine();
    const driftScale = 1 + lineProgress * 0.014;
    ctx.globalAlpha = phraseAlpha;
    ctx.translate(w * 0.5, posY);
    ctx.scale(driftScale, driftScale);
    ctx.shadowBlur = 16;
    ctx.shadowColor = 'rgba(0,0,0,0.92)';
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = '#ffffff';
    fillTrackedCentered(ctx, fullLine, 0, 0, tracking);
    ctx.restore();
    return;
  }

  // =========================================================================
  // WORD-SYNCED PRO ENGINES (`syncMode === 'word'`)
  // =========================================================================

  // ENGINE A: KINETIC SPLIT-CARD
  if (lyricStyle.style === 'kinetic_impact') {
    const idx = Math.max(0, syncedPhrase.activeIndex);
    const activeTok = syncedPhrase.words[idx] || syncedPhrase.words[0];
    const prog = Math.max(0, Math.min(1, activeTok.progress));
    const slam = Math.pow(Math.max(0, 1 - prog * 4.5), 2.0);
    const scale = 1 + slam * 0.16 + kickPulse * 0.025;
    const tilt = ((idx % 2 === 0 ? -1 : 1) * 0.032) * (1 - prog * 0.65);
    const heroFont = Math.round(baseFontSize * 1.56);
    const ctxFont = Math.max(13, Math.round(baseFontSize * 0.42));
    const heroWord = formatTxt(activeTok.word);

    ctx.save();
    ctx.globalAlpha = phraseAlpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.font = `500 ${ctxFont}px "Segoe UI", Inter, sans-serif`;
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.shadowBlur = 8;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    fillTrackedCentered(ctx, syncedPhrase.line.toUpperCase(), w * 0.5, posY - heroFont * 0.66, ctxFont * 0.12);

    ctx.translate(w * 0.5, posY + heroFont * 0.08);
    ctx.rotate(tilt);
    ctx.scale(scale, scale);
    ctx.font = `${fontPrefix} ${heroFont}px ${fontDef.family}`;

    if (slam > 0.03) {
      const splitPx = slam * 7.5;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = phraseAlpha * slam * 0.65;
      ctx.fillStyle = '#22d3ee';
      ctx.fillText(heroWord, -splitPx, 0);
      ctx.fillStyle = '#f43f5e';
      ctx.fillText(heroWord, splitPx, 0);
      ctx.restore();
    }

    ctx.shadowBlur = 24 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(heroWord, 0, 0);
    ctx.restore();
    return;
  }

  // ENGINE B: FILM-SCRIPT TYPEWRITER
  if (lyricStyle.style === 'typewriter_cursor') {
    const drawFontSize = Math.round(baseFontSize * 0.92);
    let revealed = '';
    for (let i = 0; i < syncedPhrase.words.length; i++) {
      const tok = syncedPhrase.words[i];
      const wTxt = formatTxt(tok.word);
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
    ctx.font = `${fontPrefix} ${drawFontSize}px ${fontDef.family}`;
    const fullW = ctx.measureText(fullLine).width;
    const fitScale = fullW > w * 0.84 ? (w * 0.84) / fullW : 1;
    const finalSize = Math.max(16, Math.round(drawFontSize * fitScale));
    ctx.font = `${fontPrefix} ${finalSize}px ${fontDef.family}`;

    const measuredW = ctx.measureText(revealed).width;
    const totalLineW = Math.min(w * 0.84, fullW * fitScale);
    const startX = w * 0.5 - totalLineW * 0.5;

    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(startX, posY + finalSize * 0.66, totalLineW, 1.5);
    ctx.fillStyle = palette.primary;
    ctx.fillRect(startX, posY + finalSize * 0.66, measuredW, 2);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.shadowBlur = 14 * bloom;
    ctx.shadowColor = 'rgba(0,0,0,0.88)';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(revealed, startX, posY);

    if (Math.floor(time * 3.2) % 2 === 0) {
      ctx.fillStyle = palette.primary;
      ctx.shadowBlur = 16 * bloom;
      ctx.shadowColor = palette.primary;
      ctx.fillRect(startX + measuredW + 4, posY - finalSize * 0.44, Math.max(5, finalSize * 0.2), finalSize * 0.88);
    }
    ctx.restore();
    return;
  }

  // Measure inline multi-word layout for remaining word-synced engines
  ctx.save();
  ctx.globalAlpha = phraseAlpha;
  ctx.font = `${fontPrefix} ${baseFontSize}px ${fontDef.family}`;
  const spaceMult = fontDef.letterSpaceEm ? 1.5 : 1.22;
  const formatted = syncedPhrase.words.map((tok) => ({
    tok,
    text: formatTxt(tok.word),
  }));
  const spaceW = ctx.measureText(' ').width * spaceMult;
  const widths = formatted.map((f) => ctx.measureText(f.text).width);
  let totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, formatted.length - 1);

  const maxW = w * 0.86;
  const fitScale = totalW > maxW ? maxW / totalW : 1;
  const drawFontSize = Math.max(16, Math.round(baseFontSize * fitScale));
  ctx.font = `${fontPrefix} ${drawFontSize}px ${fontDef.family}`;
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

  // ENGINE C: SLIDING HIGHLIGHT PILL (smoothly damped morphing pill)
  if (lyricStyle.style === 'highlight_box') {
    const padX = Math.round(drawFontSize * 0.28);
    const padY = Math.round(drawFontSize * 0.16);
    const targetX = wordXs[activeIdx] - padX;
    const targetW = adjWidths[activeIdx] + padX * 2;
    const pill = (state.__hlPill ??= { x: targetX, w: targetW, phrase: syncedPhrase.line });
    if (pill.phrase !== syncedPhrase.line) {
      pill.x = targetX;
      pill.w = targetW;
      pill.phrase = syncedPhrase.line;
    } else {
      pill.x += (targetX - pill.x) * 0.22;
      pill.w += (targetW - pill.w) * 0.22;
    }

    ctx.save();
    ctx.fillStyle = palette.primary;
    ctx.shadowBlur = 22 * bloom;
    ctx.shadowColor = palette.glow;
    ctx.beginPath();
    ctx.roundRect(
      pill.x,
      posY - drawFontSize * 0.54 - padY * 0.4,
      pill.w,
      drawFontSize * 1.08 + padY * 0.8,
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
      ctx.fillStyle = isAct ? '#060913' : formatted[i].tok.sung ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.46)';
      ctx.fillText(formatted[i].text, wordXs[i], posY);
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // ENGINE D: RACK-FOCUS BLUR (smoothly interpolated focus per word — zero harsh snapping!)
  if (lyricStyle.style === 'blur_focus') {
    const focusState = (state.__blurFocus ??= { smoothIdx: activeIdx, phrase: syncedPhrase.line });
    if (focusState.phrase !== syncedPhrase.line) {
      focusState.smoothIdx = activeIdx;
      focusState.phrase = syncedPhrase.line;
    } else {
      focusState.smoothIdx += (activeIdx - focusState.smoothIdx) * 0.18;
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < formatted.length; i++) {
      const dist = Math.abs(i - focusState.smoothIdx);
      const focusWeight = Math.exp(-dist * dist * 1.35);
      const blurPx = (1 - focusWeight) * 3.8;
      ctx.save();
      if (blurPx > 0.2) ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
      const alpha = 0.36 + focusWeight * 0.64;
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.shadowBlur = (8 + focusWeight * 20) * bloom;
      ctx.shadowColor = focusWeight > 0.5 ? palette.glow : 'rgba(0,0,0,0.85)';
      ctx.fillText(formatted[i].text, wordXs[i], posY - focusWeight * drawFontSize * 0.06);
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // ENGINE E: STAGE SPOTLIGHT SWEEP
  if (lyricStyle.style === 'spotlight_beam' || lyricStyle.style === 'neon_halo') {
    const activeTok = formatted[activeIdx].tok;
    const sweepX = wordXs[activeIdx] + adjWidths[activeIdx] * Math.max(0, Math.min(1, activeTok.progress));
    const spotRadius = Math.max(drawFontSize * 3.2, totalW * 0.30);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const pool = ctx.createRadialGradient(sweepX, posY, 0, sweepX, posY, spotRadius);
    pool.addColorStop(0, lyricStyle.style === 'neon_halo' ? 'rgba(255,212,120,0.28)' : `${palette.primary}32`);
    pool.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = pool;
    ctx.fillRect(w * 0.5 - totalW * 0.65, posY - drawFontSize * 1.4, totalW * 1.3, drawFontSize * 2.8);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < formatted.length; i++) {
      const wordCenter = wordXs[i] + adjWidths[i] * 0.5;
      const lit = Math.exp(-Math.pow((wordCenter - sweepX) / (spotRadius * 0.62), 2));
      ctx.save();
      ctx.shadowBlur = (8 + lit * 26) * bloom;
      ctx.shadowColor = lit > 0.35 ? '#ffdfa0' : 'rgba(0,0,0,0.85)';
      ctx.fillStyle = `rgba(255, ${Math.round(234 + lit * 21)}, ${Math.round(196 + lit * 59)}, ${0.24 + lit * 0.76})`;
      ctx.fillText(formatted[i].text, wordXs[i], posY);
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // ENGINE F: FEATHERED PIXEL KARAOKE WIPE
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < formatted.length; i++) {
    const { tok, text } = formatted[i];
    const wx = wordXs[i];
    const ww = adjWidths[i];
    const fillFrac = tok.sung ? 1 : tok.active ? Math.max(0, Math.min(1, tok.progress)) : 0;

    ctx.save();
    ctx.shadowBlur = 10;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.fillStyle = 'rgba(255,255,255,0.30)';
    ctx.fillText(text, wx, posY);
    ctx.restore();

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
