import React, { useEffect, useState } from 'react';
import {
  Cpu,
  ExternalLink,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import {
  PluginHostStats,
  PluginParamInfo,
  ScannedPluginInfo,
  virgoBridge,
} from '../ipc/virgoBridge';
import { useAutomateParamMenu } from './AutomateParamMenu';

interface PluginRackPanelProps {
  trackId: string;
}

export const PluginRackPanel: React.FC<PluginRackPanelProps> = ({ trackId }) => {
  const project = useDawStore((s) => s.project);
  const notify = useDawStore((s) => s.notify);
  const track = project?.tracks.find((t) => t.id === trackId) || null;

  const [registry, setRegistry] = useState<ScannedPluginInfo[]>([]);
  const [stats, setStats] = useState<PluginHostStats | null>(null);
  const [scanning, setScanning] = useState(false);
  const [selectedPluginKey, setSelectedPluginKey] = useState<string>('');
  const [expandedSlotId, setExpandedSlotId] = useState<string | null>(null);
  const [slotParams, setSlotParams] = useState<Record<string, PluginParamInfo[]>>({});
  const [paramSearch, setParamSearch] = useState('');
  const { openAutomateMenu, automateMenuPortal } = useAutomateParamMenu();

  const refresh = async () => {
    if (!virgoBridge.isDesktop()) return;
    try {
      const res = await virgoBridge.pluginsList();
      setRegistry(res.plugins || []);
      setStats(res.stats || null);
      if (res.plugins?.length > 0 && !selectedPluginKey) {
        const first = res.plugins[0];
        setSelectedPluginKey(`${first.format}|${first.path}|${first.id}`);
      }
    } catch {
      // ignore outside desktop runtime
    }
  };

  useEffect(() => {
    void refresh();
  }, [trackId]);

  if (!track) return null;

  const slots: Array<{
    id: string;
    format: string;
    plugin_id: string;
    name: string;
    vendor: string;
    enabled: boolean;
    bypass: boolean;
    state_blob_sha256?: string | null;
  }> = (track as any).plugin_slots || [];

  const handleScan = async () => {
    setScanning(true);
    try {
      const res = await virgoBridge.pluginsScan();
      const found = res.plugins || [];
      setRegistry(found);
      setStats(res.stats || null);
      if (found.length > 0) {
        const first = found[0];
        setSelectedPluginKey((cur) => cur || `${first.format}|${first.path}|${first.id}`);
      }
      notify(
        `Scanned ${found.length} 64-bit CLAP/VST3 plugin(s) (${res.stats.quarantined_count} quarantined)`,
        'ui'
      );
    } catch (err: any) {
      notify(`Plugin scan error: ${err?.message || err}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleAddPlugin = async () => {
    const match = registry.find((p) => `${p.format}|${p.path}|${p.id}` === selectedPluginKey);
    if (!match) return;
    try {
      const res = await virgoBridge.pluginsLoadSlot({
        track_id: track.id,
        format: match.format,
        path: match.path,
        plugin_id: match.id,
        name: match.name,
        vendor: match.vendor,
      });
      if (res.ok) {
        setSlotParams((prev) => ({ ...prev, [res.slot_id]: res.params || [] }));
        setExpandedSlotId(res.slot_id);
        notify(`Loaded isolated ${match.format.toUpperCase()} '${match.name}' (PDC ${res.latency_samples} smp)`, 'ui');
        void refresh();
      }
    } catch (err: any) {
      notify(`Failed loading plugin: ${err?.message || err}`, 'error');
    }
  };

  const handleToggleExpand = async (slotId: string) => {
    if (expandedSlotId === slotId) {
      setExpandedSlotId(null);
      return;
    }
    setExpandedSlotId(slotId);
    if (!slotParams[slotId]) {
      try {
        const ps = await virgoBridge.pluginsGetParams(slotId);
        setSlotParams((prev) => ({ ...prev, [slotId]: ps || [] }));
      } catch {
        // slot may not be instantiated yet
      }
    }
  };

  const handleParamChange = (slotId: string, paramId: number, val: number) => {
    setSlotParams((prev) => ({
      ...prev,
      [slotId]: (prev[slotId] || []).map((p) => (p.id === paramId ? { ...p, value: val } : p)),
    }));
    void virgoBridge.pluginsSetParam(slotId, paramId, val).catch(() => {});
  };

  return (
    <div className="space-y-2.5 pt-2 border-t border-[var(--v-border)]">
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Isolated CLAP / VST3 Rack</span>
        </div>
        <button
          onClick={() => void handleScan()}
          disabled={scanning}
          className="studio-btn py-0.5 px-2 text-[10px]"
          title="Scan C:\Program Files\Common Files\CLAP and VST3 out-of-process with 24h crash quarantine"
        >
          <RefreshCw className={`w-3 h-3 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Scanning...' : 'Scan'}
        </button>
      </div>

      {/* Host isolation & recovery telemetry */}
      {stats && (
        <div className="flex items-center justify-between gap-2 bg-[#0b0e16] border border-[var(--v-border-soft)] rounded px-2 py-1 text-[9.5px] font-mono text-slate-300">
          <span className="flex items-center gap-1">
            <Cpu className="w-3 h-3 text-emerald-400" />
            {stats.active_workers} worker(s) · {stats.total_crashes_recovered} recovered
          </span>
          <select
            value={stats.isolation_mode}
            onChange={(e) => {
              const mode = e.target.value as 'by_binary' | 'by_vendor' | 'per_instance';
              void virgoBridge.pluginsSetIsolation(mode).then(setStats).catch(() => {});
            }}
            className="bg-transparent text-[9.5px] text-amber-300 focus:outline-none cursor-pointer"
            title="Plugin process isolation grouping"
          >
            <option value="by_binary" style={{ background: '#111622' }}>Isolate: By Binary</option>
            <option value="by_vendor" style={{ background: '#111622' }}>Isolate: By Vendor</option>
            <option value="per_instance" style={{ background: '#111622' }}>Isolate: Per Instance</option>
          </select>
        </div>
      )}

      {/* Plugin selector + Insert button */}
      <div className="flex gap-1.5">
        <select
          value={selectedPluginKey}
          onChange={(e) => setSelectedPluginKey(e.target.value)}
          className="studio-input flex-1 py-1 text-[10.5px]"
        >
          {registry.length === 0 && <option value="">Click Scan to discover CLAP / VST3 plugins</option>}
          {registry.map((p) => {
            const key = `${p.format}|${p.path}|${p.id}`;
            return (
              <option key={key} value={key}>
                [{p.format.toUpperCase()}] {p.name} — {p.vendor}
              </option>
            );
          })}
        </select>
        <button
          onClick={() => void handleAddPlugin()}
          disabled={!selectedPluginKey}
          className="studio-btn py-1 px-2 text-[10.5px] border-emerald-400/50 text-emerald-200"
        >
          <Plus className="w-3 h-3" /> Add
        </button>
      </div>

      {/* Loaded plugin slots */}
      {slots.length > 0 && (
        <div className="space-y-1.5">
          {slots.map((slot) => {
            const expanded = expandedSlotId === slot.id;
            const params = slotParams[slot.id] || [];
            return (
              <div
                key={slot.id}
                className="bg-[#0d111b] border border-emerald-500/30 rounded p-2 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-white truncate">
                      <span className="text-[9px] font-mono uppercase px-1 py-0.5 rounded bg-emerald-500/20 text-emerald-300 mr-1.5">
                        {slot.format}
                      </span>
                      {slot.name}
                    </div>
                    {slot.state_blob_sha256 && (
                      <div className="text-[9px] font-mono text-slate-400 truncate">
                        blob: {slot.state_blob_sha256.slice(0, 12)}...
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => void handleToggleExpand(slot.id)}
                      className="studio-btn p-1"
                      title="Edit exposed plugin parameters"
                    >
                      <Sliders className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() =>
                        void virgoBridge
                          .pluginsSaveState(track.id, slot.id)
                          .then((r) => notify(`Saved preset blob ${r.sha256.slice(0, 10)}...`, 'ui'))
                          .catch((e) => notify(`Save preset failed: ${e}`, 'error'))
                      }
                      className="studio-btn p-1"
                      title="Save plugin binary preset to assets/blobs/<sha256>.bin"
                    >
                      <Save className="w-3 h-3 text-amber-300" />
                    </button>
                    <button
                      onClick={() =>
                        void virgoBridge
                          .pluginsOpenEditor(slot.id, `${track.name} — ${slot.name}`)
                          .catch((e) => notify(`Editor unavailable: ${e}`, 'error'))
                      }
                      className="studio-btn p-1"
                      title="Open native Win32 floating plugin UI"
                    >
                      <ExternalLink className="w-3 h-3 text-sky-300" />
                    </button>
                    <button
                      onClick={() =>
                        void virgoBridge
                          .pluginsRemoveSlot(track.id, slot.id)
                          .then(() => notify(`Removed plugin '${slot.name}'`, 'ui'))
                          .catch((err) => notify(`Failed to remove plugin: ${err?.message || err}`, 'error'))
                      }
                      className="studio-btn p-1 text-rose-300"
                      title="Unload plugin slot"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {expanded && params.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-[var(--v-border-soft)]">
                    {params.length > 10 && (
                      <input
                        value={paramSearch}
                        onChange={(e) => setParamSearch(e.target.value)}
                        placeholder={`Filter ${params.length} parameters…`}
                        className="studio-input w-full py-0.5 text-[10px]"
                      />
                    )}
                    <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                      {params
                        .filter(
                          (p) =>
                            !paramSearch.trim() ||
                            p.name.toLowerCase().includes(paramSearch.trim().toLowerCase())
                        )
                        .map((p) => (
                          <div
                            key={p.id}
                            onContextMenu={(e) =>
                              openAutomateMenu(e, {
                                trackId: track.id,
                                target: `plugin:${slot.id}:${p.id}`,
                                label: `${slot.name} · ${p.name}`,
                                seedValue: Math.max(0, Math.min(1, (p.value - p.min) / Math.max(1e-6, p.max - p.min))),
                              })
                            }
                            title="Right-click to automate plugin parameter"
                          >
                            <div className="flex justify-between text-[9.5px] text-slate-300">
                              <span className="truncate">{p.name}</span>
                              <span className="font-mono text-emerald-300">
                                {p.value.toFixed(2)} {p.unit}
                              </span>
                            </div>
                            <input
                              type="range"
                              min={p.min}
                              max={p.max}
                              step={(p.max - p.min) / 200 || 0.01}
                              value={p.value}
                              onChange={(e) => handleParamChange(slot.id, p.id, Number(e.target.value))}
                              className="w-full h-1"
                            />
                          </div>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {automateMenuPortal}
    </div>
  );
};
