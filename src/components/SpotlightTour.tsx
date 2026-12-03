import React, { useEffect, useLayoutEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Compass,
  GraduationCap,
  Sparkles,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { useI18n } from '../data/i18n';

export interface TourStep {
  selector: string;
  title: string;
  titleTr?: string;
  whatItDoes: string;
  whatItDoesTr?: string;
  tryNow: string;
  tryNowTr?: string;
}

export const PLAY_MODE_TOUR: TourStep[] = [
  {
    selector: '[data-tour="jam-play"]',
    title: '1. Start Your Loop & Set Speed / Key',
    titleTr: '1. Döngüyü Başlat & Hız / Gam Seç',
    whatItDoes:
      'Press PLAY LOOP (or Space) to start your backing beat. Change BPM for speed, and pick any Key & Scale — everything in Play Mode automatically stays in tune with your choice.',
    whatItDoesTr:
      'Arka plan ritmini başlatmak için DÖNGÜYÜ BAŞLAT (veya Space) tuşuna bas. BPM hızı ayarlar; seçtiğin Ton ve Gam tüm tuşları otomatik uyumlu yapar.',
    tryNow: 'Click PLAY LOOP (or press Space) now to hear the beat!',
    tryNowTr: 'Ritmi duymak için şimdi DÖNGÜYÜ BAŞLAT (veya Space) tuşuna bas!',
  },
  {
    selector: '[data-tour="jam-rec"]',
    title: '2. Live Record Button (REC)',
    titleTr: '2. Canlı Kayıt Butonu (REC)',
    whatItDoes:
      'When REC is ON, every Drum Pad, Chord Pad, Live Piano key, or USB MIDI note you press is recorded directly onto your 16-step loop and repeats automatically!',
    whatItDoesTr:
      'REC açıkken bastığın her Davul Padi, Akor Padi, Canlı Piyano tuşu veya USB MIDI notası anında 16 adımlık döngüne kaydedilir ve sürekli tekrar eder!',
    tryNow: 'Click REC to arm live loop recording!',
    tryNowTr: 'Canlı kaydı açmak için REC butonuna tıkla!',
  },
  {
    selector: '[data-tour="jam-timeline"]',
    title: '3. Visual 16-Step Loop Timeline',
    titleTr: '3. Görsel 16 Adımlık Döngü Çizelgesi',
    whatItDoes:
      'Shows every Drum hit, Chord, and Live MIDI note you play in real time as the yellow playhead sweeps across the bar. Use Undo Note or Clear Rec anytime to refine your loop.',
    whatItDoesTr:
      'Sarı imleç ilerlerken çaldığın her Davul, Akor ve Canlı MIDI notasını anında gösterir. Beğenmediğin notayı "Son Notayı Sil" ile hemen geri alabilirsin.',
    tryNow: 'Watch the yellow playhead move across steps 1–16 as your loop plays!',
    tryNowTr: 'Sarı imlecin 1–16 adımları arasında nasıl aktığını izle!',
  },
  {
    selector: '[data-tour="jam-pads"]',
    title: '4. Playable Pads & 4 Play Modes',
    titleTr: '4. Çalınabilir Padler & 4 Farklı Mod',
    whatItDoes:
      'Tap pads with your mouse or keyboard (1–4 Chords, Q–R Melody, A–F Bass/FX, Z–V Drums). Switch tabs above to try Live Scale Piano, Melody Painter, or Band Loop Mixer!',
    whatItDoesTr:
      'Padlere fareyle veya klavyeden (1–4 Akor, Q–R Melodi, A–F Bas, Z–V Davul) bas. Yukarıdaki sekmelerden Canlı Piyano, Melodi Boyama veya Grup Mikserini dene!',
    tryNow: 'Tap a few green Drum pads (Z, X, C) or blue Lead pads (Q, W, E, R) right now!',
    tryNowTr: 'Şimdi birkaç yeşil Davul (Z, X, C) veya mavi Melodi (Q, W, E, R) padine bas!',
  },
  {
    selector: '[data-tour="jam-controls"]',
    title: '5. Pick Your Instruments & Sounds',
    titleTr: '5. Enstrümanlarını ve Seslerini Seç',
    whatItDoes:
      'Swap Drum Kits, Chord Progressions, Piano/Guitar/Synth Chord sounds, Bass voices, and Melody leads live while your loop is playing.',
    whatItDoesTr:
      'Döngün çalarken canlı olarak Davul Setini, Akor Yürüyüşünü, Piyano/Gitar/Synth seslerini ve Bas tonunu anında değiştirebilirsin.',
    tryNow: 'Try switching the Drum Kit or Melody Sound dropdown!',
    tryNowTr: 'Davul Seti veya Melodi Sesi menüsünden farklı bir ses dene!',
  },
  {
    selector: '[data-tour="jam-save"]',
    title: '6. Save to Pro Studio — Ready to Build Your First Track?',
    titleTr: '6. Pro Stüdyoya Aktar — İlk Şarkını Yapmaya Hazır mısın?',
    whatItDoes:
      'When you love your loop, click Save to Pro Studio to turn your recorded notes & layers into full editable Pro Studio tracks. Want hands-on practice right now?',
    whatItDoesTr:
      'Döngünü beğendiğinde "Pro Stüdyoya Aktar" butonuyla tüm notalarını gerçek stüdyo kanallarına dönüştür. Şimdi adım adım ilk şarkını birlikte yapalım mı?',
    tryNow: 'Click "Start First-Track Tutorial!" below for a guided 5-step hands-on song build!',
    tryNowTr: 'Adım adım ilk şarkını yapmak için aşağıdaki "İlk Şarkım Dersini Başlat!" butonuna tıkla!',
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
  const { lang } = useI18n();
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
                <h3 className="text-sm font-bold text-white leading-snug">{lang === 'tr' && current.titleTr ? current.titleTr : current.title}</h3>
              </div>
            </div>
            <button onClick={() => stopTour()} className="text-[var(--v-muted)] hover:text-white" title="Exit Tour">
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-slate-200 leading-relaxed">
            {lang === 'tr' && current.whatItDoesTr ? current.whatItDoesTr : current.whatItDoes}
          </p>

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
              {testedStep
                ? lang === 'tr'
                  ? 'Harika — canlı denedin! Hazır olunca İleri butonuna bas.'
                  : 'Awesome—you tested it live! Keep playing or click Next whenever ready.'
                : lang === 'tr' && current.tryNowTr
                ? current.tryNowTr
                : current.tryNow}
            </span>
          </div>

          {isLast && activeTour === 'play' && (
            <button
              onClick={() => {
                stopTour();
                window.dispatchEvent(new Event('virgo-start-first-track-tutorial'));
              }}
              className="w-full py-2 rounded-lg text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] text-black hover:brightness-110 flex items-center justify-center gap-1.5 shadow-lg"
            >
              <GraduationCap className="w-4 h-4" />
              <span>
                {lang === 'tr'
                  ? 'Etkileşimli Ders: İlk Şarkını Yap! (5 Adım)'
                  : 'Start Interactive Tutorial: Build Your First Track!'}
              </span>
            </button>
          )}

          <div className="flex items-center justify-between pt-1">
            <button
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              disabled={stepIdx === 0}
              className="studio-btn disabled:opacity-35"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> {lang === 'tr' ? 'Geri' : 'Back'}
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
                className="px-3 py-1 rounded text-xs font-bold bg-[var(--v-elevated)] border border-[var(--v-border)] text-slate-200 hover:text-white"
              >
                {lang === 'tr' ? 'Bitir' : 'Finish'}
              </button>
            ) : (
              <button
                onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
                className="px-3 py-1 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black flex items-center gap-1"
              >
                {lang === 'tr' ? 'İleri' : 'Next'} <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
