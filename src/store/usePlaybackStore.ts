/**
 * Dedicated high-frequency playback clock & metering store (45–60 Hz).
 *
 * Isolating `currentBeat`, `countInBeats`, and `meters` out of `useDawStore`
 * eliminates the v1 60–100x/sec re-render storm across all 19 semantic DAW views.
 */

import { create } from 'zustand';
import type { MeterSnapshot } from '../audio/AudioEngine';

interface PlaybackStore {
  currentBeat: number;
  countInBeats: number;
  meters: MeterSnapshot;
  setPlayhead: (beat: number, countInBeats?: number) => void;
  setMeters: (meters: MeterSnapshot) => void;
}

export const usePlaybackStore = create<PlaybackStore>((set) => ({
  currentBeat: 0,
  countInBeats: 0,
  meters: {
    masterPeakL: 0,
    masterPeakR: 0,
    masterRmsL: 0,
    masterRmsR: 0,
    masterLufs: -70,
    correlation: 1,
    trackPeaks: {},
    cpuLoadPct: 4,
  },
  setPlayhead: (currentBeat, countInBeats = 0) => set({ currentBeat, countInBeats }),
  setMeters: (meters) => set({ meters }),
}));
