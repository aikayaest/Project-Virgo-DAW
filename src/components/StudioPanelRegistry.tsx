import React from 'react';
import {
  BookmarkPlus,
  Brain,
  Grid3X3,
  Library,
  Mic,
  Music2,
  Plug,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { DockZone, StudioPanelId } from '../store/useDragStore';
import {
  InstrumentsBrowserPanel,
  PluginsBrowserPanel,
  SfxSamplesBrowserPanel,
  VaultBrowserPanel,
} from './StudioBrowserPanels';
import { PresetLibraryPanel } from './PresetLibraryPanel';
import { ClipPropertiesInspector } from './ClipPropertiesInspector';
import { AiProducerPanel } from './AiProducerPanel';
import { PianoRoll } from './PianoRoll';
import { StepSequencer } from './StepSequencer';
import { MixerView } from './MixerView';
import { VocalStudio } from './VocalStudio';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

export interface StudioPanelMeta {
  id: StudioPanelId;
  title: string;
  shortLabel: string;
  desc: string;
  accent: string;
  defaultZone: DockZone;
  shortcut?: string;
  guideTopic?: string;
  icon: React.FC<{ className?: string }>;
}

export const STUDIO_PANEL_META: Record<StudioPanelId, StudioPanelMeta> = {
  instruments: {
    id: 'instruments',
    title: 'Instruments',
    shortLabel: 'Inst',
    desc: 'Browse and drag Synth presets, SoundFonts (.sf2), and Drum Kits directly onto tracks.',
    accent: '#4ade80',
    defaultZone: 'left',
    shortcut: 'Alt+B',
    guideTopic: 'synths-and-soundfonts',
    icon: Library,
  },
  presets: {
    id: 'presets',
    title: 'Presets Library',
    shortLabel: 'Presets',
    desc: 'Save single or multi-track presets (instruments, FX, MIDI & clips) and drag them into any session.',
    accent: '#34d399',
    defaultZone: 'left',
    icon: BookmarkPlus,
  },
  sfx: {
    id: 'sfx',
    title: 'SFX & Samples',
    shortLabel: 'SFX',
    desc: 'Audition and drag sound effects and audio samples onto any beat on the timeline.',
    accent: '#f59e0b',
    defaultZone: 'left',
    shortcut: '5',
    guideTopic: 'sfx-and-samples',
    icon: Volume2,
  },
  plugins: {
    id: 'plugins',
    title: 'CLAP / VST3 Plugins',
    shortLabel: 'VST',
    desc: 'Scan and load crash-isolated 64-bit external CLAP and VST3 instruments & FX.',
    accent: '#38bdf8',
    defaultZone: 'left',
    guideTopic: 'clap-vst3-plugins',
    icon: Plug,
  },
  vault: {
    id: 'vault',
    title: 'Music Vault',
    shortLabel: 'Vault',
    desc: 'Search and recall saved synth patches, vocal chains, and mix recipes.',
    accent: '#a855f7',
    defaultZone: 'right',
    guideTopic: 'music-vault-memory',
    icon: Brain,
  },
  inspector: {
    id: 'inspector',
    title: 'Properties & FX',
    shortLabel: 'Props',
    desc: 'Edit selected clip gain/fades, insert FX, Voice Changer, speed, and synth engine.',
    accent: '#facc15',
    defaultZone: 'right',
    shortcut: 'I',
    guideTopic: 'mixing-and-fx-basics',
    icon: SlidersHorizontal,
  },
  ai_producer: {
    id: 'ai_producer',
    title: 'AI Producer',
    shortLabel: 'AI',
    desc: 'Non-blocking Dry/Wet AI assistant that previews musical edits before applying.',
    accent: '#34d399',
    defaultZone: 'right',
    shortcut: 'Alt+A',
    guideTopic: 'ai-producer-sandbox',
    icon: Sparkles,
  },
  piano_roll: {
    id: 'piano_roll',
    title: 'Piano Roll',
    shortLabel: 'Piano',
    desc: 'Draw, marquee-select, fold to scale, strum, and automate MIDI notes & CC lanes.',
    accent: '#4ade80',
    defaultZone: 'bottom',
    shortcut: '1',
    guideTopic: 'piano-roll-snap',
    icon: Music2,
  },
  step_seq: {
    id: 'step_seq',
    title: 'Step Sequencer',
    shortLabel: 'Steps',
    desc: 'Program punchy 16-step drum patterns with swing, velocity, and accent accents.',
    accent: '#fb923c',
    defaultZone: 'bottom',
    shortcut: '2',
    guideTopic: 'lesson-1-first-beat',
    icon: Grid3X3,
  },
  mixer: {
    id: 'mixer',
    title: 'Console Mixer',
    shortLabel: 'Mixer',
    desc: 'Balance track faders, panning, sends, insert FX chains, and master LUFS loudness.',
    accent: '#38bdf8',
    defaultZone: 'bottom',
    shortcut: '3',
    guideTopic: 'mixing-and-fx-basics',
    icon: Sliders,
  },
  vocal_studio: {
    id: 'vocal_studio',
    title: 'Vocal Studio',
    shortLabel: 'Vocal',
    desc: 'Record mic vocals, apply customizable Auto-Tune, or synthesize DiffSinger singing.',
    accent: '#ec4899',
    defaultZone: 'bottom',
    shortcut: '4',
    guideTopic: 'vocal-autotune-guide',
    icon: Mic,
  },
};

export const StudioPanelContent: React.FC<{ panelId: StudioPanelId }> = React.memo(({ panelId }) => {
  const togglePanel = useWorkspaceStore((s) => s.togglePanel);
  switch (panelId) {
    case 'instruments':
      return <InstrumentsBrowserPanel />;
    case 'presets':
      return <PresetLibraryPanel />;
    case 'sfx':
      return <SfxSamplesBrowserPanel />;
    case 'plugins':
      return <PluginsBrowserPanel />;
    case 'vault':
      return <VaultBrowserPanel />;
    case 'inspector':
      return <ClipPropertiesInspector embeddedInDock />;
    case 'ai_producer':
      return <AiProducerPanel open docked onClose={() => togglePanel('ai_producer', false)} />;
    case 'piano_roll':
      return <PianoRoll />;
    case 'step_seq':
      return <StepSequencer />;
    case 'mixer':
      return <MixerView />;
    case 'vocal_studio':
      return <VocalStudio />;
  }
});
