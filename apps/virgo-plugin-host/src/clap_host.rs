//! Real 64-bit CLAP plugin scanner and host built on `clack-host 0.2` and `clack-extensions 0.2`.

use crate::editor_win32::{FloatingEditorWindow, close_floating_window, open_floating_window};
use clack_extensions::audio_ports::{
    AudioPortInfoBuffer, AudioPortRescanFlags, HostAudioPorts, HostAudioPortsImpl,
    PluginAudioPorts,
};
use clack_extensions::gui::{
    GuiApiType, GuiConfiguration, GuiSize, HostGui, HostGuiImpl, PluginGui, Window,
};
use clack_extensions::latency::{HostLatency, HostLatencyImpl, PluginLatency};
use clack_extensions::log::{HostLog, HostLogImpl, LogSeverity};
use clack_extensions::params::{
    HostParams, HostParamsImplMainThread, HostParamsImplShared, ParamClearFlags, ParamInfoBuffer,
    ParamInfoFlags, ParamRescanFlags, PluginParams,
};
use clack_extensions::state::{HostState, HostStateImpl, PluginState};
use clack_host::events::EventFlags;
use clack_host::events::event_types::{MidiEvent, ParamValueEvent, TransportEvent, TransportFlags};
use clack_host::prelude::*;
use clack_host::utils::{BeatTime, SecondsTime};
use std::cell::{Cell, OnceCell};
use std::ffi::CString;
use std::io::Cursor;
use std::path::Path;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use virgo_ipc::{
    ParamChangeEvent, PluginFormat, PluginMidiEvent, PluginParamInfo, ScannedPluginInfo,
    ShmAudioBuffer,
};

const MAX_QUERIED_PARAMS: u32 = 128;

/// Scan a `.clap` bundle/library via `PluginEntry::load` and read all `PluginFactory` descriptors.
pub fn scan_clap_bundle(path: &Path) -> Result<Vec<ScannedPluginInfo>, String> {
    #[allow(unsafe_code)]
    // SAFETY: Loading an external 64-bit CLAP dynamic library occurs strictly inside this
    // isolated out-of-process worker (`virgo-plugin-host.exe`), never inside the DAW process.
    let entry = unsafe { PluginEntry::load(path) }
        .map_err(|e| format!("Failed to load CLAP entry '{}': {e}", path.display()))?;

    let factory = entry
        .get_plugin_factory()
        .ok_or_else(|| format!("CLAP entry '{}' exposes no PluginFactory", path.display()))?;

    let path_str = path.to_string_lossy().to_string();
    let mut results = Vec::new();

    for descriptor in factory.plugin_descriptors() {
        let Some(id_cstr) = descriptor.id() else {
            continue;
        };
        let id = id_cstr.to_string_lossy().trim().to_string();
        if id.is_empty() {
            continue;
        }
        let name = descriptor
            .name()
            .map(|s| s.to_string_lossy().trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| id.clone());
        let vendor = descriptor
            .vendor()
            .map(|s| s.to_string_lossy().trim().to_string())
            .unwrap_or_default();
        let version = descriptor
            .version()
            .map(|s| s.to_string_lossy().trim().to_string())
            .unwrap_or_default();
        let description = descriptor
            .description()
            .map(|s| s.to_string_lossy().trim().to_string())
            .unwrap_or_default();
        let features: Vec<String> = descriptor
            .features()
            .map(|f| f.to_string_lossy().to_string())
            .collect();
        let is_instrument = features.iter().any(|f| {
            let lower = f.to_ascii_lowercase();
            lower == "instrument"
                || lower == "synthesizer"
                || lower == "sampler"
                || lower == "drum-machine"
        });

        results.push(ScannedPluginInfo {
            id,
            name,
            vendor,
            version,
            format: PluginFormat::Clap,
            path: path_str.clone(),
            is_instrument,
            has_gui: true,
            features,
            description,
        });
    }

    Ok(results)
}

#[derive(Default)]
struct VirgoClapShared {
    restart_requested: AtomicBool,
    process_requested: AtomicBool,
    callback_requested: AtomicBool,
    flush_requested: AtomicBool,
    params_ext: OnceLock<Option<PluginParams>>,
    state_ext: OnceLock<Option<PluginState>>,
    latency_ext: OnceLock<Option<PluginLatency>>,
    gui_ext: OnceLock<Option<PluginGui>>,
    audio_ports_ext: OnceLock<Option<PluginAudioPorts>>,
}

impl<'a> SharedHandler<'a> for VirgoClapShared {
    fn initializing(&self, instance: InitializingPluginHandle<'a>) {
        let _ = self.params_ext.set(instance.get_extension());
        let _ = self.state_ext.set(instance.get_extension());
        let _ = self.latency_ext.set(instance.get_extension());
        let _ = self.gui_ext.set(instance.get_extension());
        let _ = self.audio_ports_ext.set(instance.get_extension());
    }

    fn request_restart(&self) {
        self.restart_requested.store(true, Ordering::Release);
    }

    fn request_process(&self) {
        self.process_requested.store(true, Ordering::Release);
    }

    fn request_callback(&self) {
        self.callback_requested.store(true, Ordering::Release);
    }
}

impl HostLogImpl for VirgoClapShared {
    fn log(&self, _severity: LogSeverity, _message: &str) {}
}

impl HostParamsImplShared for VirgoClapShared {
    fn request_flush(&self) {
        self.flush_requested.store(true, Ordering::Release);
    }
}

impl HostGuiImpl for VirgoClapShared {
    fn resize_hints_changed(&self) {}

    fn request_resize(&self, _new_size: GuiSize) -> Result<(), HostError> {
        Ok(())
    }

    fn request_show(&self) -> Result<(), HostError> {
        Ok(())
    }

    fn request_hide(&self) -> Result<(), HostError> {
        Ok(())
    }

    fn closed(&self, _was_destroyed: bool) {}
}

struct VirgoClapMainThread<'a> {
    _shared: &'a VirgoClapShared,
    instance: OnceCell<InitializedPluginHandle<'a>>,
    state_dirty: Cell<bool>,
    latency_changed: Cell<bool>,
    params_rescan_needed: Cell<bool>,
}

impl<'a> MainThreadHandler<'a> for VirgoClapMainThread<'a> {
    fn initialized(&self, instance: InitializedPluginHandle<'a>) {
        let _ = self.instance.set(instance);
    }
}

impl HostLatencyImpl for VirgoClapMainThread<'_> {
    fn changed(&self) {
        self.latency_changed.set(true);
    }
}

impl HostStateImpl for VirgoClapMainThread<'_> {
    fn mark_dirty(&self) {
        self.state_dirty.set(true);
    }
}

impl HostParamsImplMainThread for VirgoClapMainThread<'_> {
    fn rescan(&self, _flags: ParamRescanFlags) {
        self.params_rescan_needed.set(true);
    }

    fn clear(&self, _param_id: ClapId, _flags: ParamClearFlags) {}
}

impl HostAudioPortsImpl for VirgoClapMainThread<'_> {
    fn is_rescan_flag_supported(&self, _flag: AudioPortRescanFlags) -> bool {
        false
    }

    fn rescan(&self, _flags: AudioPortRescanFlags) {}
}

struct VirgoClapHost;

impl HostHandlers for VirgoClapHost {
    type Shared<'a> = VirgoClapShared;
    type MainThread<'a> = VirgoClapMainThread<'a>;
    type AudioProcessor<'a> = ();

    fn declare_extensions(builder: &mut HostExtensions<Self>, _shared: &Self::Shared<'_>) {
        builder
            .register::<HostLog>()
            .register::<HostLatency>()
            .register::<HostState>()
            .register::<HostParams>()
            .register::<HostGui>()
            .register::<HostAudioPorts>();
    }
}

/// Active 64-bit CLAP plugin instance hosted out-of-process.
pub struct ClapInstance {
    _entry: PluginEntry,
    instance: PluginInstance<VirgoClapHost>,
    processor: Option<PluginAudioProcessor<VirgoClapHost>>,
    input_ports: AudioPorts,
    output_ports: AudioPorts,
    input_events: EventBuffer,
    output_events: EventBuffer,
    pending_params: Vec<(u32, f64)>,
    sample_rate: f64,
    steady_time: u64,
    input_port_count: u32,
    output_port_count: u32,
    editor: Option<FloatingEditorWindow>,
    gui_created: bool,
}

impl ClapInstance {
    pub fn new(
        path: &Path,
        plugin_id: &str,
        sample_rate: f64,
        max_frames: u32,
    ) -> Result<Self, String> {
        #[allow(unsafe_code)]
        // SAFETY: Loading external CLAP binary strictly inside the isolated worker process.
        let entry = unsafe { PluginEntry::load(path) }
            .map_err(|e| format!("Failed to load CLAP entry '{}': {e}", path.display()))?;

        let plugin_id_c = CString::new(plugin_id)
            .map_err(|e| format!("Invalid CLAP plugin_id '{plugin_id}': {e}"))?;

        let host_info = HostInfo::new(
            "Virgo Studio",
            "Virgo Audio",
            "https://github.com/aikayaest/Project-Virgo-Studio",
            "2.0.0",
        )
        .map_err(|e| format!("Failed to construct CLAP HostInfo: {e}"))?;

        let mut instance = PluginInstance::<VirgoClapHost>::new(
            |_| VirgoClapShared::default(),
            |shared| VirgoClapMainThread {
                _shared: shared,
                instance: OnceCell::new(),
                state_dirty: Cell::new(false),
                latency_changed: Cell::new(false),
                params_rescan_needed: Cell::new(false),
            },
            &entry,
            &plugin_id_c,
            &host_info,
        )
        .map_err(|e| format!("CLAP instantiate '{plugin_id}' failed: {e}"))?;

        let (input_port_count, output_port_count) = {
            let ports_ext = instance
                .access_shared_handler(|s| s.audio_ports_ext.get().copied().flatten());
            let handle = instance.plugin_handle();
            if let Some(ext) = ports_ext {
                let in_c = ext.count(&handle, true);
                let out_c = ext.count(&handle, false);
                let mut info_buf = AudioPortInfoBuffer::new();
                for idx in 0..in_c.min(2) {
                    let _ = ext.get(&handle, idx, true, &mut info_buf);
                }
                for idx in 0..out_c.min(2) {
                    let _ = ext.get(&handle, idx, false, &mut info_buf);
                }
                (in_c, out_c)
            } else {
                (1, 1)
            }
        };

        let sr = if sample_rate.is_finite() && sample_rate >= 8_000.0 {
            sample_rate
        } else {
            48_000.0
        };
        let max_f = max_frames.clamp(1, 16_384);
        let cfg = PluginAudioConfiguration {
            sample_rate: sr,
            min_frames_count: 1,
            max_frames_count: max_f,
        };

        let stopped = instance
            .activate(|_, _| (), cfg)
            .map_err(|e| format!("CLAP activate '{plugin_id}' failed: {e}"))?;
        let mut proc = PluginAudioProcessor::from(stopped);
        let _ = proc.ensure_processing_started();

        Ok(Self {
            _entry: entry,
            instance,
            processor: Some(proc),
            input_ports: AudioPorts::with_capacity(4, 2),
            output_ports: AudioPorts::with_capacity(2, 1),
            input_events: EventBuffer::with_capacity(256),
            output_events: EventBuffer::with_capacity(128),
            pending_params: Vec::new(),
            sample_rate: sr,
            steady_time: 0,
            input_port_count,
            output_port_count,
            editor: None,
            gui_created: false,
        })
    }

    #[must_use]
    pub fn has_gui(&self) -> bool {
        self.instance
            .access_shared_handler(|s| s.gui_ext.get().copied().flatten().is_some())
    }

    pub fn latency_samples(&mut self) -> u32 {
        let ext = self
            .instance
            .access_shared_handler(|s| s.latency_ext.get().copied().flatten());
        if let Some(latency) = ext {
            let handle = self.instance.plugin_handle();
            latency.get(&handle)
        } else {
            0
        }
    }

    pub fn get_params(&mut self) -> Vec<PluginParamInfo> {
        let ext = self
            .instance
            .access_shared_handler(|s| s.params_ext.get().copied().flatten());
        let Some(params) = ext else {
            return Vec::new();
        };

        let handle = self.instance.plugin_handle();
        let total = params.count(&handle).min(MAX_QUERIED_PARAMS);
        let mut out = Vec::with_capacity(total as usize);
        let mut info_buf = ParamInfoBuffer::new();

        for idx in 0..total {
            let Some(info) = params.get_info(&handle, idx, &mut info_buf) else {
                continue;
            };
            if info.flags.contains(ParamInfoFlags::IS_HIDDEN) {
                continue;
            }
            let value = params.get_value(&handle, info.id).unwrap_or(info.default_value);
            let name = String::from_utf8_lossy(info.name).trim().to_string();
            out.push(PluginParamInfo {
                id: info.id.get(),
                name: if name.is_empty() {
                    format!("Param {}", info.id.get())
                } else {
                    name
                },
                min: info.min_value,
                max: info.max_value,
                default_value: info.default_value,
                value,
                unit: String::new(),
                automatable: info.flags.contains(ParamInfoFlags::IS_AUTOMATABLE),
            });
        }
        out
    }

    pub fn set_param(&mut self, param_id: u32, value: f64) -> Result<(), String> {
        if !value.is_finite() {
            return Err("Parameter value must be finite".to_string());
        }
        let Some(clap_id) = ClapId::from_raw(param_id) else {
            return Err(format!("Invalid CLAP param_id {param_id}"));
        };
        self.pending_params.push((param_id, value));

        let params_ext = self
            .instance
            .access_shared_handler(|s| s.params_ext.get().copied().flatten());
        if let (Some(ext), Some(proc)) = (params_ext, self.processor.as_mut()) {
            self.input_events.clear();
            self.output_events.clear();
            self.input_events
                .push(&ParamValueEvent::new(0, clap_id, Pckn::match_all(), value));
            let in_ev = self.input_events.as_input();
            let mut out_ev = self.output_events.as_output();
            let mut audio_handle = proc.plugin_handle();
            ext.flush_active(&mut audio_handle, &in_ev, &mut out_ev);
        }
        Ok(())
    }

    pub fn save_state(&mut self) -> Result<Vec<u8>, String> {
        let state_ext = self
            .instance
            .access_shared_handler(|s| s.state_ext.get().copied().flatten())
            .ok_or_else(|| "CLAP plugin does not expose state extension".to_string())?;
        let handle = self.instance.plugin_handle();
        let mut bytes = Vec::new();
        state_ext
            .save(&handle, &mut bytes)
            .map_err(|e| format!("CLAP state save failed: {e}"))?;
        Ok(bytes)
    }

    pub fn load_state(&mut self, state_bytes: &[u8]) -> Result<(), String> {
        let state_ext = self
            .instance
            .access_shared_handler(|s| s.state_ext.get().copied().flatten())
            .ok_or_else(|| "CLAP plugin does not expose state extension".to_string())?;
        let handle = self.instance.plugin_handle();
        let mut cursor = Cursor::new(state_bytes);
        state_ext
            .load(&handle, &mut cursor)
            .map_err(|e| format!("CLAP state load failed: {e}"))?;
        Ok(())
    }

    pub fn process_block(
        &mut self,
        shm: &mut ShmAudioBuffer,
        sample_pos: u64,
        bpm: f64,
        is_playing: bool,
        midi_events: &[PluginMidiEvent],
        param_changes: &[ParamChangeEvent],
    ) -> Result<u32, String> {
        if self
            .instance
            .access_shared_handler(|s| s.callback_requested.swap(false, Ordering::AcqRel))
        {
            self.instance.call_on_main_thread_callback();
        }

        let proc = self
            .processor
            .as_mut()
            .ok_or_else(|| "CLAP audio processor is not active".to_string())?;
        let started = proc
            .ensure_processing_started()
            .map_err(|e| format!("CLAP start_processing failed: {e}"))?;

        self.input_events.clear();
        self.output_events.clear();

        for (pid, val) in self.pending_params.drain(..) {
            if let Some(clap_id) = ClapId::from_raw(pid) {
                self.input_events
                    .push(&ParamValueEvent::new(0, clap_id, Pckn::match_all(), val));
            }
        }
        for pc in param_changes {
            if let Some(clap_id) = ClapId::from_raw(pc.param_id) {
                self.input_events.push(&ParamValueEvent::new(
                    0,
                    clap_id,
                    Pckn::match_all(),
                    pc.value,
                ));
            }
        }
        for ev in midi_events {
            self.input_events
                .push(&MidiEvent::new(ev.sample_offset, 0, [ev.status, ev.data1, ev.data2]));
        }
        self.input_events.sort();

        let safe_bpm = if bpm.is_finite() && bpm > 1.0 {
            bpm
        } else {
            120.0
        };
        let seconds = (sample_pos as f64) / self.sample_rate.max(1.0);
        let beats = seconds * safe_bpm / 60.0;
        let bar_number = (beats / 4.0).floor() as i32;
        let bar_start = BeatTime::from_float(f64::from(bar_number) * 4.0);
        let mut flags = TransportFlags::HAS_TEMPO
            | TransportFlags::HAS_BEATS_TIMELINE
            | TransportFlags::HAS_SECONDS_TIMELINE
            | TransportFlags::HAS_TIME_SIGNATURE;
        if is_playing {
            flags |= TransportFlags::IS_PLAYING;
        }
        let transport = TransportEvent {
            header: EventHeader::new_core(0, EventFlags::empty()),
            flags,
            song_pos_beats: BeatTime::from_float(beats),
            song_pos_seconds: SecondsTime::from_float(seconds),
            tempo: safe_bpm,
            tempo_inc: 0.0,
            loop_start_beats: BeatTime::from_int(0),
            loop_end_beats: BeatTime::from_int(16),
            loop_start_seconds: SecondsTime::from_int(0),
            loop_end_seconds: SecondsTime::from_float(16.0 * 60.0 / safe_bpm),
            bar_start,
            bar_number,
            time_signature_numerator: 4,
            time_signature_denominator: 4,
        };

        let slices = shm.host_slices_mut().map_err(|e| e.to_string())?;
        let n = slices.num_frames;

        let in_events = self.input_events.as_input();
        let mut out_events = self.output_events.as_output();

        let in_audio = if self.input_port_count == 0 {
            InputAudioBuffers::empty()
        } else if self.input_port_count >= 2 && slices.has_sidechain {
            self.input_ports.with_input_buffers([
                AudioPortBuffer {
                    latency: 0,
                    channels: AudioPortBufferType::f32_input_only([
                        InputChannel::variable(slices.in_l),
                        InputChannel::variable(slices.in_r),
                    ]),
                },
                AudioPortBuffer {
                    latency: 0,
                    channels: AudioPortBufferType::f32_input_only([
                        InputChannel::variable(slices.sc_l),
                        InputChannel::variable(slices.sc_r),
                    ]),
                },
            ])
        } else {
            self.input_ports.with_input_buffers([AudioPortBuffer {
                latency: 0,
                channels: AudioPortBufferType::f32_input_only([
                    InputChannel::variable(slices.in_l),
                    InputChannel::variable(slices.in_r),
                ]),
            }])
        };

        let mut out_audio = if self.output_port_count == 0 {
            OutputAudioBuffers::empty()
        } else {
            self.output_ports.with_output_buffers([AudioPortBuffer {
                latency: 0,
                channels: AudioPortBufferType::f32_output_only([slices.out_l, slices.out_r]),
            }])
        };

        started
            .process(
                &in_audio,
                &mut out_audio,
                &in_events,
                &mut out_events,
                Some(self.steady_time),
                Some(&transport),
            )
            .map_err(|e| format!("CLAP process failed: {e}"))?;

        self.steady_time = self.steady_time.saturating_add(n as u64);
        Ok(self.latency_samples())
    }

    pub fn open_editor(&mut self, title: &str) -> Result<(u32, u32), String> {
        if let Some(existing) = self.editor.as_ref()
            && existing.is_open()
        {
            return Ok(existing.size());
        }

        let gui = self
            .instance
            .access_shared_handler(|s| s.gui_ext.get().copied().flatten())
            .ok_or_else(|| "CLAP plugin does not expose GUI extension".to_string())?;

        let handle = self.instance.plugin_handle();
        let embedded_cfg = GuiConfiguration {
            api_type: GuiApiType::WIN32,
            is_floating: false,
        };
        let floating_cfg = GuiConfiguration {
            api_type: GuiApiType::WIN32,
            is_floating: true,
        };

        if gui.is_api_supported(&handle, embedded_cfg) {
            gui.create(&handle, embedded_cfg)
                .map_err(|e| format!("CLAP gui.create (embedded) failed: {e}"))?;
            self.gui_created = true;
            let size = gui
                .get_size(&handle)
                .unwrap_or(GuiSize {
                    width: 800,
                    height: 600,
                });
            let mut window = open_floating_window(title, size.width, size.height)?;
            window.resize(size.width, size.height);
            let hwnd_ptr = window.hwnd_ptr();
            #[allow(unsafe_code)]
            // SAFETY: `window` remains alive in `self.editor` until `close_editor` / `Drop`
            // calls `gui.destroy(&handle)` first.
            let attach_res = unsafe { gui.set_parent(&handle, Window::from_win32_hwnd(hwnd_ptr)) };
            if let Err(err) = attach_res {
                gui.destroy(&handle);
                self.gui_created = false;
                close_floating_window(window);
                return Err(format!("CLAP gui.set_parent failed: {err}"));
            }
            let _ = gui.show(&handle);
            let dims = window.size();
            self.editor = Some(window);
            Ok(dims)
        } else if gui.is_api_supported(&handle, floating_cfg) {
            gui.create(&handle, floating_cfg)
                .map_err(|e| format!("CLAP gui.create (floating) failed: {e}"))?;
            self.gui_created = true;
            if let Ok(title_c) = CString::new(title) {
                gui.suggest_title(&handle, &title_c);
            }
            let size = gui
                .get_size(&handle)
                .unwrap_or(GuiSize {
                    width: 800,
                    height: 600,
                });
            let _ = gui.show(&handle);
            Ok((size.width, size.height))
        } else {
            Err("CLAP plugin does not support Win32 GUI API".to_string())
        }
    }

    pub fn close_editor(&mut self) {
        if self.gui_created {
            let gui = self
                .instance
                .access_shared_handler(|s| s.gui_ext.get().copied().flatten());
            if let Some(gui) = gui {
                let handle = self.instance.plugin_handle();
                let _ = gui.hide(&handle);
                gui.destroy(&handle);
            }
            self.gui_created = false;
        }
        if let Some(window) = self.editor.take() {
            close_floating_window(window);
        }
    }
}

impl Drop for ClapInstance {
    fn drop(&mut self) {
        self.close_editor();
        if let Some(proc) = self.processor.take() {
            let stopped = proc.into_stopped();
            self.instance.deactivate(stopped);
        }
    }
}
