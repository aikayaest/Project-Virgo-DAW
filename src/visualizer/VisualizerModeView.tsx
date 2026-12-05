import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Code2,
  Copy,
  Download,
  Film,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Type,
  Upload,
  Wand2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { virgoBridge } from '../ipc/virgoBridge';
import type { VisualizerSettings } from '../types/daw';
import {
  BUILTIN_SCENES,
  buildMcpVisualizerPrompt,
  CustomVisualizerSummary,
  CustomVisualizerTemplate,
  DetectedLyricPhraseMeta,
  LyricPhraseOverride,
  LyricPositionId,
  LyricStyleConfig,
  LyricSyncMode,
  normalizeVisualizerSettings,
  PerSceneConfig,
  resolveEffectiveSettingsForScene,
  resolveLyricStyle,
  STARTER_CUSTOM_VISUALIZER_CODE,
  VISUALIZER_PALETTES,
} from './visualizerTypes';
import {
  CURATED_LYRIC_FONTS,
  CustomImportedFont,
  deleteStoredCustomFont,
  importCustomFontFile,
  loadStoredCustomFonts,
  LYRIC_ANIMATIONS,
  LyricStyleId,
  registerCustomFontFace,
} from './lyricCatalog';
import { beatToSeconds, buildVisualizerFrame, resolveBpmAtBeat, secondsToBeat } from './frameBuilder';
import { renderBuiltinOverlay, renderBuiltinScene } from './builtinScenes';
import { VirgoWebGLRenderer } from './webglRenderer';
import { LyricTimelineRack } from './LyricTimelineRack';
import {
  SandboxedCustomCanvas,
  SandboxedCustomCanvasHandle,
} from './SandboxedCustomCanvas';

const ASPECT_OPTIONS: Array<{ id: '16:9' | '9:16' | '1:1'; label: string; w: number; h: number }> = [
  { id: '16:9', label: '16:9 YouTube', w: 1280, h: 720 },
  { id: '9:16', label: '9:16 Shorts / Reels', w: 720, h: 1280 },
  { id: '1:1', label: '1:1 Square / Canvas', w: 960, h: 960 },
];

type BottomRackTab = 'timeline' | 'fonts' | 'animations' | 'code';

interface VisualizerLayoutPrefs {
  rightWidth: number;
  bottomHeight: number;
  rightOpen: boolean;
  bottomOpen: boolean;
  bottomTab: BottomRackTab;
}

const LAYOUT_STORAGE_KEY = 'virgo_visualizer_layout_v1';

function loadLayoutPrefs(): VisualizerLayoutPrefs {
  const defaults: VisualizerLayoutPrefs = {
    rightWidth: 380,
    bottomHeight: 245,
    rightOpen: true,
    bottomOpen: true,
    bottomTab: 'animations',
  };
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return defaults;
    const p = JSON.parse(raw);
    return {
      rightWidth: typeof p.rightWidth === 'number' ? Math.max(280, Math.min(560, p.rightWidth)) : defaults.rightWidth,
      bottomHeight: typeof p.bottomHeight === 'number' ? Math.max(150, Math.min(460, p.bottomHeight)) : defaults.bottomHeight,
      rightOpen: typeof p.rightOpen === 'boolean' ? p.rightOpen : true,
      bottomOpen: typeof p.bottomOpen === 'boolean' ? p.bottomOpen : true,
      bottomTab: (['timeline', 'fonts', 'animations', 'code'].includes(p.bottomTab) ? p.bottomTab : 'animations') as BottomRackTab,
    };
  } catch {
    return defaults;
  }
}

export const VisualizerModeView: React.FC = () => {
  const project = useDawStore((s) => s.project);
  const isPlaying = useDawStore((s) => s.isPlaying);
  const play = useDawStore((s) => s.play);
  const pause = useDawStore((s) => s.pause);
  const stop = useDawStore((s) => s.stop);
  const seek = useDawStore((s) => s.seek);
  const notify = useDawStore((s) => s.notify);
  const togglePlay = useCallback(() => {
    if (isPlaying) pause();
    else void play();
  }, [isPlaying, pause, play]);

  const remoteSettings = useMemo(
    () => normalizeVisualizerSettings(project?.visualizer),
    [project?.visualizer],
  );
  const [localSettings, setLocalSettings] = useState<VisualizerSettings>(remoteSettings);
  const persistTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<Partial<VisualizerSettings>>({});

  useEffect(() => {
    setLocalSettings(remoteSettings);
  }, [remoteSettings]);

  const settings = localSettings;
  const effectiveSettings = useMemo(
    () => resolveEffectiveSettingsForScene(settings, settings.scene_id),
    [settings],
  );
  const lyricStyle = useMemo(
    () => resolveLyricStyle(settings.params, settings.scene_id),
    [settings.params, settings.scene_id],
  );

  // Resizable & collapsible NLE layout preferences (auto-saved)
  const [layout, setLayout] = useState<VisualizerLayoutPrefs>(() => loadLayoutPrefs());
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // ignore
    }
  }, [layout]);

  const isCinemaMode = !layout.rightOpen && !layout.bottomOpen;
  const toggleCinemaMode = () => {
    setLayout((prev) =>
      !prev.rightOpen && !prev.bottomOpen
        ? { ...prev, rightOpen: true, bottomOpen: true }
        : { ...prev, rightOpen: false, bottomOpen: false },
    );
  };

  // Drag-resize handlers for Right Inspector & Bottom Rack
  const startResizeRight = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const origW = layout.rightWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(280, Math.min(560, Math.round(origW - (ev.clientX - startX))));
      setLayout((prev) => ({ ...prev, rightWidth: next }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startResizeBottom = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const origH = layout.bottomHeight;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(150, Math.min(460, Math.round(origH - (ev.clientY - startY))));
      setLayout((prev) => ({ ...prev, bottomHeight: next }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Custom imported fonts (.ttf/.otf/.woff2)
  const [customFonts, setCustomFonts] = useState<CustomImportedFont[]>(() => loadStoredCustomFonts());
  const [fontCategory, setFontCategory] = useState<string>('All');
  const [animModeFilter, setAnimModeFilter] = useState<'all' | 'word' | 'line'>('all');
  const fontFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    for (const cf of customFonts) {
      void registerCustomFontFace(cf);
    }
  }, [customFonts]);

  const handleImportFontFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const added = await importCustomFontFile(file);
      setCustomFonts(loadStoredCustomFonts());
      patchSceneConfig({ lyrics: { ...lyricStyle, font: added.id } });
      notify(`Imported custom font '${added.name}'`, 'ui');
    } catch (err) {
      notify(`Font import failed: ${String(err)}`, 'error');
    }
  };

  const [customList, setCustomList] = useState<CustomVisualizerSummary[]>([]);
  const [activeCustom, setActiveCustom] = useState<CustomVisualizerTemplate | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [coverImg, setCoverImg] = useState<HTMLImageElement | null>(null);

  // Code Editor state
  const [draftId, setDraftId] = useState<string>('');
  const [draftName, setDraftName] = useState<string>('Midnight Nebula');
  const [draftDesc, setDraftDesc] = useState<string>('Audio- and MIDI-reactive custom canvas scene');
  const [draftCode, setDraftCode] = useState<string>(STARTER_CUSTOM_VISUALIZER_CODE);
  const [savingCustom, setSavingCustom] = useState(false);

  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [lyricInfo, setLyricInfo] = useState<{ source: 'vocal_studio' | 'custom' | 'none'; count: number }>({
    source: 'none',
    count: 0,
  });
  const [detectedPhrases, setDetectedPhrases] = useState<DetectedLyricPhraseMeta[]>([]);

  // Export MP4 state
  const [exportRes, setExportRes] = useState<'720p' | '1080p'>('720p');
  const [exportFps, setExportFps] = useState<30 | 60>(30);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState<string>('');
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);
  const [lastExportsDir, setLastExportsDir] = useState<string | null>(null);
  const exportCancelRef = useRef(false);
  const exportJobIdRef = useRef<string | null>(null);

  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sandboxRef = useRef<SandboxedCustomCanvasHandle | null>(null);
  const webglRef = useRef<VirgoWebGLRenderer | null>(null);
  const exportWebglRef = useRef<VirgoWebGLRenderer | null>(null);
  const animStateRef = useRef<Record<string, any>>({});
  const clockRef = useRef({
    lastIpcBeat: 0,
    smoothBeat: 0,
    lastFrameMs: performance.now(),
    idleOffsetSec: 0,
  });
  const [stagePixels, setStagePixels] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });

  const aspectInfo = useMemo(
    () => ASPECT_OPTIONS.find((a) => a.id === settings.aspect_ratio) || ASPECT_OPTIONS[0],
    [settings.aspect_ratio],
  );

  const isCustomScene = settings.scene_id.startsWith('custom:');
  useEffect(() => {
    if (isCustomScene || !glCanvasRef.current) return;
    const renderer = new VirgoWebGLRenderer(glCanvasRef.current);
    webglRef.current = renderer;
    return () => {
      renderer.dispose();
      webglRef.current = null;
    };
  }, [isCustomScene]);

  useEffect(() => {
    return () => {
      exportWebglRef.current?.dispose();
      exportWebglRef.current = null;
    };
  }, []);

  // Measure real stage container and scale to native HiDPI pixels
  useEffect(() => {
    const el = stageBoxRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(480, Math.min(2560, Math.round((rect.width * dpr) / 2) * 2));
      const h = Math.max(360, Math.min(1440, Math.round((rect.height * dpr) / 2) * 2));
      setStagePixels((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspectInfo.id, layout.rightOpen, layout.bottomOpen, layout.rightWidth, layout.bottomHeight]);

  const previewDims = stagePixels;

  // Instant 0ms optimistic local update + debounced background save (never glitches audio!)
  const patchVisualizer = useCallback(
    (patch: Partial<VisualizerSettings>) => {
      if (!project) return;
      setLocalSettings((prev) => ({ ...prev, ...patch }));
      pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
      persistTimerRef.current = window.setTimeout(() => {
        const merged = pendingPatchRef.current;
        pendingPatchRef.current = {};
        persistTimerRef.current = null;
        void virgoBridge.execute('visualizer.configure', merged as Record<string, any>).catch((err) => {
          notify(`Visualizer update failed: ${String(err)}`, 'error');
        });
      }, 90);
    },
    [project, notify],
  );

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
    };
  }, []);

  // Per-template isolated config updater
  const patchSceneConfig = useCallback(
    (patch: PerSceneConfig) => {
      const sid = settings.scene_id || 'neon_rain';
      const existingConfigs =
        settings.params?.scene_configs && typeof settings.params.scene_configs === 'object'
          ? (settings.params.scene_configs as Record<string, PerSceneConfig>)
          : {};
      const currentSceneCfg = existingConfigs[sid] || {};
      const nextSceneCfg: PerSceneConfig = {
        ...currentSceneCfg,
        ...patch,
        lyrics: patch.lyrics
          ? { ...(currentSceneCfg.lyrics || {}), ...patch.lyrics }
          : currentSceneCfg.lyrics,
      };
      patchVisualizer({
        params: {
          ...settings.params,
          scene_configs: {
            ...existingConfigs,
            [sid]: nextSceneCfg,
          },
        },
      });
    },
    [settings.scene_id, settings.params, patchVisualizer],
  );

  const updateLyricStyle = useCallback(
    (patch: Partial<LyricStyleConfig>) => {
      patchSceneConfig({ lyrics: { ...lyricStyle, ...patch } });
    },
    [lyricStyle, patchSceneConfig],
  );

  const refreshCustomList = useCallback(async () => {
    try {
      const res = await virgoBridge.execute('visualizer.list_custom', {});
      const list = Array.isArray(res?.data?.visualizers)
        ? (res.data.visualizers as CustomVisualizerSummary[])
        : [];
      setCustomList(list);
    } catch {
      setCustomList([]);
    }
  }, []);

  useEffect(() => {
    void refreshCustomList();
  }, [refreshCustomList, project?.version]);

  useEffect(() => {
    if (!isCustomScene) {
      setActiveCustom(null);
      setCustomError(null);
      return;
    }
    let cancelled = false;
    void virgoBridge
      .execute('visualizer.get_custom', { id: settings.scene_id })
      .then((res) => {
        if (cancelled) return;
        const tpl = res?.data?.visualizer as CustomVisualizerTemplate | undefined;
        if (tpl) {
          setActiveCustom(tpl);
          setCustomError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setCustomError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isCustomScene, settings.scene_id, project?.version]);

  useEffect(() => {
    if (!project?.file_path || !project?.cover_art_path || !virgoBridge.isDesktop()) {
      setCoverImg(null);
      return;
    }
    let cancelled = false;
    void virgoBridge
      .projectReadCover(project.file_path, project.cover_art_path)
      .then((dataUrl: string) => {
        if (cancelled || !dataUrl) {
          setCoverImg(null);
          return;
        }
        const img = new Image();
        img.onload = () => {
          if (!cancelled) setCoverImg(img);
        };
        img.src = dataUrl;
      })
      .catch(() => {
        if (!cancelled) setCoverImg(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project?.file_path, project?.cover_art_path]);

  // Live 60/120fps phase-locked loop
  useEffect(() => {
    if (!project) return;
    let rafId = 0;
    const renderTick = (nowMs: number) => {
      if (!exporting) {
        const pb = usePlaybackStore.getState();
        const playing = useDawStore.getState().isPlaying;
        const clk = clockRef.current;
        const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - clk.lastFrameMs) / 1000));
        clk.lastFrameMs = nowMs;

        const ipcBeat = pb.currentBeat || 0;
        const activeBpm = resolveBpmAtBeat(project, clk.smoothBeat);

        if (playing) {
          clk.smoothBeat += (dtSec * activeBpm) / 60;
          if (Math.abs(ipcBeat - clk.lastIpcBeat) > 1e-6) {
            clk.lastIpcBeat = ipcBeat;
            const err = ipcBeat - clk.smoothBeat;
            if (Math.abs(err) > 0.45) clk.smoothBeat = ipcBeat;
            else clk.smoothBeat += err * 0.22;
          }
        } else {
          clk.lastIpcBeat = ipcBeat;
          clk.smoothBeat = ipcBeat;
          clk.idleOffsetSec += dtSec;
        }

        const beat = Math.max(0, clk.smoothBeat);
        const timeSec = playing
          ? beatToSeconds(project, beat)
          : beatToSeconds(project, beat) + clk.idleOffsetSec;
        const idleLoopOffset = playing ? 0 : clk.idleOffsetSec / 16.0;

        const { frame, effectiveSceneId } = buildVisualizerFrame({
          project,
          settings,
          width: previewDims.w,
          height: previewDims.h,
          beat,
          timeSec,
          idleLoopOffset,
          meters: pb.meters,
          state: animStateRef.current,
        });

        setLyricInfo((prev) =>
          prev.source === frame.lyricSource && prev.count === frame.lyricWordCount
            ? prev
            : { source: frame.lyricSource, count: frame.lyricWordCount },
        );
        setDetectedPhrases((prev) => {
          if (
            prev.length === frame.allPhrases.length &&
            prev.every(
              (p, i) =>
                p.key === frame.allPhrases[i].key &&
                p.words.length === frame.allPhrases[i].words.length &&
                Math.abs(p.startBeat - frame.allPhrases[i].startBeat) < 0.001 &&
                Math.abs(p.endBeat - frame.allPhrases[i].endBeat) < 0.001 &&
                p.words.every(
                  (w, wi) =>
                    Math.abs(w.startBeat - frame.allPhrases[i].words[wi].startBeat) < 0.001 &&
                    Math.abs(w.endBeat - frame.allPhrases[i].words[wi].endBeat) < 0.001,
                ),
            )
          ) {
            return prev;
          }
          return frame.allPhrases;
        });

        if (effectiveSceneId.startsWith('custom:')) {
          sandboxRef.current?.renderLiveFrame(frame);
        } else {
          if (effectiveSceneId !== 'winter_cabin' && effectiveSceneId !== 'horizon_grid') {
            webglRef.current?.render(effectiveSceneId, frame);
          }
          if (canvasRef.current) {
            const ctx = canvasRef.current.getContext('2d');
            if (ctx) {
              if (
                canvasRef.current.width !== previewDims.w ||
                canvasRef.current.height !== previewDims.h
              ) {
                canvasRef.current.width = previewDims.w;
                canvasRef.current.height = previewDims.h;
              }
              renderBuiltinOverlay(ctx, effectiveSceneId, frame, coverImg);
            }
          }
        }
      }
      rafId = requestAnimationFrame(renderTick);
    };
    clockRef.current.lastFrameMs = performance.now();
    rafId = requestAnimationFrame(renderTick);
    return () => cancelAnimationFrame(rafId);
  }, [project, settings, previewDims.w, previewDims.h, coverImg, exporting]);

  const handleSaveCustom = async (activate = true) => {
    if (!draftName.trim() || !draftCode.trim()) {
      notify('Custom visualizer requires a name and JavaScript code.', 'error');
      return;
    }
    setSavingCustom(true);
    try {
      const res = await virgoBridge.execute('visualizer.save_custom', {
        id: draftId.trim() || undefined,
        name: draftName.trim(),
        description: draftDesc.trim(),
        author: 'user',
        default_palette: effectiveSettings.palette,
        code: draftCode,
        activate,
      });
      const saved = res?.data?.visualizer as CustomVisualizerTemplate | undefined;
      if (saved) {
        setDraftId(saved.id);
        setActiveCustom(saved);
        notify(`Saved custom visualizer '${saved.name}'`, 'ui');
      }
      await refreshCustomList();
    } catch (err) {
      notify(`Failed to save visualizer: ${String(err)}`, 'error');
    } finally {
      setSavingCustom(false);
    }
  };

  const handleEditCustom = async (id: string) => {
    try {
      const res = await virgoBridge.execute('visualizer.get_custom', { id });
      const tpl = res?.data?.visualizer as CustomVisualizerTemplate | undefined;
      if (tpl) {
        setDraftId(tpl.id);
        setDraftName(tpl.name);
        setDraftDesc(tpl.description || '');
        setDraftCode(tpl.code);
        setLayout((prev) => ({ ...prev, bottomOpen: true, bottomTab: 'code' }));
      }
    } catch (err) {
      notify(`Could not load visualizer '${id}': ${String(err)}`, 'error');
    }
  };

  const handleDeleteCustom = async (id: string, name: string) => {
    try {
      await virgoBridge.execute('visualizer.delete_custom', { id });
      notify(`Deleted custom visualizer '${name}'`, 'ui');
      await refreshCustomList();
    } catch (err) {
      notify(`Delete failed: ${String(err)}`, 'error');
    }
  };

  const handleCopyAgentPrompt = async () => {
    if (!project) return;
    const prompt = buildMcpVisualizerPrompt(project.name, project.genre, project.transport.bpm);
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedPrompt(true);
      notify('Copied MCP Agent Visualizer prompt to clipboard', 'ui');
      setTimeout(() => setCopiedPrompt(false), 2200);
    } catch {
      notify('Could not copy to clipboard', 'error');
    }
  };

  // Deterministic Offline Music-Video MP4 Export
  const handleExportMp4 = async () => {
    if (!project || exporting) return;
    if (!virgoBridge.isDesktop()) {
      notify('Offline MP4 export requires the Virgo Studio desktop app.', 'error');
      return;
    }

    const scaleMul = exportRes === '1080p' ? 1.5 : 1.0;
    const outW = Math.round((aspectInfo.w * scaleMul) / 2) * 2;
    const outH = Math.round((aspectInfo.h * scaleMul) / 2) * 2;

    exportCancelRef.current = false;
    setExporting(true);
    setExportProgress(2);
    setExportStatus('Rendering studio master WAV & audio envelopes…');
    setLastExportPath(null);

    try {
      const begin = await virgoBridge.visualizerExportBegin({
        width: outW,
        height: outH,
        fps: exportFps,
        filename: `${project.name}-visualizer`,
      });
      exportJobIdRef.current = begin.job_id;

      if (!begin.ffmpeg_available) {
        await virgoBridge.visualizerExportCancel(begin.job_id);
        throw new Error('ffmpeg was not found on PATH. Install FFmpeg to export MP4 videos.');
      }

      const offscreen = document.createElement('canvas');
      offscreen.width = outW;
      offscreen.height = outH;
      const offCtx = offscreen.getContext('2d');
      if (!exportWebglRef.current) {
        exportWebglRef.current = new VirgoWebGLRenderer();
      }
      const exportState: Record<string, any> = {};

      const BATCH_SIZE = 12;
      let batch: string[] = [];
      let batchStart = 0;

      for (let i = 0; i < begin.total_frames; i++) {
        if (exportCancelRef.current) {
          await virgoBridge.visualizerExportCancel(begin.job_id);
          setExportStatus('Export cancelled.');
          setExporting(false);
          return;
        }

        const timeSec = i / begin.fps;
        const beat = secondsToBeat(project, timeSec);
        const { frame, effectiveSceneId } = buildVisualizerFrame({
          project,
          settings,
          width: outW,
          height: outH,
          beat,
          timeSec,
          offlineEnergy: begin.frame_energies[i] ?? 0,
          offlineBass: begin.frame_bass[i] ?? 0,
          state: exportState,
        });

        let dataUrl = '';
        if (effectiveSceneId.startsWith('custom:') && sandboxRef.current) {
          dataUrl = await sandboxRef.current.captureFrame(frame, outW, outH, 0.9);
        } else if (offCtx) {
          renderBuiltinScene(offCtx, effectiveSceneId, frame, coverImg, exportWebglRef.current);
          dataUrl = offscreen.toDataURL('image/jpeg', 0.94);
        }

        if (batch.length === 0) batchStart = i;
        batch.push(dataUrl);

        if (batch.length >= BATCH_SIZE || i === begin.total_frames - 1) {
          await virgoBridge.visualizerExportFrames(begin.job_id, batchStart, batch);
          batch = [];
          const pct = Math.min(92, Math.round(((i + 1) / begin.total_frames) * 88) + 4);
          setExportProgress(pct);
          setExportStatus(`Rendering frame ${i + 1} / ${begin.total_frames} (${outW}×${outH})…`);
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      setExportProgress(95);
      setExportStatus('Muxing H.264 video + 256k AAC master audio via FFmpeg…');
      const done = await virgoBridge.visualizerExportFinish(begin.job_id);
      exportJobIdRef.current = null;
      setExportProgress(100);
      setLastExportPath(done.output_path);
      setLastExportsDir(done.exports_dir);
      const mb = (done.size_bytes / (1024 * 1024)).toFixed(2);
      setExportStatus(`Exported MP4 (${mb} MB)`);
      notify(`Music video exported (${mb} MB) to exports/`, 'ui');
    } catch (err) {
      if (exportJobIdRef.current) {
        await virgoBridge.visualizerExportCancel(exportJobIdRef.current).catch(() => {});
        exportJobIdRef.current = null;
      }
      setExportStatus(`Export error: ${String(err)}`);
      notify(`Video export failed: ${String(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  if (!project) return null;

  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const timeSigNum = project.transport.time_signature_num || 4;
  const totalBeats = Math.max(4, (project.transport.song_length_bars || 16) * timeSigNum);
  const markers = project.markers || [];

  const globalOffset =
    typeof settings.params?.lyric_offset_beats === 'number'
      ? settings.params.lyric_offset_beats
      : 0;
  const setGlobalOffset = (val: number) => {
    const clamped = Math.round(Math.max(-8, Math.min(8, val)) * 100) / 100;
    patchVisualizer({ params: { ...settings.params, lyric_offset_beats: clamped } });
  };
  const phraseOverrides: Record<string, LyricPhraseOverride> =
    settings.params?.lyric_overrides && typeof settings.params.lyric_overrides === 'object'
      ? settings.params.lyric_overrides
      : {};
  const updatePhraseOverride = (key: string, next: LyricPhraseOverride | null) => {
    const copy = { ...phraseOverrides };
    if (!next) delete copy[key];
    else copy[key] = next;
    patchVisualizer({ params: { ...settings.params, lyric_overrides: copy } });
  };

  const allFonts = [
    ...customFonts.map((cf) => ({
      id: cf.id,
      name: cf.name,
      category: 'Custom' as const,
      family: `"${cf.name}", "Segoe UI", sans-serif`,
      weight: '700',
      italic: false,
      letterSpaceEm: 0,
      sample: cf.name.slice(0, 12),
    })),
    ...CURATED_LYRIC_FONTS,
  ];
  const visibleFonts =
    fontCategory === 'All' ? allFonts : allFonts.filter((f) => f.category === fontCategory);
  const visibleAnims =
    animModeFilter === 'all'
      ? LYRIC_ANIMATIONS
      : LYRIC_ANIMATIONS.filter((a) => a.mode === animModeFilter || a.mode === 'both');

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden virgo-bg text-[var(--v-text)]">
      {/* Hidden Font Importer Input */}
      <input
        ref={fontFileInputRef}
        type="file"
        accept=".ttf,.otf,.woff2,.woff"
        className="hidden"
        onChange={(e) => void handleImportFontFile(e)}
      />

      {/* Left/Center Main Stage + Resizable Bottom Studio Rack */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top Stage Header Bar */}
        <div className="h-10 shrink-0 px-3.5 border-b border-[var(--v-border)]/70 virgo-panel flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Film className="w-4 h-4 text-[var(--v-primary-green)] shrink-0" />
            <span className="font-semibold text-xs truncate">Visualizer Studio</span>
            <span className="text-[10.5px] font-mono text-[var(--v-muted)] hidden sm:inline truncate">
              {project.name} · {Math.round(project.transport.bpm)} BPM
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {ASPECT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => patchVisualizer({ aspect_ratio: opt.id })}
                className={`px-2 py-0.5 rounded text-[10.5px] font-mono border transition-colors ${
                  settings.aspect_ratio === opt.id
                    ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)]'
                    : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
                }`}
              >
                {opt.id}
              </button>
            ))}

            <div className="w-px h-4 bg-[var(--v-border)] mx-1" />

            <button
              type="button"
              onClick={() => setLayout((p) => ({ ...p, bottomOpen: !p.bottomOpen }))}
              className={`p-1.5 rounded border text-[10.5px] transition-colors ${
                layout.bottomOpen
                  ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/50 text-[var(--v-primary-yellow)]'
                  : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
              title="Toggle Bottom Studio Rack (Fonts, Animations & Timeline)"
            >
              <PanelBottom className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setLayout((p) => ({ ...p, rightOpen: !p.rightOpen }))}
              className={`p-1.5 rounded border text-[10.5px] transition-colors ${
                layout.rightOpen
                  ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/50 text-[var(--v-primary-yellow)]'
                  : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
              title="Toggle Right Inspector Rack"
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleCinemaMode}
              className={`px-2 py-1 rounded border text-[10.5px] font-medium inline-flex items-center gap-1 transition-colors ${
                isCinemaMode
                  ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)]'
                  : 'border-[var(--v-border)] text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
              title="Toggle Full-Stage Cinema Preview"
            >
              {isCinemaMode ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              <span className="hidden md:inline">{isCinemaMode ? 'Exit Cinema' : 'Full Stage'}</span>
            </button>
          </div>
        </div>

        {/* Center Stage Video Preview */}
        <div className="flex-1 min-h-0 flex items-center justify-center p-3 bg-[#05070e] relative overflow-hidden">
          <div
            ref={stageBoxRef}
            className="relative rounded-xl overflow-hidden shadow-2xl border border-white/10 bg-black flex items-center justify-center"
            style={{
              aspectRatio: `${aspectInfo.w} / ${aspectInfo.h}`,
              maxWidth: '100%',
              maxHeight: '100%',
              width: aspectInfo.id === '9:16' ? 'auto' : '100%',
              height: aspectInfo.id === '9:16' ? '100%' : 'auto',
            }}
          >
            {isCustomScene ? (
              <SandboxedCustomCanvas
                ref={sandboxRef}
                code={activeCustom?.code || STARTER_CUSTOM_VISUALIZER_CODE}
                width={previewDims.w}
                height={previewDims.h}
                onError={setCustomError}
              />
            ) : (
              <>
                <canvas
                  ref={glCanvasRef}
                  width={previewDims.w}
                  height={previewDims.h}
                  className="absolute inset-0 w-full h-full block"
                />
                <canvas
                  ref={canvasRef}
                  width={previewDims.w}
                  height={previewDims.h}
                  className="absolute inset-0 w-full h-full block pointer-events-none"
                />
              </>
            )}

            {customError && isCustomScene && (
              <div className="absolute inset-x-3 bottom-3 px-3 py-2 rounded-lg bg-rose-950/90 border border-rose-500/60 text-rose-200 text-[11px] font-mono">
                Sandbox error: {customError}
              </div>
            )}
          </div>
        </div>

        {/* Compact Stage Transport & Markers Strip */}
        <div className="shrink-0 px-3.5 py-2 border-t border-[var(--v-border)]/70 virgo-panel space-y-1.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void togglePlay()}
              className="virgo-cta-btn px-3 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1.5"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              onClick={() => void stop()}
              className="studio-btn py-1 px-2"
              title="Stop & rewind"
            >
              <Square className="w-3 h-3" />
            </button>

            <input
              type="range"
              min={0}
              max={totalBeats}
              step={0.25}
              value={Math.min(totalBeats, currentBeat)}
              onChange={(e) => void seek(Number(e.target.value))}
              className="flex-1 accent-[var(--v-primary-green)] cursor-pointer"
            />

            <span className="text-[11px] font-mono tabular-nums text-[var(--v-muted)] w-24 text-right">
              Bar {Math.floor(currentBeat / timeSigNum) + 1} ·{' '}
              {beatToSeconds(project, currentBeat).toFixed(1)}s
            </span>
          </div>

          {markers.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <span className="text-[9.5px] font-mono text-[var(--v-muted)] uppercase shrink-0">
                Sections:
              </span>
              {markers.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void seek(m.beat)}
                  className="px-2 py-0.5 rounded text-[10px] font-medium border border-[var(--v-border)] virgo-surface hover:border-[var(--v-primary-green)]/60 shrink-0 transition-colors"
                  style={{ color: m.color || 'var(--v-text)' }}
                >
                  {m.name}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Drag-Resizable Bottom Studio Rack (Fonts Grid | Animations Grid | Timing Timeline | Code Editor) */}
        {layout.bottomOpen && (
          <>
            <div
              onPointerDown={startResizeBottom}
              className="h-1.5 shrink-0 cursor-ns-resize bg-[var(--v-border)]/60 hover:bg-[var(--v-primary-green)]/70 transition-colors"
              title="Drag to resize bottom rack"
            />
            <div
              style={{ height: layout.bottomHeight }}
              className="shrink-0 virgo-panel flex flex-col overflow-hidden"
            >
              {/* Bottom Rack Tab Bar */}
              <div className="h-9 shrink-0 px-3 border-b border-[var(--v-border)]/70 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'animations', label: `Animations (${LYRIC_ANIMATIONS.length})`, icon: Sparkles },
                      { id: 'fonts', label: `Fonts (${allFonts.length})`, icon: Type },
                      { id: 'timeline', label: `Timing Timeline (${detectedPhrases.length})`, icon: SlidersHorizontal },
                      { id: 'code', label: 'Code Editor', icon: Code2 },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = layout.bottomTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setLayout((p) => ({ ...p, bottomTab: tab.id }))}
                        className={`px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1.5 transition-colors ${
                          active
                            ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/50'
                            : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Contextual Tab Controls */}
                {layout.bottomTab === 'fonts' && (
                  <div className="flex items-center gap-1.5">
                    {(['All', 'Serif', 'Sans', 'Display', 'Script', 'Mono', 'Custom'] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setFontCategory(cat)}
                        className={`px-2 py-0.5 rounded text-[10px] hidden lg:inline ${
                          fontCategory === cat
                            ? 'bg-white/15 text-white font-semibold'
                            : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => fontFileInputRef.current?.click()}
                      className="px-2 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-[10.5px] font-semibold inline-flex items-center gap-1"
                    >
                      <Upload className="w-3 h-3" />
                      <span>Import Font</span>
                    </button>
                  </div>
                )}

                {layout.bottomTab === 'animations' && (
                  <div className="flex items-center gap-1 text-[10px]">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'word', label: 'Word-Synced' },
                        { id: 'line', label: 'Whole-Line' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setAnimModeFilter(f.id)}
                        className={`px-2 py-0.5 rounded ${
                          animModeFilter === f.id
                            ? 'bg-white/15 text-white font-semibold'
                            : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Bottom Tab Content */}
              {layout.bottomTab === 'timeline' && (
                <LyricTimelineRack
                  phrases={detectedPhrases}
                  totalBeats={totalBeats}
                  timeSigNum={timeSigNum}
                  isPlaying={isPlaying}
                  globalOffset={globalOffset}
                  phraseOverrides={phraseOverrides}
                  onChangeGlobalOffset={setGlobalOffset}
                  onUpdatePhraseOverride={updatePhraseOverride}
                  onSeek={(b) => void seek(b)}
                  onPlay={() => void play()}
                  onNotify={(msg) => notify(msg, 'ui')}
                />
              )}

              {layout.bottomTab === 'fonts' && (
                <div className="flex-1 min-h-0 overflow-y-auto p-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2">
                    {visibleFonts.map((f) => {
                      const active = lyricStyle.font === f.id;
                      const isCustom = f.category === 'Custom';
                      return (
                        <div
                          key={f.id}
                          onClick={() => updateLyricStyle({ font: f.id })}
                          role="button"
                          tabIndex={0}
                          className={`group relative p-2.5 rounded-lg border text-left cursor-pointer transition-all ${
                            active
                              ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] shadow-md ring-1 ring-[var(--v-primary-green)]/40'
                              : 'virgo-surface border-[var(--v-border)]/70 hover:border-white/30'
                          }`}
                        >
                          <div
                            className="text-lg leading-tight text-white truncate py-1"
                            style={{
                              fontFamily: f.family,
                              fontWeight: f.weight,
                              fontStyle: f.italic ? 'italic' : 'normal',
                              letterSpacing: f.letterSpaceEm ? `${f.letterSpaceEm}em` : undefined,
                            }}
                          >
                            {f.sample}
                          </div>
                          <div className="flex items-center justify-between gap-1 mt-1">
                            <span className="text-[10px] text-[var(--v-muted)] truncate">{f.name}</span>
                            <span className="text-[9px] font-mono px-1 rounded bg-white/5 text-[var(--v-muted)]">
                              {f.category}
                            </span>
                          </div>
                          {isCustom && (
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setCustomFonts(deleteStoredCustomFont(f.id));
                                notify(`Removed custom font '${f.name}'`, 'ui');
                              }}
                              className="absolute top-1.5 right-1.5 p-1 rounded bg-black/60 text-rose-300 opacity-0 group-hover:opacity-100 hover:bg-rose-500/30"
                              title="Delete imported font"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {layout.bottomTab === 'animations' && (
                <div className="flex-1 min-h-0 overflow-y-auto p-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
                    {visibleAnims.map((anim) => {
                      const active = lyricStyle.style === anim.id;
                      return (
                        <button
                          key={anim.id}
                          type="button"
                          onClick={() => {
                            const nextSync: LyricSyncMode =
                              anim.mode === 'line' ? 'line' : anim.mode === 'word' ? 'word' : lyricStyle.syncMode;
                            updateLyricStyle({ style: anim.id as LyricStyleId, syncMode: nextSync });
                          }}
                          className={`p-2.5 rounded-lg border text-left transition-all bg-gradient-to-br ${anim.previewGradient} ${
                            active
                              ? 'border-[var(--v-primary-green)] shadow-md ring-1 ring-[var(--v-primary-green)]/50'
                              : 'border-[var(--v-border)]/70 hover:border-white/35'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-semibold text-[11px] text-white truncate">
                              {anim.name}
                            </span>
                            <span className="text-[8.5px] font-mono px-1 py-0.5 rounded bg-black/40 text-[var(--v-primary-yellow)] shrink-0">
                              {anim.badge}
                            </span>
                          </div>
                          <p className="text-[10px] text-[var(--v-muted)] mt-1 leading-snug line-clamp-2">
                            {anim.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {layout.bottomTab === 'code' && (
                <div className="flex-1 min-h-0 flex flex-col">
                  <div className="px-3 py-1.5 border-b border-[var(--v-border)]/70 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        placeholder="Visualizer Name"
                        className="studio-input py-0.5 px-2 text-[11px] w-40"
                      />
                      <input
                        value={draftDesc}
                        onChange={(e) => setDraftDesc(e.target.value)}
                        placeholder="Short description"
                        className="studio-input py-0.5 px-2 text-[11px] w-56 hidden md:block"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftId('');
                          setDraftName('New Custom Scene');
                          setDraftCode(STARTER_CUSTOM_VISUALIZER_CODE);
                        }}
                        className="studio-btn py-1 text-[10.5px]"
                      >
                        Starter Code
                      </button>
                      <button
                        type="button"
                        disabled={savingCustom}
                        onClick={() => void handleSaveCustom(true)}
                        className="virgo-cta-btn px-2.5 py-1 rounded-md text-[10.5px] font-semibold inline-flex items-center gap-1"
                      >
                        <Save className="w-3 h-3" />
                        <span>{savingCustom ? 'Saving…' : 'Save & Activate'}</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    value={draftCode}
                    onChange={(e) => setDraftCode(e.target.value)}
                    spellCheck={false}
                    className="flex-1 w-full p-2.5 bg-[#090d16] text-emerald-200 font-mono text-[11.5px] leading-relaxed focus:outline-none resize-none"
                    placeholder="// render(ctx, frame) body..."
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Drag-Resizable Right Inspector Rack */}
      {layout.rightOpen && (
        <>
          <div
            onPointerDown={startResizeRight}
            className="w-1.5 shrink-0 cursor-ew-resize bg-[var(--v-border)]/60 hover:bg-[var(--v-primary-green)]/70 transition-colors"
            title="Drag to resize right inspector"
          />
          <aside
            style={{ width: layout.rightWidth }}
            className="shrink-0 virgo-panel flex flex-col overflow-y-auto p-3.5 space-y-4 text-xs"
          >
            {/* Built-In Generators */}
            <section className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-muted)] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                Scene Templates
              </h3>
              <div className="space-y-1.5">
                {BUILTIN_SCENES.map((scene) => {
                  const active = settings.scene_id === scene.id;
                  return (
                    <button
                      key={scene.id}
                      type="button"
                      onClick={() => patchVisualizer({ scene_id: scene.id })}
                      className={`w-full text-left p-2.5 rounded-lg border transition-all ${
                        active
                          ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/70 shadow-sm'
                          : 'virgo-surface border-[var(--v-border)]/70 hover:border-[var(--v-primary-green)]/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[11.5px] text-[var(--v-text)]">
                          {scene.name}
                        </span>
                        <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/5 text-[var(--v-primary-yellow)]">
                          {scene.badge}
                        </span>
                      </div>
                      <p className="text-[10.5px] text-[var(--v-muted)] mt-0.5 leading-snug">
                        {scene.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Custom & Agent Scenes */}
            <section className="space-y-2 pt-2 border-t border-[var(--v-border)]/60">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-muted)] flex items-center gap-1.5">
                  <Wand2 className="w-3.5 h-3.5 text-purple-300" />
                  Custom & Agent Scenes
                </h3>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void refreshCustomList()}
                    className="p-1 rounded hover:bg-[var(--v-surface)] text-[var(--v-muted)] hover:text-[var(--v-text)]"
                    title="Refresh custom visualizers"
                  >
                    <RefreshCw className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftId('');
                      setDraftName('Custom Scene');
                      setDraftDesc('Custom Canvas2D visualizer');
                      setDraftCode(STARTER_CUSTOM_VISUALIZER_CODE);
                      setLayout((p) => ({ ...p, bottomOpen: true, bottomTab: 'code' }));
                    }}
                    className="px-1.5 py-0.5 rounded bg-purple-500/20 border border-purple-400/40 text-purple-200 text-[10px] font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> New
                  </button>
                </div>
              </div>

              {customList.length === 0 ? (
                <div className="p-2.5 rounded-lg virgo-surface border border-dashed border-[var(--v-border)] text-[10.5px] text-[var(--v-muted)] leading-relaxed">
                  Click <strong>New</strong> to write a custom scene or ask any MCP agent via{' '}
                  <code className="text-emerald-300">visualizer.save_custom</code>.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {customList.map((item) => {
                    const refId = `custom:${item.id}`;
                    const active = settings.scene_id === refId;
                    return (
                      <div
                        key={item.id}
                        className={`p-2 rounded-lg border transition-all ${
                          active
                            ? 'bg-purple-500/15 border-purple-400/70'
                            : 'virgo-surface border-[var(--v-border)]/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => patchVisualizer({ scene_id: refId })}
                            className="flex-1 text-left min-w-0"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-[11.5px] truncate">{item.name}</span>
                              <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-purple-500/20 text-purple-200 uppercase">
                                {item.author}
                              </span>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleEditCustom(item.id)}
                            className="p-1 rounded hover:bg-white/10 text-[var(--v-muted)] hover:text-[var(--v-text)]"
                            title="Edit code"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteCustom(item.id, item.name)}
                            className="p-1 rounded hover:bg-rose-500/20 text-[var(--v-muted)] hover:text-rose-300"
                            title="Delete custom visualizer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleCopyAgentPrompt()}
                className="w-full py-1.5 px-2.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                {copiedPrompt ? <Check className="w-3.5 h-3.5" /> : <Bot className="w-3.5 h-3.5" />}
                <span>{copiedPrompt ? 'Copied MCP Agent Prompt!' : 'Copy MCP Agent Visualizer Prompt'}</span>
                {!copiedPrompt && <Copy className="w-3 h-3 opacity-70" />}
              </button>
            </section>

            {/* Per-Template Look, Overlays & Lyrics */}
            <section className="space-y-2.5 pt-2 border-t border-[var(--v-border)]/60">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-muted)]">
                  Template Look & Lyrics
                </h3>
                <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-white/5 text-[var(--v-muted)]">
                  Per-Template
                </span>
              </div>

              <div className="grid grid-cols-5 gap-1.5">
                {Object.values(VISUALIZER_PALETTES).map((pal) => {
                  const active = effectiveSettings.palette === pal.id;
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      title={pal.name}
                      onClick={() => patchSceneConfig({ palette: pal.id })}
                      className={`h-7 rounded-md border transition-transform ${
                        active ? 'border-white scale-105 ring-1 ring-white/50' : 'border-white/15 opacity-80 hover:opacity-100'
                      }`}
                      style={{
                        background: `linear-gradient(135deg, ${pal.primary}, ${pal.secondary}, ${pal.accent})`,
                      }}
                    />
                  );
                })}
              </div>

              <div className="space-y-1.5 text-[11px]">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-[var(--v-muted)]">Project Cover Art</span>
                  <input
                    type="checkbox"
                    checked={effectiveSettings.show_cover_art}
                    onChange={(e) => patchSceneConfig({ show_cover_art: e.target.checked })}
                    className="accent-[var(--v-primary-green)]"
                  />
                </label>
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-[var(--v-muted)]">Show Lyrics</span>
                  <input
                    type="checkbox"
                    checked={effectiveSettings.show_lyrics}
                    onChange={(e) => patchSceneConfig({ show_lyrics: e.target.checked })}
                    className="accent-[var(--v-primary-green)]"
                  />
                </label>

                {effectiveSettings.show_lyrics && (
                  <div className="p-2.5 rounded-lg virgo-surface border border-[var(--v-border)]/70 space-y-2.5">
                    <div className="flex items-center justify-between text-[10px] font-mono">
                      <span className="text-[var(--v-muted)]">Source:</span>
                      <span
                        className={
                          lyricInfo.source === 'vocal_studio'
                            ? 'text-emerald-300'
                            : lyricInfo.source === 'custom'
                            ? 'text-sky-300'
                            : 'text-amber-300'
                        }
                      >
                        {lyricInfo.source === 'vocal_studio'
                          ? `Vocal Studio (${lyricInfo.count} words)`
                          : lyricInfo.source === 'custom'
                          ? `Custom Lyrics (${lyricInfo.count} words)`
                          : 'No vocal lyrics yet'}
                      </span>
                    </div>

                    {/* Word-Synced vs Whole-Line (Non-Synced) Mode Switcher */}
                    <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-black/30 border border-white/10">
                      <button
                        type="button"
                        onClick={() => updateLyricStyle({ syncMode: 'word' })}
                        className={`py-1 rounded text-[10.5px] font-semibold transition-colors ${
                          lyricStyle.syncMode === 'word'
                            ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] shadow-sm'
                            : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                        }`}
                      >
                        Word-Synced
                      </button>
                      <button
                        type="button"
                        onClick={() => updateLyricStyle({ syncMode: 'line' })}
                        className={`py-1 rounded text-[10.5px] font-semibold transition-colors ${
                          lyricStyle.syncMode === 'line'
                            ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] shadow-sm'
                            : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                        }`}
                      >
                        Whole-Line
                      </button>
                    </div>

                    {/* Quick Jump Buttons into Bottom Rack Grids */}
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() => setLayout((p) => ({ ...p, bottomOpen: true, bottomTab: 'fonts' }))}
                        className="py-1 px-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-medium"
                      >
                        Fonts Grid
                      </button>
                      <button
                        type="button"
                        onClick={() => setLayout((p) => ({ ...p, bottomOpen: true, bottomTab: 'animations' }))}
                        className="py-1 px-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-medium"
                      >
                        Animations
                      </button>
                      <button
                        type="button"
                        onClick={() => setLayout((p) => ({ ...p, bottomOpen: true, bottomTab: 'timeline' }))}
                        className="py-1 px-1.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-emerald-200 text-[10px] font-medium"
                      >
                        Timeline
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        {(['bottom', 'center', 'top'] as LyricPositionId[]).map((pos) => (
                          <button
                            key={pos}
                            type="button"
                            onClick={() => updateLyricStyle({ position: pos })}
                            className={`px-2 py-0.5 rounded text-[10px] capitalize border ${
                              lyricStyle.position === pos
                                ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)]'
                                : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)]'
                            }`}
                          >
                            {pos}
                          </button>
                        ))}
                      </div>
                      <label className="flex items-center gap-1 text-[10px] text-[var(--v-muted)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lyricStyle.uppercase}
                          onChange={(e) => updateLyricStyle({ uppercase: e.target.checked })}
                          className="accent-[var(--v-primary-green)]"
                        />
                        <span>CAPS</span>
                      </label>
                    </div>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[10px] text-[var(--v-muted)]">
                        <span>Lyric Size</span>
                        <span className="font-mono">{Math.round(lyricStyle.size * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.6}
                        max={1.8}
                        step={0.05}
                        value={lyricStyle.size}
                        onChange={(e) => updateLyricStyle({ size: Number(e.target.value) })}
                        className="w-full accent-[var(--v-primary-green)]"
                      />
                    </label>

                    <textarea
                      rows={2}
                      value={typeof settings.params?.lyrics_text === 'string' ? settings.params.lyrics_text : ''}
                      onChange={(e) =>
                        patchVisualizer({
                          params: { ...settings.params, lyrics_text: e.target.value },
                        })
                      }
                      placeholder="Override with custom / [00:12.50] LRC lyrics (leave empty for project vocals)…"
                      className="w-full studio-input px-2 py-1 text-[10.5px] resize-none"
                    />
                  </div>
                )}

                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-[var(--v-muted)]">Title / Section HUD</span>
                  <input
                    type="checkbox"
                    checked={effectiveSettings.show_track_hud}
                    onChange={(e) => patchSceneConfig({ show_track_hud: e.target.checked })}
                    className="accent-[var(--v-primary-green)]"
                  />
                </label>
              </div>

              <div className="space-y-2 pt-1">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[10.5px]">
                    <span className="text-[var(--v-muted)]">Bloom Intensity</span>
                    <span className="font-mono">{Math.round(effectiveSettings.bloom_intensity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={effectiveSettings.bloom_intensity}
                    onChange={(e) => patchSceneConfig({ bloom_intensity: Number(e.target.value) })}
                    className="w-full accent-[var(--v-primary-green)]"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[10.5px]">
                    <span className="text-[var(--v-muted)]">Audio / MIDI Reactivity</span>
                    <span className="font-mono">{Math.round(effectiveSettings.reactivity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={2.0}
                    step={0.05}
                    value={effectiveSettings.reactivity}
                    onChange={(e) => patchSceneConfig({ reactivity: Number(e.target.value) })}
                    className="w-full accent-[var(--v-primary-green)]"
                  />
                </label>
              </div>
            </section>

            {/* Export Music Video (MP4) */}
            <section className="space-y-2.5 pt-2 border-t border-[var(--v-border)]/60">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-muted)] flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                Export Music Video (MP4)
              </h3>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={exportRes}
                  onChange={(e) => setExportRes(e.target.value as '720p' | '1080p')}
                  disabled={exporting}
                  className="studio-input py-1 px-2 text-[11px]"
                >
                  <option value="720p">720p HD</option>
                  <option value="1080p">1080p Full HD</option>
                </select>
                <select
                  value={exportFps}
                  onChange={(e) => setExportFps(Number(e.target.value) as 30 | 60)}
                  disabled={exporting}
                  className="studio-input py-1 px-2 text-[11px]"
                >
                  <option value={30}>30 fps</option>
                  <option value={60}>60 fps</option>
                </select>
              </div>

              {exporting ? (
                <div className="space-y-1.5">
                  <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] transition-all"
                      style={{ width: `${exportProgress}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
                    <span className="truncate">{exportStatus}</span>
                    <button
                      type="button"
                      onClick={() => {
                        exportCancelRef.current = true;
                      }}
                      className="text-rose-400 hover:text-rose-300 shrink-0 ml-2"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleExportMp4()}
                  className="w-full virgo-cta-btn py-2 rounded-lg text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>Export {aspectInfo.id} MP4 Video</span>
                </button>
              )}

              {lastExportPath && lastExportsDir && !exporting && (
                <button
                  type="button"
                  onClick={() => void virgoBridge.openExportsFolder(lastExportsDir)}
                  className="w-full studio-btn py-1.5 text-[11px] inline-flex items-center justify-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                  <span>Open Exports Folder</span>
                </button>
              )}
            </section>
          </aside>
        </>
      )}
    </div>
  );
};
