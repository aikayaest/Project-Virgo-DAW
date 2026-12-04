import { create } from 'zustand';

export type StudioPanelId =
  | 'instruments'
  | 'presets'
  | 'sfx'
  | 'plugins'
  | 'vault'
  | 'inspector'
  | 'ai_producer'
  | 'piano_roll'
  | 'step_seq'
  | 'mixer'
  | 'vocal_studio';

export type DockZone = 'left' | 'right' | 'bottom';

export type StudioDragPayload =
  | { kind: 'panel'; panelId: StudioPanelId; fromZone: DockZone | 'floating' }
  | { kind: 'synth_preset'; name: string; genre?: string }
  | { kind: 'sf2_instrument'; sf2Path: string; bank: number; program: number; name: string }
  | { kind: 'drum_kit'; kitId: string; name: string }
  | { kind: 'sfx_sample'; path: string; name: string; category?: string }
  | { kind: 'track_preset'; presetId: string; name: string; tracksCount: number }
  | { kind: 'plugin'; format: string; path: string; pluginId: string; name: string; vendor: string }
  | { kind: 'track'; trackId: string; trackName: string; color: string; index: number }
  | { kind: 'clip'; trackId: string; clipId: string; clipName: string; count: number; color: string; clipType: string }
  | { kind: 'note'; label: string; count: number; color: string }
  | { kind: 'fx_module'; ownerId: string; fxId: string; fxType: string; index: number };

export interface ActiveStudioDrag {
  payload: StudioDragPayload;
  title: string;
  subtitle?: string;
  badge?: string;
  accent?: string;
  x: number;
  y: number;
  hint?: string;
  validDrop?: boolean;
}

interface DragStore {
  active: ActiveStudioDrag | null;
  startDrag: (drag: ActiveStudioDrag) => void;
  moveDrag: (x: number, y: number, hint?: string, validDrop?: boolean) => void;
  setDropHint: (hint?: string, validDrop?: boolean) => void;
  endDrag: () => void;
}

function setBodyDragging(on: boolean) {
  if (typeof document === 'undefined') return;
  if (on) document.body.classList.add('virgo-dragging');
  else document.body.classList.remove('virgo-dragging');
}

export const useDragStore = create<DragStore>((set) => ({
  active: null,

  startDrag: (drag) => {
    setBodyDragging(true);
    set({ active: drag });
  },

  moveDrag: (x, y, hint, validDrop) =>
    set((s) => {
      if (!s.active) return s;
      return {
        active: {
          ...s.active,
          x,
          y,
          ...(hint !== undefined ? { hint } : {}),
          ...(validDrop !== undefined ? { validDrop } : {}),
        },
      };
    }),

  setDropHint: (hint, validDrop) =>
    set((s) => {
      if (!s.active) return s;
      return {
        active: {
          ...s.active,
          hint,
          validDrop,
        },
      };
    }),

  endDrag: () => {
    setBodyDragging(false);
    set({ active: null });
  },
}));
