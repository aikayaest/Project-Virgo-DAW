//! Binary-serializable IPC protocol messages exchanged between the DAW supervisor
//! (`virgo-plugins`) and isolated out-of-process workers (`virgo-plugin-host`).

use serde::{Deserialize, Serialize};

/// Supported 64-bit plugin formats hosted out-of-process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginFormat {
    Clap,
    Vst3,
    Synthetic,
}

impl PluginFormat {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Clap => "clap",
            Self::Vst3 => "vst3",
            Self::Synthetic => "synthetic",
        }
    }

    #[must_use]
    pub fn from_format_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "clap" => Some(Self::Clap),
            "vst3" => Some(Self::Vst3),
            "synthetic" => Some(Self::Synthetic),
            _ => None,
        }
    }
}

/// Metadata discovered during out-of-process or `moduleinfo.json` plugin scanning.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScannedPluginInfo {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub version: String,
    pub format: PluginFormat,
    pub path: String,
    pub is_instrument: bool,
    pub has_gui: bool,
    #[serde(default)]
    pub features: Vec<String>,
    #[serde(default)]
    pub description: String,
}

/// Parameter descriptor and live value reported by a hosted plugin instance.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PluginParamInfo {
    pub id: u32,
    pub name: String,
    pub min: f64,
    pub max: f64,
    pub default_value: f64,
    pub value: f64,
    #[serde(default)]
    pub unit: String,
    pub automatable: bool,
}

/// Sample-accurate MIDI 1.0 message passed to a hosted plugin during a process block.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginMidiEvent {
    pub sample_offset: u32,
    pub status: u8,
    pub data1: u8,
    pub data2: u8,
}

/// Sample-accurate parameter automation event passed during a process block.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ParamChangeEvent {
    pub param_id: u32,
    pub value: f64,
}

/// Requests sent from the DAW supervisor to an isolated `virgo-plugin-host` worker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HostRequest {
    Ping,
    ScanPlugin {
        path: String,
        format: Option<PluginFormat>,
    },
    Instantiate {
        instance_id: String,
        format: PluginFormat,
        path: String,
        plugin_id: String,
        sample_rate: f64,
        max_frames: u32,
        shm_path: String,
    },
    ProcessBlock {
        instance_id: String,
        num_frames: u32,
        sample_pos: u64,
        bpm: f64,
        is_playing: bool,
        midi_events: Vec<PluginMidiEvent>,
        param_changes: Vec<ParamChangeEvent>,
    },
    GetParams {
        instance_id: String,
    },
    SetParam {
        instance_id: String,
        param_id: u32,
        value: f64,
    },
    SaveState {
        instance_id: String,
    },
    LoadState {
        instance_id: String,
        state_bytes: Vec<u8>,
    },
    OpenEditor {
        instance_id: String,
        title: String,
    },
    CloseEditor {
        instance_id: String,
    },
    TriggerSyntheticCrash {
        instance_id: String,
    },
    Destroy {
        instance_id: String,
    },
    Shutdown,
}

/// Responses returned by an isolated `virgo-plugin-host` worker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum HostResponse {
    Pong {
        pid: u32,
    },
    ScanResult {
        plugins: Vec<ScannedPluginInfo>,
    },
    Instantiated {
        instance_id: String,
        latency_samples: u32,
        params: Vec<PluginParamInfo>,
        has_gui: bool,
    },
    Processed {
        latency_samples: u32,
    },
    Params {
        params: Vec<PluginParamInfo>,
    },
    StateBytes {
        bytes: Vec<u8>,
    },
    EditorState {
        open: bool,
        width: u32,
        height: u32,
    },
    Ok,
    Error(String),
}
