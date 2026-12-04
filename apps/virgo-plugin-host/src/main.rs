//! Isolated out-of-process 64-bit CLAP, VST3, and Synthetic plugin host worker.
//!
//! Modes:
//! - `virgo-plugin-host --scan-plugin <path>` -> prints JSON `Vec<ScannedPluginInfo>` to stdout.
//! - `virgo-plugin-host --pipe <name>` -> binds local named pipe and serves `HostRequest` loop.

mod clap_host;
mod editor_win32;
mod synthetic;
mod vst3_host;

use clap::Parser;
use clap_host::{ClapInstance, scan_clap_bundle};
use std::collections::HashMap;
use std::path::Path;
use std::process::ExitCode;
use synthetic::{SyntheticInstance, synthetic_catalog};
use virgo_ipc::{
    HostRequest, HostResponse, IpcError, PluginFormat, ScannedPluginInfo, ShmAudioBuffer,
    accept_host_pipe, bind_host_pipe, read_frame, write_frame,
};
use vst3_host::{Vst3Instance, scan_vst3_bundle};

#[derive(Debug, Parser)]
#[command(
    name = "virgo-plugin-host",
    version,
    about = "Virgo Studio v2 isolated out-of-process 64-bit CLAP & VST3 plugin host"
)]
struct Cli {
    /// Scan a single `.clap` or `.vst3` bundle/file, emit JSON to stdout, and exit.
    #[arg(long = "scan-plugin")]
    scan_plugin: Option<String>,

    /// Bind and serve persistent binary-framed IPC requests on the given named pipe.
    #[arg(long = "pipe")]
    pipe: Option<String>,
}

enum HostedPlugin {
    Synthetic(SyntheticInstance),
    Clap(ClapInstance),
    Vst3(Vst3Instance),
}

struct InstanceSlot {
    plugin: HostedPlugin,
    shm: ShmAudioBuffer,
}

impl HostedPlugin {
    fn has_gui(&self) -> bool {
        match self {
            Self::Synthetic(_) => false,
            Self::Clap(c) => c.has_gui(),
            Self::Vst3(v) => v.has_gui(),
        }
    }

    fn latency_samples(&mut self) -> u32 {
        match self {
            Self::Synthetic(s) => s.latency_samples(),
            Self::Clap(c) => c.latency_samples(),
            Self::Vst3(v) => v.latency_samples(),
        }
    }

    fn get_params(&mut self) -> Vec<virgo_ipc::PluginParamInfo> {
        match self {
            Self::Synthetic(s) => s.get_params(),
            Self::Clap(c) => c.get_params(),
            Self::Vst3(v) => v.get_params(),
        }
    }

    fn set_param(&mut self, param_id: u32, value: f64) -> Result<(), String> {
        match self {
            Self::Synthetic(s) => s.set_param(param_id, value),
            Self::Clap(c) => c.set_param(param_id, value),
            Self::Vst3(v) => v.set_param(param_id, value),
        }
    }

    fn save_state(&mut self) -> Result<Vec<u8>, String> {
        match self {
            Self::Synthetic(s) => Ok(s.save_state()),
            Self::Clap(c) => c.save_state(),
            Self::Vst3(v) => v.save_state(),
        }
    }

    fn load_state(&mut self, bytes: &[u8]) -> Result<(), String> {
        match self {
            Self::Synthetic(s) => s.load_state(bytes),
            Self::Clap(c) => c.load_state(bytes),
            Self::Vst3(v) => v.load_state(bytes),
        }
    }

    fn open_editor(&mut self, title: &str) -> Result<(u32, u32), String> {
        match self {
            Self::Synthetic(_) => Err("Synthetic plugins do not expose a native GUI".to_string()),
            Self::Clap(c) => c.open_editor(title),
            Self::Vst3(v) => v.open_editor(title),
        }
    }

    fn close_editor(&mut self) {
        match self {
            Self::Synthetic(_) => {}
            Self::Clap(c) => c.close_editor(),
            Self::Vst3(v) => v.close_editor(),
        }
    }
}

fn scan_any_path(path: &Path, explicit_format: Option<PluginFormat>) -> Result<Vec<ScannedPluginInfo>, String> {
    let format = explicit_format.or_else(|| detect_format_from_path(path));
    match format {
        Some(PluginFormat::Synthetic) => Ok(synthetic_catalog()),
        Some(PluginFormat::Clap) => scan_clap_bundle(path),
        Some(PluginFormat::Vst3) => scan_vst3_bundle(path),
        None => Err(format!(
            "Unsupported or unrecognized plugin path '{}' (expected .clap or .vst3)",
            path.display()
        )),
    }
}

fn detect_format_from_path(path: &Path) -> Option<PluginFormat> {
    let s = path.to_string_lossy();
    if s.starts_with("builtin://") || s.eq_ignore_ascii_case("synthetic") {
        return Some(PluginFormat::Synthetic);
    }
    let ext = path.extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("clap") {
        Some(PluginFormat::Clap)
    } else if ext.eq_ignore_ascii_case("vst3") {
        Some(PluginFormat::Vst3)
    } else {
        None
    }
}

fn run_pipe_server(pipe_name: &str) -> Result<(), String> {
    let listener = bind_host_pipe(pipe_name)
        .map_err(|e| format!("Failed to bind host pipe '{pipe_name}': {e}"))?;

    let mut stream = accept_host_pipe(&listener)
        .map_err(|e| format!("Failed to accept supervisor connection on '{pipe_name}': {e}"))?;

    let mut instances: HashMap<String, InstanceSlot> = HashMap::new();

    loop {
        let req: HostRequest = match read_frame(&mut stream) {
            Ok(req) => req,
            Err(IpcError::UnexpectedEof) => break,
            Err(err) => {
                eprintln!("virgo-plugin-host IPC read error: {err}");
                break;
            }
        };

        let should_shutdown = matches!(req, HostRequest::Shutdown);
        let resp = handle_request(&mut instances, req);

        if let Err(err) = write_frame(&mut stream, &resp) {
            eprintln!("virgo-plugin-host IPC write error: {err}");
            break;
        }
        if should_shutdown {
            break;
        }
    }

    instances.clear();
    Ok(())
}

fn handle_request(
    instances: &mut HashMap<String, InstanceSlot>,
    req: HostRequest,
) -> HostResponse {
    match req {
        HostRequest::Ping => HostResponse::Pong {
            pid: std::process::id(),
        },
        HostRequest::ScanPlugin { path, format } => match scan_any_path(Path::new(&path), format) {
            Ok(plugins) => HostResponse::ScanResult { plugins },
            Err(err) => HostResponse::Error(err),
        },
        HostRequest::Instantiate {
            instance_id,
            format,
            path,
            plugin_id,
            sample_rate,
            max_frames,
            shm_path,
        } => {
            let shm = match ShmAudioBuffer::open(&shm_path) {
                Ok(s) => s,
                Err(err) => {
                    return HostResponse::Error(format!("Failed to open SHM '{shm_path}': {err}"));
                }
            };
            let mut plugin = match format {
                PluginFormat::Synthetic => match SyntheticInstance::new(&plugin_id, sample_rate) {
                    Ok(p) => HostedPlugin::Synthetic(p),
                    Err(err) => return HostResponse::Error(err),
                },
                PluginFormat::Clap => {
                    match ClapInstance::new(Path::new(&path), &plugin_id, sample_rate, max_frames) {
                        Ok(p) => HostedPlugin::Clap(p),
                        Err(err) => return HostResponse::Error(err),
                    }
                }
                PluginFormat::Vst3 => {
                    match Vst3Instance::new(Path::new(&path), &plugin_id, sample_rate, max_frames) {
                        Ok(p) => HostedPlugin::Vst3(p),
                        Err(err) => return HostResponse::Error(err),
                    }
                }
            };

            let latency_samples = plugin.latency_samples();
            let params = plugin.get_params();
            let has_gui = plugin.has_gui();
            instances.insert(instance_id.clone(), InstanceSlot { plugin, shm });

            HostResponse::Instantiated {
                instance_id,
                latency_samples,
                params,
                has_gui,
            }
        }
        HostRequest::ProcessBlock {
            instance_id,
            num_frames,
            sample_pos,
            bpm,
            is_playing,
            midi_events,
            param_changes,
        } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            if let Err(err) = slot.shm.set_num_frames(num_frames as usize) {
                return HostResponse::Error(format!("Invalid block frame count: {err}"));
            }
            let res = match &mut slot.plugin {
                HostedPlugin::Synthetic(s) => {
                    s.process_block(&mut slot.shm, &midi_events, &param_changes)
                }
                HostedPlugin::Clap(c) => c.process_block(
                    &mut slot.shm,
                    sample_pos,
                    bpm,
                    is_playing,
                    &midi_events,
                    &param_changes,
                ),
                HostedPlugin::Vst3(v) => v.process_block(
                    &mut slot.shm,
                    sample_pos,
                    bpm,
                    is_playing,
                    &midi_events,
                    &param_changes,
                ),
            };
            match res {
                Ok(latency_samples) => HostResponse::Processed { latency_samples },
                Err(err) => HostResponse::Error(err),
            }
        }
        HostRequest::GetParams { instance_id } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            HostResponse::Params {
                params: slot.plugin.get_params(),
            }
        }
        HostRequest::SetParam {
            instance_id,
            param_id,
            value,
        } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            match slot.plugin.set_param(param_id, value) {
                Ok(()) => HostResponse::Ok,
                Err(err) => HostResponse::Error(err),
            }
        }
        HostRequest::SaveState { instance_id } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            match slot.plugin.save_state() {
                Ok(bytes) => HostResponse::StateBytes { bytes },
                Err(err) => HostResponse::Error(err),
            }
        }
        HostRequest::LoadState {
            instance_id,
            state_bytes,
        } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            match slot.plugin.load_state(&state_bytes) {
                Ok(()) => HostResponse::Ok,
                Err(err) => HostResponse::Error(err),
            }
        }
        HostRequest::OpenEditor { instance_id, title } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            match slot.plugin.open_editor(&title) {
                Ok((width, height)) => HostResponse::EditorState {
                    open: true,
                    width,
                    height,
                },
                Err(err) => HostResponse::Error(err),
            }
        }
        HostRequest::CloseEditor { instance_id } => {
            let Some(slot) = instances.get_mut(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            slot.plugin.close_editor();
            HostResponse::EditorState {
                open: false,
                width: 0,
                height: 0,
            }
        }
        HostRequest::TriggerSyntheticCrash { instance_id } => {
            let Some(slot) = instances.get(&instance_id) else {
                return HostResponse::Error(format!("Unknown plugin instance '{instance_id}'"));
            };
            if let HostedPlugin::Synthetic(synth) = &slot.plugin
                && synth.can_trigger_crash()
            {
                // Deliberate abrupt non-zero worker termination to prove real out-of-process
                // crash isolation and supervisor <1.5s state blob recovery.
                std::process::exit(99);
            }
            HostResponse::Error(
                "TriggerSyntheticCrash is only supported on virgo.synthetic.crash_test".to_string(),
            )
        }
        HostRequest::Destroy { instance_id } => {
            instances.remove(&instance_id);
            HostResponse::Ok
        }
        HostRequest::Shutdown => {
            instances.clear();
            HostResponse::Ok
        }
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();

    if let Some(scan_path) = cli.scan_plugin {
        match scan_any_path(Path::new(&scan_path), None) {
            Ok(plugins) => match serde_json::to_string(&plugins) {
                Ok(json) => {
                    println!("{json}");
                    return ExitCode::SUCCESS;
                }
                Err(err) => {
                    eprintln!("Failed to serialize scan result JSON: {err}");
                    return ExitCode::from(2);
                }
            },
            Err(err) => {
                eprintln!("{err}");
                return ExitCode::from(1);
            }
        }
    }

    if let Some(pipe_name) = cli.pipe {
        match run_pipe_server(&pipe_name) {
            Ok(()) => return ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("{err}");
                return ExitCode::from(1);
            }
        }
    }

    eprintln!("virgo-plugin-host requires either --scan-plugin <PATH> or --pipe <NAME>");
    ExitCode::from(2)
}

#[cfg(test)]
mod tests {
    use super::synthetic::{SYNTH_GAIN_ID, SYNTH_SINE_ID, SyntheticInstance};
    use super::vst3_host::try_scan_moduleinfo_json;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use virgo_ipc::{PluginFormat, PluginMidiEvent, ShmAudioBuffer};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(tag: &str) -> Result<Self, std::io::Error> {
            let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "virgo-plugin-host-test-{}-{}-{n}",
                tag,
                std::process::id()
            ));
            fs::create_dir_all(&dir)?;
            Ok(Self(dir))
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn synthetic_gain_and_state_roundtrip() -> Result<(), Box<dyn std::error::Error>> {
        let dir = TestDir::new("gain")?;
        let mut shm = ShmAudioBuffer::create(dir.path().join("gain.shm"), 256)?;
        let mut gain = SyntheticInstance::new(SYNTH_GAIN_ID, 48_000.0)?;
        assert_eq!(gain.latency_samples(), 64);
        gain.set_param(0, 1.5)?;
        gain.set_param(2, 0.5)?;
        let saved = gain.save_state();

        let mut restored = SyntheticInstance::new(SYNTH_GAIN_ID, 48_000.0)?;
        restored.load_state(&saved)?;

        let in_l = [0.4_f32; 16];
        let in_r = [0.2_f32; 16];
        shm.write_inputs(&in_l, &in_r)?;
        shm.write_sidechain(None)?;
        let lat = restored.process_block(&mut shm, &[], &[])?;
        assert_eq!(lat, 64);

        let mut out_l = [0.0_f32; 16];
        let mut out_r = [0.0_f32; 16];
        shm.read_outputs(&mut out_l, &mut out_r)?;
        assert!((out_l[0] - 0.6).abs() < 1e-5);
        assert!((out_r[0] - 0.3).abs() < 1e-5);
        Ok(())
    }

    #[test]
    fn synthetic_sine_synth_generates_audio_on_midi() -> Result<(), Box<dyn std::error::Error>> {
        let dir = TestDir::new("sine")?;
        let mut shm = ShmAudioBuffer::create(dir.path().join("sine.shm"), 256)?;
        let mut synth = SyntheticInstance::new(SYNTH_SINE_ID, 48_000.0)?;
        let zeros = [0.0_f32; 64];
        shm.write_inputs(&zeros, &zeros)?;
        let midi = [PluginMidiEvent {
            sample_offset: 0,
            status: 0x90,
            data1: 69,
            data2: 127,
        }];
        let _ = synth.process_block(&mut shm, &midi, &[])?;
        let mut out_l = [0.0_f32; 64];
        let mut out_r = [0.0_f32; 64];
        shm.read_outputs(&mut out_l, &mut out_r)?;
        let peak = out_l
            .iter()
            .fold(0.0_f32, |acc, &x| acc.max(x.abs()));
        assert!(peak > 0.05);
        Ok(())
    }

    #[test]
    fn vst3_moduleinfo_fast_path_parses_classes() -> Result<(), Box<dyn std::error::Error>> {
        let dir = TestDir::new("vst3")?;
        let bundle = dir.path().join("DemoSynth.vst3");
        let res_dir = bundle.join("Contents").join("Resources");
        fs::create_dir_all(&res_dir)?;
        fs::write(
            res_dir.join("moduleinfo.json"),
            r#"{
                "Name": "DemoSynth",
                "Version": "1.2.3",
                "Factory Info": { "Vendor": "Virgo Labs" },
                "Classes": [
                    {
                        "CID": "AABBCCDD00112233445566778899AABB",
                        "Category": "Audio Module Class",
                        "Name": "Demo Poly Synth",
                        "Version": "1.2.3",
                        "Sub Categories": ["Instrument", "Synth"],
                    }
                ]
            }"#,
        )?;
        let parsed = try_scan_moduleinfo_json(&bundle).ok_or("moduleinfo parse failed")?;
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].format, PluginFormat::Vst3);
        assert_eq!(parsed[0].vendor, "Virgo Labs");
        assert!(parsed[0].is_instrument);
        Ok(())
    }
}
