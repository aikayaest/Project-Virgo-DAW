import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  Copy,
  Flag,
  FolderPlus,
  Layers,
  MousePointer2,
  Paintbrush,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Piano,
  Plus,
  MoveHorizontal,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Snowflake,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { QuickToolId, useWorkspaceStore } from '../store/useWorkspaceStore';
import {
  eventToCombo,
  formatCombo,
  KEYBINDS_CHANGED_EVENT,
  KeybindActionId,
  KeybindMap,
  loadKeybinds,
  saveKeybinds,
} from '../data/keybinds';
import { PortalPopover } from './PortalPopover';

interface QuickToolDef {
  id: QuickToolId;
  label: string;
  desc: string;
  keybindId?: KeybindActionId;
  accent?: string;
  icon: React.FC<{ className?: string }>;
}

const ALL_QUICK_TOOLS: QuickToolDef[] = [
  {
    id: 'select',
    label: 'Select / Marquee',
    desc: 'Select, drag-move, trim, or marquee box-select clips across tracks.',
    icon: MousePointer2,
    accent: '#facc15',
  },
  {
    id: 'paint',
    label: 'Clip Paint Brush',
    desc: 'Click and drag across bars to rapidly paint linked or unique clip copies.',
    keybindId: 'toggle_paint_mode',
    icon: Paintbrush,
    accent: '#4ade80',
  },
  {
    id: 'add_track',
    label: 'Add Track',
    desc: 'Create a new Synth, SoundFont, Drum Kit, or Vocal track.',
    keybindId: 'add_midi_track',
    icon: Plus,
    accent: '#4ade80',
  },
  {
    id: 'split',
    label: 'Split Clip',
    desc: 'Slice the selected clip cleanly at the current playhead beat.',
    keybindId: 'split_clip',
    icon: Scissors,
    accent: '#38bdf8',
  },
  {
    id: 'duplicate',
    label: 'Duplicate Clip',
    desc: 'Duplicate the selected clip (or multi-selected group) right after itself.',
    keybindId: 'duplicate_clip',
    icon: Copy,
    accent: '#38bdf8',
  },
  {
    id: 'delete',
    label: 'Delete Clip',
    desc: 'Remove the selected clip(s) from the timeline (undoable with Ctrl+Z).',
    keybindId: 'delete_clip',
    icon: Trash2,
    accent: '#f43f5e',
  },
  {
    id: 'group',
    label: 'Group Tracks',
    desc: 'Create a Track Group for 1-click group Mute, Solo, and A/B testing.',
    keybindId: 'create_group',
    icon: FolderPlus,
    accent: '#f59e0b',
  },
  {
    id: 'marker',
    label: 'Add Section Marker',
    desc: 'Place an Intro, Verse, Chorus, Bridge, or custom marker at the playhead.',
    keybindId: 'add_marker',
    icon: Flag,
    accent: '#facc15',
  },
  {
    id: 'tempo_lane',
    label: 'Tempo Map Curve',
    desc: 'Toggle the graphical BPM curve lane for Step & Ramp tempo changes.',
    keybindId: 'toggle_tempo_lane',
    icon: Activity,
    accent: '#fbbf24',
  },
  {
    id: 'range_ops',
    label: 'Time-Range Ops',
    desc: 'Duplicate, insert silence, or ripple-delete the active loop bar range.',
    icon: MoveHorizontal,
    accent: '#a855f7',
  },
  {
    id: 'freeze',
    label: 'Freeze Track',
    desc: 'Bounce selected track to a 24-bit WAV stem for ~0% synth & FX CPU usage.',
    keybindId: 'freeze_track',
    icon: Snowflake,
    accent: '#22d3ee',
  },
  {
    id: 'import_audio',
    label: 'Import Audio',
    desc: 'Import MP3, WAV, FLAC, OGG, or M4A phone recordings onto the timeline.',
    icon: Upload,
    accent: '#38bdf8',
  },
  {
    id: 'channel_rack',
    label: 'Channel Rack',
    desc: 'Open the compact FL-style floating Channel Rack overlay.',
    keybindId: 'toggle_channel_rack',
    icon: Layers,
    accent: '#fb923c',
  },
  {
    id: 'mix_doctor',
    label: 'Mix Doctor',
    desc: 'Analyze BS.1770 LUFS loudness, tonal balance, and apply 1-click surgical fixes.',
    keybindId: 'open_mix_doctor',
    icon: Wand2,
    accent: '#fbbf24',
  },
  {
    id: 'typing_piano',
    label: 'Typing Piano',
    desc: 'Play synth notes live from your computer keyboard (Z–M / Q–U).',
    keybindId: 'toggle_typing_piano',
    icon: Piano,
    accent: '#4ade80',
  },
  {
    id: 'comp_tempo',
    label: 'Comp & Tempo Studio',
    desc: 'Open the dedicated Multi-Take Vocal Comping & Tempo/Meter dialog.',
    icon: Clock,
    accent: '#f59e0b',
  },
];

const TOOL_MAP = Object.fromEntries(ALL_QUICK_TOOLS.map((t) => [t.id, t])) as Record<QuickToolId, QuickToolDef>;

/**
 * Photoshop-style Customizable Quick-Edit Tools Rail.
 * - Dockable on Left (default), Right, or Bottom edge.
 * - Inline Customize Popover lets users pin/unpin tools, reorder them, and click-to-rebind keyboard shortcuts!
 */
export const QuickToolsRail: React.FC = () => {
  const position = useWorkspaceStore((s) => s.quickToolsPosition);
  const pinnedIds = useWorkspaceStore((s) => s.quickToolsIds);
  const setPosition = useWorkspaceStore((s) => s.setQuickToolsPosition);
  const toggleTool = useWorkspaceStore((s) => s.toggleQuickTool);
  const moveTool = useWorkspaceStore((s) => s.moveQuickTool);
  const resetQuickTools = useWorkspaceStore((s) => s.resetQuickTools);
  const showTempoLane = useWorkspaceStore((s) => s.showTempoLane);
  const setShowTempoLane = useWorkspaceStore((s) => s.setShowTempoLane);
  const typingPianoOn = useWorkspaceStore((s) => s.typingPianoOn);
  const setTypingPianoOn = useWorkspaceStore((s) => s.setTypingPianoOn);
  const setShowCompTempoModal = useWorkspaceStore((s) => s.setShowCompTempoModal);
  const triggerArrangementAction = useWorkspaceStore((s) => s.triggerArrangementAction);

  const arrangementTool = useDawStore((s) => s.arrangementTool);
  const setArrangementTool = useDawStore((s) => s.setArrangementTool);
  const selectedTrackId = useDawStore((s) => s.selectedTrackId);
  const selectedClipId = useDawStore((s) => s.selectedClipId);
  const selectedTrackFrozen = useDawStore(
    (s) => Boolean(s.project?.tracks.find((t) => t.id === s.selectedTrackId)?.frozen)
  );
  const splitSelectedClipAtPlayhead = useDawStore((s) => s.splitSelectedClipAtPlayhead);
  const duplicateSelectedClip = useDawStore((s) => s.duplicateSelectedClip);
  const deleteSelectedClip = useDawStore((s) => s.deleteSelectedClip);
  const toggleTrackFreeze = useDawStore((s) => s.toggleTrackFreeze);
  const showChannelRack = useDawStore((s) => s.showChannelRack);
  const setShowChannelRack = useDawStore((s) => s.setShowChannelRack);
  const setShowAnalyzerModal = useDawStore((s) => s.setShowAnalyzerModal);
  const notify = useDawStore((s) => s.notify);

  const [showCustomize, setShowCustomize] = useState(false);
  const [keybinds, setKeybinds] = useState<KeybindMap>(() => loadKeybinds());
  const [rebindingAction, setRebindingAction] = useState<KeybindActionId | null>(null);
  const customizeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const reload = () => setKeybinds(loadKeybinds());
    window.addEventListener(KEYBINDS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(KEYBINDS_CHANGED_EVENT, reload);
  }, []);

  // Capture keypress when inline-rebinding a tool shortcut
  useEffect(() => {
    if (!rebindingAction) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRebindingAction(null);
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return;
      const updated = { ...keybinds, [rebindingAction]: combo };
      setKeybinds(updated);
      saveKeybinds(updated);
      setRebindingAction(null);
      notify(`Shortcut updated to ${formatCombo(combo)}`, 'ui');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [rebindingAction, keybinds, notify]);

  const executeTool = (id: QuickToolId) => {
    switch (id) {
      case 'select':
        setArrangementTool('select');
        break;
      case 'paint':
        setArrangementTool(arrangementTool === 'paint' ? 'select' : 'paint');
        break;
      case 'add_track':
        triggerArrangementAction('add_track');
        break;
      case 'split':
        void splitSelectedClipAtPlayhead();
        break;
      case 'duplicate':
        void duplicateSelectedClip();
        break;
      case 'delete':
        void deleteSelectedClip();
        break;
      case 'group':
        triggerArrangementAction('create_group');
        break;
      case 'marker':
        triggerArrangementAction('add_marker');
        break;
      case 'tempo_lane':
        setShowTempoLane(!showTempoLane);
        break;
      case 'range_ops':
        triggerArrangementAction('range_ops');
        break;
      case 'freeze':
        if (selectedTrackId) void toggleTrackFreeze(selectedTrackId);
        else notify('Select a track first to freeze', 'ui');
        break;
      case 'import_audio':
        triggerArrangementAction('import_audio');
        break;
      case 'channel_rack':
        setShowChannelRack(!showChannelRack);
        break;
      case 'mix_doctor':
        setShowAnalyzerModal(true, 'doctor');
        break;
      case 'typing_piano': {
        const next = !typingPianoOn;
        setTypingPianoOn(next);
        if (next) notify('Typing Piano ON (Z–M / Q–U, -/+ octave)', 'ui');
        break;
      }
      case 'comp_tempo':
        setShowCompTempoModal(true);
        break;
    }
  };

  const isToolActive = (id: QuickToolId): boolean => {
    if (id === 'select') return arrangementTool === 'select';
    if (id === 'paint') return arrangementTool === 'paint';
    if (id === 'tempo_lane') return showTempoLane;
    if (id === 'freeze') return selectedTrackFrozen;
    if (id === 'channel_rack') return showChannelRack;
    if (id === 'typing_piano') return typingPianoOn;
    return false;
  };

  const isToolDisabled = (id: QuickToolId): boolean => {
    if (id === 'split' || id === 'duplicate' || id === 'delete') return !selectedClipId;
    if (id === 'freeze') return !selectedTrackId;
    return false;
  };

  const isHorizontal = position === 'bottom';
  const tipSide = position === 'left' ? 'right' : position === 'right' ? 'left' : undefined;

  return (
    <div
      className={
        isHorizontal
          ? 'h-9 px-2.5 virgo-titlebar border-t border-[var(--v-border)] flex items-center gap-1 overflow-x-auto shrink-0 select-none'
          : `w-[38px] py-2 virgo-titlebar ${
              position === 'left' ? 'border-r' : 'border-l'
            } border-[var(--v-border)] flex flex-col items-center gap-1 overflow-y-auto shrink-0 select-none`
      }
    >
      {pinnedIds
        .filter((id) => Boolean(TOOL_MAP[id]))
        .map((id) => {
          const def = TOOL_MAP[id];
          const Icon = def.icon;
          const active = isToolActive(id);
          const disabled = isToolDisabled(id);
          const sc = def.keybindId ? formatCombo(keybinds[def.keybindId] || '') : undefined;

          return (
            <button
              key={id}
              onClick={() => executeTool(id)}
              disabled={disabled}
              className={`w-7 h-7 rounded-md flex items-center justify-center transition-all virgo-press border shrink-0 disabled:opacity-30 ${
                active
                  ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/65 shadow-[0_0_10px_-3px_var(--v-glow)]'
                  : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
              }`}
              style={active && def.accent ? { color: def.accent } : undefined}
              data-vtip-side={tipSide}
              data-vtip-title={def.label}
              data-vtip-key={sc}
              data-vtip-desc={def.desc}
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          );
        })}

      <div className={isHorizontal ? 'flex-1' : 'flex-1 min-h-2'} />

      {/* Inline Customize Quick-Tools & Shortcuts Button */}
      <button
        ref={customizeBtnRef}
        onClick={() => setShowCustomize((v) => !v)}
        className={`w-7 h-7 rounded-md flex items-center justify-center transition-all virgo-press border shrink-0 ${
          showCustomize
            ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)]/65 text-[var(--v-primary-yellow)]'
            : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] hover:bg-[var(--v-surface)]'
        }`}
        data-vtip-side={tipSide}
        data-vtip-title="Customize Quick Tools & Shortcuts"
        data-vtip-desc="Pin your favorite edit tools, reorder them, move this strip (Left/Right/Bottom), or click any shortcut to rebind."
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
      </button>

      <PortalPopover
        open={showCustomize}
        anchorRef={customizeBtnRef}
        onClose={() => {
          setRebindingAction(null);
          setShowCustomize(false);
        }}
        align={position === 'right' ? 'right' : 'left'}
        width={316}
        zIndexClass="z-[9955]"
        className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-3 space-y-2.5 virgo-modal-enter"
      >
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-primary-yellow)]">
              Quick-Edit Tools & Shortcuts
            </div>
            <div className="text-[9.5px] text-[var(--v-muted)]">
              Pin tools · Reorder · Click any key pill to rebind
            </div>
          </div>
          <button
            onClick={resetQuickTools}
            className="studio-btn py-0.5 px-1.5 text-[10px]"
            data-vtip-title="Reset Quick Tools"
            data-vtip-desc="Restores the default Left Photoshop tool strip."
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>

        {/* Strip Edge Position */}
        <div className="flex items-center justify-between gap-1 bg-[var(--v-surface)] p-1 rounded-lg border border-[var(--v-border-soft)]">
          <span className="text-[10px] font-mono text-[var(--v-muted)] pl-1.5">Dock Edge:</span>
          <div className="flex items-center gap-1">
            {(
              [
                ['left', 'Left', PanelLeft],
                ['right', 'Right', PanelRight],
                ['bottom', 'Bottom', PanelBottom],
              ] as const
            ).map(([edge, lbl, EdgeIcon]) => (
              <button
                key={edge}
                onClick={() => setPosition(edge)}
                className={`px-2 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-1 transition-colors ${
                  position === edge
                    ? 'bg-[var(--v-elevated)] text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/50'
                    : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                }`}
              >
                <EdgeIcon className="w-3 h-3" /> {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* Tool Checklist + Order + Inline Keybind Editor */}
        <div className="max-h-72 overflow-y-auto space-y-1 pr-0.5">
          {ALL_QUICK_TOOLS.map((tool) => {
            const Icon = tool.icon;
            const pinned = pinnedIds.includes(tool.id);
            const pinIdx = pinnedIds.indexOf(tool.id);
            const isRecording = tool.keybindId && rebindingAction === tool.keybindId;
            const combo = tool.keybindId ? formatCombo(keybinds[tool.keybindId] || '') : null;

            return (
              <div
                key={tool.id}
                className={`px-2 py-1.5 rounded-lg border flex items-center justify-between gap-1.5 transition-colors ${
                  pinned
                    ? 'bg-[var(--v-surface)] border-[var(--v-border)]'
                    : 'bg-transparent border-transparent hover:bg-[var(--v-surface)]/50 opacity-75'
                }`}
              >
                <button
                  onClick={() => toggleTool(tool.id)}
                  className="flex items-center gap-2 min-w-0 flex-1 text-left"
                >
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                      pinned
                        ? 'bg-[var(--v-primary-green)]/20 border-[var(--v-primary-green)] text-[var(--v-primary-green)]'
                        : 'border-[var(--v-border)]'
                    }`}
                  >
                    {pinned && <Check className="w-3 h-3" />}
                  </span>
                  <Icon className="w-3.5 h-3.5 shrink-0 text-[var(--v-text)]" />
                  <span className="text-[11px] font-medium text-[var(--v-text)] truncate">{tool.label}</span>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  {tool.keybindId && (
                    <button
                      onClick={() =>
                        setRebindingAction(isRecording ? null : tool.keybindId!)
                      }
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border transition-colors ${
                        isRecording
                          ? 'bg-amber-500/25 border-amber-400 text-amber-200 animate-pulse'
                          : 'bg-[var(--v-bg)] border-[var(--v-border)] text-[var(--v-primary-yellow)] hover:border-[var(--v-primary-yellow)]'
                      }`}
                      data-vtip-title="Click to Rebind Shortcut"
                      data-vtip-desc="Press any key combination to assign a custom shortcut, or Esc to cancel."
                    >
                      {isRecording ? 'Press key…' : combo || 'Bind'}
                    </button>
                  )}

                  {pinned && (
                    <div className="flex items-center">
                      <button
                        onClick={() => moveTool(tool.id, -1)}
                        disabled={pinIdx <= 0}
                        className="p-0.5 rounded text-[var(--v-muted)] hover:text-[var(--v-text)] disabled:opacity-25"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => moveTool(tool.id, 1)}
                        disabled={pinIdx >= pinnedIds.length - 1}
                        className="p-0.5 rounded text-[var(--v-muted)] hover:text-[var(--v-text)] disabled:opacity-25"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </PortalPopover>
    </div>
  );
};
