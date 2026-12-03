import React, { useEffect, useLayoutEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Compass,
  Sparkles,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';

export interface TourStep {
  selector: string;
  title: string;
  whatItDoes: string;
  tryNow: string;
}

export const PLAY_MODE_TOUR: TourStep[] = [
  {
    selector: '[data-tour="jam-play"]',
    title: '1. Start Your Live Jam',
    whatItDoes:
      'Starts or stops your sandboxed beat loop. Nothing here overwrites your Pro Studio song, so you can experiment totally fear-free.',
    tryNow: 'Go ahead—click PLAY JAM (or press Space) right now to hear the beat kick in!',
  },
  {
    selector: '[data-tour="jam-controls"]',
    title: '2. Mix & Match Any Sound (Zero Genre Lock!)',
    whatItDoes:
      'Pick any BPM speed, any Key & 13 Musical Scales (Major, Minor, Dorian, Blues, Japanese Hirajoshi...), any of 8 Drum Kits, and mix-and-match Chord, Bass, and Progression styles freely.',
    tryNow: 'Try changing the Drum Kit, Scale, or BPM right now and hear the band adapt live!',
  },
  {
    selector: '[data-tour="jam-layers"]',
    title: '3. Live Loop Layer Cards (Tap to Mix)',
    whatItDoes:
      'Each glowing card is an instrument playing in your loop. Tap a card to turn it ON or OFF, hit SOLO to hear just that instrument, or click A / B / C to switch its rhythm groove.',
    tryNow: 'Try clicking the Drums or Bass card off and back on, or switch Chords to pattern B!',
  },
  {
    selector: '[data-tour="jam-pads"]',
    title: '4. 16 Glowing Jam Pads (Keyboard Playable!)',
    whatItDoes:
      'Tap pads with your mouse OR press keyboard keys 1–4 (Chords), Q–R (Melody notes), A–F (Bass & sparkles), and Z–V (Live drums). Every melodic pad locks automatically to your scale!',
    tryNow: 'Click a few colorful pads—or tap Q, W, E, R on your keyboard—while the beat plays!',
  },
  {
    selector: '[data-tour="jam-blocks"]',
    title: '5. Scale-Locked Melody Blocks',
    whatItDoes:
      'Paint your own melodies visually! Higher rows = higher notes, left-to-right = time. Every single row belongs to your active scale, so you literally cannot hit a clashing note.',
    tryNow: 'Click a few empty boxes to paint notes, or swap the Melody Sound dropdown above!',
  },
  {
    selector: '[data-tour="jam-magic"]',
    title: '6. Energy Slider & Surprise Me!',
    whatItDoes:
      'Slide Energy smoothly from relaxed Chill to high-energy Hype (adds extra hi-hats & opens bright synth filters), or hit Surprise Me! for an instant fresh musical idea.',
    tryNow: 'Drag the Energy slider right toward Hype, or click Surprise Me! to spin a new groove.',
  },
  {
    selector: '[data-tour="jam-save"]',
    title: '7. Save Your Jam to Pro Studio',
    whatItDoes:
      'Whenever you jam out something you want to keep, click Save Jam to Timeline to turn your layers & painted blocks into real editable MIDI/Drum/SF2 tracks (undoable with Ctrl+Z!).',
    tryNow: 'Click Save Jam to Timeline if you want to keep this jam—or press Finish to keep playing!',
  },
];

export const PRO_STUDIO_TOUR: TourStep[] = [
  {
    selector: '[data-tour="pro-transport"]',
    title: '1. Studio Transport (Play, Record, Loop, Click)',
    whatItDoes:
      'Controls playback and recording for your full song: Play/Pause (Space), Stop, Record live microphone vocals (R), Loop toggle (L), and Metronome click.',
    tryNow: 'Click Play (or Loop / Metronome) to test how the studio transport responds!',
  },
  {
    selector: '[data-tour="pro-lcd"]',
    title: '2. Tempo, Time Signature, Key & Scale',
    whatItDoes:
      'Sets the global BPM speed, beat feel (4/4, 3/4, 6/8...), and Key/Scale. Both the Piano Roll Scale Guide and Vocal Auto-Tune automatically lock to this key!',
    tryNow: 'Try opening the Scale dropdown to see all 13 musical scales available.',
  },
  {
    selector: '[data-tour="pro-arrangement"]',
    title: '3. Arrangement Timeline & Adding Tracks',
    whatItDoes:
      'Your whole song laid out left-to-right! Add unlimited MIDI Synths, SoundFont acoustic/orchestral instruments, Drum machines, or Vocal tracks; drag/trim/split clips or toggle Automation lanes.',
    tryNow: 'Click any track header to select it, or click the ruler along the top to jump the playhead!',
  },
  {
    selector: '[data-tour="pro-tabs"]',
    title: '4. Studio Editor Dock Tabs',
    whatItDoes:
      'Switch the bottom half between Piano Roll (draw notes & chords), Step Sequencer (drum beat grid), Console Mixer & FX (volume/pan/EQ/reverb), and Vocal Studio (Auto-Tune & Vocaloid).',
    tryNow: 'Click through Piano Roll, Step Sequencer, Console Mixer, and Vocal Studio to peek at each!',
  },
  {
    selector: '[data-tour="pro-editor"]',
    title: '5. Active Editor Workspace',
    whatItDoes:
      'Where you sculpt details for the selected track—paint MIDI notes on highlighted scale rows, program drums with Swing & Probability, stack FX modules, or tune vocals non-destructively.',
    tryNow: 'Try clicking a piano key on the left or a step pad to preview real sound live!',
  },
  {
    selector: '[data-tour="pro-inspector"]',
    title: '6. Instrument Inspector (Full Sound Design)',
    whatItDoes:
      'Not locked to presets! Switch any track between Multi-Mode Synth (Subtractive/FM/Wavetable), SoundFont (.sf2) acoustic instruments, 8 Drum Kits, or custom WAV Sampler and tweak every knob live.',
    tryNow: 'Click the green Play button at the top of the Inspector to audition the selected track!',
  },
  {
    selector: '[data-tour="pro-export"]',
    title: '7. Mix Analyzer & Studio Export',
    whatItDoes:
      'Inspects your song with loudness (LUFS), 6-band frequency balance, and plain-English Mix Diagnostics—then exports 24-bit WAV, FLAC, or 320kbps MP3 plus separated Stems.',
    tryNow: 'Click Export anytime to see your mix metrics or render a finished track.',
  },
  {
    selector: '[data-tour="pro-ai"]',
    title: '8. Parthenos Brain, MCP Live & Guidebook',
    whatItDoes:
      'Green MCP LIVE means your AI agent can edit live with you! Save favorite patches to Parthenos Brain, open the searchable Guidebook, toggle ? hover hints, or switch between 3 Virgo themes.',
    tryNow: 'Click Guide or the Palette icon anytime—and remember Play Mode is always 1 click away!',
  },
];

export const SpotlightTour: React.FC = () => {
  const { activeTour, stopTour, uiMode, setUiMode } = useDawStore();
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [testedStep, setTestedStep] = useState(false);

  const steps = activeTour === 'play' ? PLAY_MODE_TOUR : PRO_STUDIO_TOUR;
  const current = steps[stepIdx] || steps[0];

  // Reset step index & ensure matching UI mode when tour launches
  useEffect(() => {
    if (!activeTour) return;
    setStepIdx(0);
    setTestedStep(false);
    if (activeTour === 'play' && uiMode !== 'play') setUiMode('play');
    if (activeTour === 'pro' && uiMode !== 'pro') setUiMode('pro');
  }, [activeTour]);

  // Measure highlighted element cleanly and listen for real user interaction on it!
  useLayoutEffect(() => {
    if (!activeTour || !current) return;
    setTestedStep(false);

    let cleanupInteract: (() => void) | undefined;

    const measure = () => {
      const el = document.querySelector(current.selector) as HTMLElement | null;
      if (el) {
        const r = el.getBoundingClientRect();
        setRect(r);
        if (!cleanupInteract) {
          const markTested = () => setTestedStep(true);
          el.addEventListener('pointerdown', markTested, true);
          el.addEventListener('change', markTested, true);
          cleanupInteract = () => {
            el.removeEventListener('pointerdown', markTested, true);
            el.removeEventListener('change', markTested, true);
          };
        }
      } else {
        setRect(null);
      }
    };

    const t1 = window.setTimeout(measure, 80);
    const interval = window.setInterval(measure, 350);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    return () => {
      window.clearTimeout(t1);
      window.clearInterval(interval);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      cleanupInteract?.();
    };
  }, [activeTour, stepIdx, current?.selector, uiMode]);

  if (!activeTour || !current) return null;

  const pad = 6;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const top = rect ? Math.max(0, rect.top - pad) : vh / 2 - 40;
  const left = rect ? Math.max(0, rect.left - pad) : vw / 2 - 120;
  const width = rect ? Math.min(vw - left, rect.width + pad * 2) : 240;
  const height = rect ? Math.min(vh - top, rect.height + pad * 2) : 80;
  const bottom = Math.min(vh, top + height);
  const right = Math.min(vw, left + width);

  // Compute smart coach-card placement so it NEVER obscures the spotlighted control
  // and stays ergonomically centered over wide targets on ultrawide monitors!
  const cardW = Math.min(360, Math.max(260, vw - 32));
  const cardH = 220;
  const centeredLeft = width > cardW * 1.4 ? left + width / 2 - cardW / 2 : left;
  let cardLeft = Math.max(16, Math.min(vw - cardW - 16, centeredLeft));
  let cardTop = bottom + 14;
  if (cardTop + cardH > vh - 14) {
    if (top - cardH - 14 >= 14) {
      cardTop = top - cardH - 14;
    } else if (right + cardW + 14 <= vw - 14) {
      cardLeft = right + 14;
      cardTop = Math.max(16, Math.min(vh - cardH - 16, top));
    } else if (left - cardW - 14 >= 14) {
      cardLeft = left - cardW - 14;
      cardTop = Math.max(16, Math.min(vh - cardH - 16, top));
    } else {
      cardTop = Math.max(16, vh - cardH - 16);
      cardLeft = Math.max(16, vw - cardW - 16);
    }
  }

  const isLast = stepIdx === steps.length - 1;

  return (
    <div className="fixed inset-0 z-[60] pointer-events-none">
      {/* 4 Translucent Curtain Panels leaving a 100% CLICKABLE live cutout over the target! */}
      <div
        className="fixed bg-black/65 pointer-events-auto transition-all duration-200"
        style={{ top: 0, left: 0, right: 0, height: top }}
      />
      <div
        className="fixed bg-black/65 pointer-events-auto transition-all duration-200"
        style={{ top: bottom, left: 0, right: 0, bottom: 0 }}
      />
      <div
        className="fixed bg-black/65 pointer-events-auto transition-all duration-200"
        style={{ top, left: 0, width: left, height }}
      />
      <div
        className="fixed bg-black/65 pointer-events-auto transition-all duration-200"
        style={{ top, left: right, right: 0, height }}
      />

      {/* Glowing Animated Cutout Ring (non-blocking so user can click straight through!) */}
      {rect && (
        <div
          className="fixed rounded-lg pointer-events-none transition-all duration-200"
          style={{
            top,
            left,
            width,
            height,
            border: '2.5px solid var(--v-primary-yellow)',
            boxShadow: '0 0 0 3px rgba(74, 222, 128, 0.35), 0 0 28px rgba(250, 204, 21, 0.55)',
          }}
        >
          <div className="absolute -top-6 left-2 px-2 py-0.5 rounded-t text-[10px] font-mono font-bold bg-[var(--v-primary-yellow)] text-black shadow">
            TRY IT HERE ↓
          </div>
        </div>
      )}

      {/* Floating Coach Card */}
      <div
        className="fixed z-[65] w-[360px] pointer-events-auto virgo-panel border-2 border-[var(--v-primary-green)] rounded-xl shadow-2xl overflow-hidden transition-all duration-200"
        style={{ left: cardLeft, top: cardTop }}
      >
        <div className="virgo-accent-bar" />
        <div className="p-3.5 space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Compass className="w-4 h-4 text-[var(--v-primary-yellow)] shrink-0" />
              <div>
                <div className="text-[10px] font-mono uppercase text-[var(--v-primary-green)]">
                  {activeTour === 'play' ? 'Play Mode Interactive Tour' : 'Pro Studio Interactive Tour'} · Step {stepIdx + 1}/{steps.length}
                </div>
                <h3 className="text-sm font-bold text-white leading-snug">{current.title}</h3>
              </div>
            </div>
            <button onClick={() => stopTour()} className="text-[var(--v-muted)] hover:text-white" title="Exit Tour">
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-slate-200 leading-relaxed">{current.whatItDoes}</p>

          <div
            className={`p-2 rounded-lg border text-[11px] flex items-start gap-2 transition-colors ${
              testedStep
                ? 'bg-emerald-950/60 border-[var(--v-primary-green)] text-emerald-200'
                : 'virgo-bg border-[var(--v-primary-yellow)]/50 text-[var(--v-primary-yellow)]'
            }`}
          >
            {testedStep ? (
              <CheckCircle2 className="w-4 h-4 text-[var(--v-primary-green)] shrink-0 mt-0.5" />
            ) : (
              <Sparkles className="w-4 h-4 text-[var(--v-primary-yellow)] shrink-0 mt-0.5" />
            )}
            <span>
              {testedStep ? 'Awesome—you tested it live! Keep playing or click Next whenever ready.' : current.tryNow}
            </span>
          </div>

          <div className="flex items-center justify-between pt-1">
            <button
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              disabled={stepIdx === 0}
              className="studio-btn disabled:opacity-35"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>

            <div className="flex items-center gap-1">
              {steps.map((_, i) => (
                <button
                  key={i}
                  onClick={() => setStepIdx(i)}
                  className={`w-2 h-2 rounded-full transition-all ${
                    i === stepIdx ? 'bg-[var(--v-primary-yellow)] w-4' : 'bg-[var(--v-border)]'
                  }`}
                />
              ))}
            </div>

            {isLast ? (
              <button
                onClick={() => stopTour()}
                className="px-3 py-1 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black"
              >
                Finish!
              </button>
            ) : (
              <button
                onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
                className="px-3 py-1 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black flex items-center gap-1"
              >
                Next <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
