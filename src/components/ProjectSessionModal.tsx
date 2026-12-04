import React, { useEffect, useState } from 'react';
import { Check, Edit3, FolderOpen, Plus, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { useI18n } from '../data/i18n';
import { SnapshotHistoryPanel } from './SnapshotHistoryPanel';

export const ProjectSessionModal: React.FC = () => {
  const {
    project,
    showProjectModal,
    setShowProjectModal,
    createProject,
    loadProject,
    listSavedProjects,
    commitProject,
    saveProject,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      showProjectModal: s.showProjectModal,
      setShowProjectModal: s.setShowProjectModal,
      createProject: s.createProject,
      loadProject: s.loadProject,
      listSavedProjects: s.listSavedProjects,
      commitProject: s.commitProject,
      saveProject: s.saveProject,
      notify: s.notify,
    }))
  );
  const { lang, t } = useI18n();
  const tr = lang === 'tr';

  // Edit Current Session state
  const [curName, setCurName] = useState('');
  const [curGenre, setCurGenre] = useState('');
  const [curBpm, setCurBpm] = useState(115);
  const [curKey, setCurKey] = useState('C');
  const [curScale, setCurScale] = useState('minor');
  const [curNotes, setCurNotes] = useState('');
  const [curTimeSigNum, setCurTimeSigNum] = useState(4);
  const [curTimeSigDen, setCurTimeSigDen] = useState(4);
  const [curLengthBars, setCurLengthBars] = useState(16);

  // Create New Session state (initialized from Settings → New Session Defaults)
  const [name, setName] = useState('Untitled Session');
  const [styleTag, setStyleTag] = useState('Custom');
  const [bpm, setBpm] = useState(() => {
    try {
      const v = Number(localStorage.getItem('virgo_default_bpm') || '120');
      return Number.isFinite(v) && v >= 40 && v <= 240 ? v : 120;
    } catch {
      return 120;
    }
  });
  const [key, setKey] = useState(() => {
    try {
      return localStorage.getItem('virgo_default_key') || 'C';
    } catch {
      return 'C';
    }
  });
  const [scale, setScale] = useState(() => {
    try {
      return localStorage.getItem('virgo_default_scale') || 'minor';
    } catch {
      return 'minor';
    }
  });
  const [blankCanvas, setBlankCanvas] = useState(() => {
    try {
      return localStorage.getItem('virgo_default_blank_canvas') === 'on';
    } catch {
      return false;
    }
  });
  const [saved, setSaved] = useState<any[]>([]);

  useEffect(() => {
    if (!showProjectModal) return;
    listSavedProjects().then(setSaved).catch(() => setSaved([]));
    // Sync latest New Session Defaults from Settings whenever modal opens
    try {
      const defBpm = Number(localStorage.getItem('virgo_default_bpm') || '120');
      if (Number.isFinite(defBpm) && defBpm >= 40 && defBpm <= 240) setBpm(defBpm);
      setKey(localStorage.getItem('virgo_default_key') || 'C');
      setScale(localStorage.getItem('virgo_default_scale') || 'minor');
      setBlankCanvas(localStorage.getItem('virgo_default_blank_canvas') === 'on');
    } catch {
      // ignore
    }
    if (project) {
      setCurName(project.name || '');
      setCurGenre(project.genre || '');
      setCurBpm(Math.round(project.transport.bpm || 115));
      setCurKey(project.transport.key || 'C');
      setCurScale(project.transport.scale || 'minor');
      setCurNotes(project.notes || '');
      setCurTimeSigNum(project.transport.time_signature_num || 4);
      setCurTimeSigDen(project.transport.time_signature_den || 4);
      setCurLengthBars(project.transport.song_length_bars || 16);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowProjectModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showProjectModal, project?.id]);

  if (!showProjectModal) return null;

  const handleSaveCurrentDetails = async () => {
    if (!project) return;
    const trimmed = curName.trim() || 'Untitled Session';
    const next = structuredClone(project);
    next.name = trimmed;
    next.genre = curGenre.trim() || 'Custom';
    next.notes = curNotes;
    next.transport.bpm = Math.max(20, Math.min(300, Number(curBpm) || 120));
    next.transport.key = curKey;
    next.transport.scale = curScale;
    next.transport.time_signature_num = Math.max(1, Math.min(16, Number(curTimeSigNum) || 4));
    next.transport.time_signature_den = [2, 4, 8, 16].includes(curTimeSigDen) ? curTimeSigDen : 4;
    next.transport.song_length_bars = Math.max(1, Math.min(256, Number(curLengthBars) || 16));
    await commitProject(next, `Updated session details for '${trimmed}'`, true);
    await saveProject();
    listSavedProjects().then(setSaved).catch(() => {});
    notify(`Saved session details: "${trimmed}"`, 'ui');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 virgo-modal-backdrop"
      onClick={() => setShowProjectModal(false)}
    >
      <div
        className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl virgo-modal-enter"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="virgo-accent-bar" />
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between shrink-0">
          <span className="text-sm font-semibold text-white">{t('sess_title')}</span>
          <button onClick={() => setShowProjectModal(false)} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {/* Edit Current Session Details */}
          {project && (
            <div className="virgo-bg border border-cyan-500/40 rounded p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-cyan-300 flex items-center gap-1.5">
                  <Edit3 className="w-3.5 h-3.5" /> {t('sess_current')}
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  {tr ? 'Değişiklikler anında uygulanır ve diske kaydedilir' : 'Changes apply immediately & save to disk'}
                </span>
              </div>

              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-5">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Oturum Adı' : 'Session Name'}</div>
                  <input
                    value={curName}
                    onChange={(e) => setCurName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveCurrentDetails();
                    }}
                    className="studio-input w-full"
                    placeholder={tr ? 'Şarkı / oturum başlığı girin...' : 'Enter song / session title...'}
                  />
                </div>
                <div className="col-span-3">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Tür / Hava' : 'Genre / Vibe'}</div>
                  <input
                    value={curGenre}
                    onChange={(e) => setCurGenre(e.target.value)}
                    className="studio-input w-full"
                    placeholder={tr ? 'Örn. Chill, Pop, Rock...' : 'e.g. Chill, Gothic, Pop...'}
                  />
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">BPM</div>
                  <input
                    type="number"
                    min={20}
                    max={300}
                    value={curBpm}
                    onChange={(e) => setCurBpm(Number(e.target.value))}
                    className="studio-input w-full font-mono"
                  />
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Uzunluk (Ölçü)' : 'Length (Bars)'}</div>
                  <input
                    type="number"
                    min={1}
                    max={256}
                    value={curLengthBars}
                    onChange={(e) => setCurLengthBars(Number(e.target.value))}
                    className="studio-input w-full font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-12 gap-2.5 items-end">
                <div className="col-span-2">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Ton' : 'Key'}</div>
                  <select value={curKey} onChange={(e) => setCurKey(e.target.value)} className="studio-input w-full">
                    {NOTE_NAMES.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                </div>
                <div className="col-span-3">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Gam' : 'Scale'}</div>
                  <select value={curScale} onChange={(e) => setCurScale(e.target.value)} className="studio-input w-full">
                    {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Ölçü Birimi' : 'Time Sig'}</div>
                  <select
                    value={`${curTimeSigNum}/${curTimeSigDen}`}
                    onChange={(e) => {
                      const [num, den] = e.target.value.split('/').map(Number);
                      setCurTimeSigNum(num || 4);
                      setCurTimeSigDen(den || 4);
                    }}
                    className="studio-input w-full font-mono"
                  >
                    <option value="4/4">4/4</option>
                    <option value="3/4">3/4</option>
                    <option value="6/8">6/8</option>
                    <option value="5/4">5/4</option>
                    <option value="7/8">7/8</option>
                  </select>
                </div>
                <div className="col-span-5">
                  <button
                    onClick={handleSaveCurrentDetails}
                    className="w-full py-1.5 rounded font-bold text-xs bg-gradient-to-r from-cyan-400 to-emerald-400 text-black hover:brightness-110 flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" /> {t('sess_save_details')}
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Oturum Notları / Söz Defteri' : 'Session Notes / Lyrics Scratchpad'}</div>
                <textarea
                  rows={2}
                  value={curNotes}
                  onChange={(e) => setCurNotes(e.target.value)}
                  className="studio-input w-full text-xs resize-none"
                  placeholder={tr ? 'Şarkı sözleri, vokal fikirleri veya miks notları yazın...' : 'Jot down lyrics, vocal ideas, or mix notes for this session...'}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
          {/* Open-Ended Custom Session Creator */}
          <div className="space-y-3 virgo-bg border border-[var(--v-border)] rounded p-3">
            <div className="font-semibold text-[var(--v-primary-green)]">{t('sess_create')}</div>
            <div>
              <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Şarkı Başlığı' : 'Song Title'}</div>
              <input value={name} onChange={(e) => setName(e.target.value)} className="studio-input w-full" />
            </div>
            <div>
              <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Stil / Hava Etiketi (istediğini yaz!)' : 'Style / Vibe Label (type anything!)'}</div>
              <input
                value={styleTag}
                onChange={(e) => setStyleTag(e.target.value)}
                placeholder={tr ? 'Örn. Dream Pop, Jazz, Trap, Akustik...' : 'e.g. Dream Pop, Jazz, Trap, Acoustic, Orchestral, Custom...'}
                className="studio-input w-full"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <div className="text-[10px] text-[var(--v-muted)] mb-1">BPM</div>
                <input type="number" min={40} max={240} value={bpm} onChange={(e) => setBpm(Number(e.target.value))} className="studio-input w-full" />
              </div>
              <div>
                <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Ton' : 'Key'}</div>
                <select value={key} onChange={(e) => setKey(e.target.value)} className="studio-input w-full">
                  {NOTE_NAMES.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </div>
              <div>
                <div className="text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Gam' : 'Scale'}</div>
                <select value={scale} onChange={(e) => setScale(e.target.value)} className="studio-input w-full">
                  {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={blankCanvas}
                onChange={(e) => setBlankCanvas(e.target.checked)}
              />
              <span>{t('sess_blank_canvas')}</span>
            </label>

            <button
              onClick={async () => {
                try {
                  await createProject(
                    name.trim() || 'Untitled Session',
                    styleTag.trim() || 'Custom',
                    Math.max(40, Math.min(240, Number(bpm) || 115)),
                    key,
                    scale,
                    !blankCanvas
                  );
                  setShowProjectModal(false);
                } catch {
                  // error toast already displayed by store; keep modal open
                }
              }}
              className="w-full py-2 rounded font-bold text-xs bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" /> {t('sess_create_btn')}
            </button>
          </div>

          {/* Saved Projects List */}
          <div className="space-y-2 virgo-bg border border-[var(--v-border)] rounded p-3 flex flex-col">
            <div className="font-semibold text-[var(--v-primary-yellow)]">{t('sess_saved')} (`projects/`)</div>
            <div className="flex-1 overflow-y-auto space-y-1.5 max-h-64">
              {saved.length === 0 && (
                <div className="text-[var(--v-muted)] py-8 text-center">
                  {tr ? 'Henüz kayıtlı proje yok. Kaydet (Ctrl+S) ile oturumu saklayın.' : 'No saved projects yet. Hit Save (Ctrl+S) to store a session.'}
                </div>
              )}
              {saved.map((p) => (
                <button
                  key={p.file_path}
                  onClick={async () => {
                    await loadProject(p.file_path);
                    setShowProjectModal(false);
                  }}
                  className="w-full text-left p-2 rounded virgo-surface hover:bg-[var(--v-elevated)] border border-[var(--v-border)] flex items-center justify-between"
                >
                  <div>
                    <div className="font-semibold text-slate-100">{p.name}</div>
                    <div className="text-[10px] font-mono text-[var(--v-muted)]">
                      {p.genre} · {p.bpm} BPM · {p.key} {p.scale}
                    </div>
                  </div>
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                </button>
              ))}
            </div>
          </div>
          </div>

          {/* SQLite WAL Snapshot History (undoable version rollback) */}
          <SnapshotHistoryPanel visible={showProjectModal} />
        </div>
      </div>
    </div>
  );
};
