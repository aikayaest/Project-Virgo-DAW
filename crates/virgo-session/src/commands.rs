//! Typed Command Specifications, parameter schemas, and CI path-safety metadata.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandSource {
    Ui,
    Cli,
    Mcp,
    Watcher,
}

impl CommandSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ui => "ui",
            Self::Cli => "cli",
            Self::Mcp => "mcp",
            Self::Watcher => "watcher",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandCategory {
    Read,
    Project,
    Transport,
    Mix,
    Arrangement,
    Midi,
    History,
    Transaction,
    Vault,
    Assets,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PathScope {
    Projects,
    Workspace,
    Exports,
    ExternalImport,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParamType {
    String,
    Number,
    Integer,
    Boolean,
    Object,
    Array,
    Path(PathScope),
}

#[derive(Debug, Clone, Serialize)]
pub struct ParamSpec {
    pub name: &'static str,
    pub param_type: ParamType,
    pub required: bool,
    pub description: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandSpec {
    pub id: &'static str,
    pub category: CommandCategory,
    pub mutates: bool,
    pub agent_allowed: bool,
    pub description: &'static str,
    pub params: &'static [ParamSpec],
}

pub const COMMAND_SPECS: &[CommandSpec] = &[
    CommandSpec {
        id: "project.inspect",
        category: CommandCategory::Read,
        mutates: false,
        agent_allowed: true,
        description: "Inspect active project state (optionally compacting waveforms/pitch curves).",
        params: &[ParamSpec {
            name: "compact",
            param_type: ParamType::Boolean,
            required: false,
            description: "Omit large waveform peak arrays (default true).",
        }],
    },
    CommandSpec {
        id: "project.list",
        category: CommandCategory::Read,
        mutates: false,
        agent_allowed: true,
        description: "List saved v2 split-folder and v1 legacy projects in projects/.",
        params: &[],
    },
    CommandSpec {
        id: "project.create",
        category: CommandCategory::Project,
        mutates: true,
        agent_allowed: true,
        description: "Create a new split-folder .virgo project with optional genre starter tracks.",
        params: &[
            ParamSpec { name: "name", param_type: ParamType::String, required: false, description: "Session name" },
            ParamSpec { name: "genre", param_type: ParamType::String, required: false, description: "Synthpop | Folk | Chill | Cinematic | Rock" },
            ParamSpec { name: "bpm", param_type: ParamType::Number, required: false, description: "Initial BPM (20..300)" },
            ParamSpec { name: "key", param_type: ParamType::String, required: false, description: "Musical key (e.g. C, F#)" },
            ParamSpec { name: "scale", param_type: ParamType::String, required: false, description: "Scale name (major, minor, dorian...)" },
            ParamSpec { name: "with_starter_tracks", param_type: ParamType::Boolean, required: false, description: "Include starter drums/chords/bass/vocal tracks" },
        ],
    },
    CommandSpec {
        id: "project.save",
        category: CommandCategory::Project,
        mutates: false,
        agent_allowed: true,
        description: "Atomically save active project to its split-folder workspace.",
        params: &[ParamSpec {
            name: "project_path",
            param_type: ParamType::Path(PathScope::Projects),
            required: false,
            description: "Optional target folder inside projects/",
        }],
    },
    CommandSpec {
        id: "project.load",
        category: CommandCategory::Project,
        mutates: true,
        agent_allowed: true,
        description: "Load a v2 split-folder, v1 project.json, or .virgodaw archive.",
        params: &[ParamSpec {
            name: "project_path",
            param_type: ParamType::Path(PathScope::Projects),
            required: true,
            description: "Project folder or file inside projects/",
        }],
    },
    CommandSpec {
        id: "project.replace",
        category: CommandCategory::Arrangement,
        mutates: true,
        agent_allowed: false,
        description: "Replace full project snapshot (UI direct sync with optional revision guard).",
        params: &[
            ParamSpec { name: "project", param_type: ParamType::Object, required: true, description: "Complete ProjectState object" },
            ParamSpec { name: "push_undo", param_type: ParamType::Boolean, required: false, description: "Record undo entry" },
            ParamSpec { name: "summary", param_type: ParamType::String, required: false, description: "Human summary for history" },
        ],
    },
    CommandSpec {
        id: "project.export_virgodaw",
        category: CommandCategory::Project,
        mutates: false,
        agent_allowed: true,
        description: "Export portable self-contained .virgodaw zip archive into project exports/.",
        params: &[ParamSpec {
            name: "export_name",
            param_type: ParamType::String,
            required: false,
            description: "Optional archive stem name",
        }],
    },
    CommandSpec {
        id: "project.set_permissions",
        category: CommandCategory::Project,
        mutates: true,
        agent_allowed: false,
        description: "Update agent permission mode (read_only, mix_only, selected_track, full_arrangement).",
        params: &[
            ParamSpec { name: "mode", param_type: ParamType::String, required: true, description: "Permission scope" },
            ParamSpec { name: "allowed_track_ids", param_type: ParamType::Array, required: false, description: "Track allowlist when mode=selected_track" },
        ],
    },
    CommandSpec {
        id: "history.undo",
        category: CommandCategory::History,
        mutates: true,
        agent_allowed: true,
        description: "Undo the last committed edit or atomic transaction.",
        params: &[],
    },
    CommandSpec {
        id: "history.redo",
        category: CommandCategory::History,
        mutates: true,
        agent_allowed: true,
        description: "Redo the previously undone edit.",
        params: &[],
    },
    CommandSpec {
        id: "history.list",
        category: CommandCategory::Read,
        mutates: false,
        agent_allowed: true,
        description: "List persistent SQLite WAL snapshot entries for version navigation.",
        params: &[ParamSpec {
            name: "limit",
            param_type: ParamType::Integer,
            required: false,
            description: "Max entries (default 40)",
        }],
    },
    CommandSpec {
        id: "history.restore",
        category: CommandCategory::History,
        mutates: true,
        agent_allowed: true,
        description: "Restore a specific persistent history snapshot by entry_id.",
        params: &[ParamSpec {
            name: "entry_id",
            param_type: ParamType::Integer,
            required: true,
            description: "Snapshot id from history.list",
        }],
    },
    CommandSpec {
        id: "tx.begin",
        category: CommandCategory::Transaction,
        mutates: false,
        agent_allowed: true,
        description: "Start an atomic multi-command transaction (all changes commit as 1 undo step).",
        params: &[ParamSpec {
            name: "label",
            param_type: ParamType::String,
            required: false,
            description: "Summary label for the transaction",
        }],
    },
    CommandSpec {
        id: "tx.commit",
        category: CommandCategory::Transaction,
        mutates: true,
        agent_allowed: true,
        description: "Validate and atomically commit the active transaction as 1 undo step.",
        params: &[ParamSpec {
            name: "summary",
            param_type: ParamType::String,
            required: false,
            description: "Override commit summary",
        }],
    },
    CommandSpec {
        id: "tx.rollback",
        category: CommandCategory::Transaction,
        mutates: false,
        agent_allowed: true,
        description: "Discard all staged changes in the active transaction.",
        params: &[],
    },
    CommandSpec {
        id: "transport.update",
        category: CommandCategory::Transport,
        mutates: true,
        agent_allowed: true,
        description: "Update BPM, time signature, key, scale, loop, metronome, count-in, or master volume.",
        params: &[ParamSpec {
            name: "updates",
            param_type: ParamType::Object,
            required: true,
            description: "Partial TransportState fields",
        }],
    },
    CommandSpec {
        id: "track.add",
        category: CommandCategory::Arrangement,
        mutates: true,
        agent_allowed: true,
        description: "Add a midi, drums, sf2, or audio track.",
        params: &[
            ParamSpec { name: "name", param_type: ParamType::String, required: true, description: "Track name" },
            ParamSpec { name: "track_type", param_type: ParamType::String, required: false, description: "midi | drums | sf2 | audio" },
            ParamSpec { name: "bus", param_type: ParamType::String, required: false, description: "drums | bass | instruments | vocals" },
            ParamSpec { name: "preset_name", param_type: ParamType::String, required: false, description: "Starter synth preset name" },
            ParamSpec { name: "drum_kit", param_type: ParamType::String, required: false, description: "Drum kit id" },
            ParamSpec { name: "sf2_program", param_type: ParamType::Integer, required: false, description: "GM program 0..127" },
            ParamSpec { name: "color", param_type: ParamType::String, required: false, description: "Hex color" },
        ],
    },
    CommandSpec {
        id: "track.delete",
        category: CommandCategory::Arrangement,
        mutates: true,
        agent_allowed: true,
        description: "Delete a track by track_id.",
        params: &[ParamSpec {
            name: "track_id",
            param_type: ParamType::String,
            required: true,
            description: "Target track id",
        }],
    },
    CommandSpec {
        id: "track.mixer",
        category: CommandCategory::Mix,
        mutates: true,
        agent_allowed: true,
        description: "Update track mixer fields (volume, pan, mute, solo, armed, sends, bus, name, color, group_id).",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "updates", param_type: ParamType::Object, required: true, description: "Partial mixer fields" },
        ],
    },
    CommandSpec {
        id: "track.instrument",
        category: CommandCategory::Arrangement,
        mutates: true,
        agent_allowed: true,
        description: "Switch track instrument engine, preset, SF2 program, drum kit, or sample.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "engine", param_type: ParamType::String, required: false, description: "synth | drums | sf2 | sampler | audio" },
            ParamSpec { name: "preset_name", param_type: ParamType::String, required: false, description: "Preset name" },
            ParamSpec { name: "drum_kit", param_type: ParamType::String, required: false, description: "Drum kit name" },
            ParamSpec { name: "sf2_path", param_type: ParamType::Path(PathScope::Workspace), required: false, description: "Relative .sf2 path" },
            ParamSpec { name: "sf2_bank", param_type: ParamType::Integer, required: false, description: "SF2 bank" },
            ParamSpec { name: "sf2_program", param_type: ParamType::Integer, required: false, description: "SF2 program" },
            ParamSpec { name: "sample_path", param_type: ParamType::Path(PathScope::Workspace), required: false, description: "Relative sample path" },
            ParamSpec { name: "sample_root_note", param_type: ParamType::Integer, required: false, description: "MIDI root note" },
        ],
    },
    CommandSpec {
        id: "track.synth",
        category: CommandCategory::Mix,
        mutates: true,
        agent_allowed: true,
        description: "Update synthesizer parameters on a track.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "updates", param_type: ParamType::Object, required: true, description: "Partial SynthParams fields" },
        ],
    },
    CommandSpec {
        id: "track.fx",
        category: CommandCategory::Mix,
        mutates: true,
        agent_allowed: true,
        description: "Add, update, bypass, or remove an FX module on a track or 'master'.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Track id or 'master'" },
            ParamSpec { name: "fx_type", param_type: ParamType::String, required: true, description: "eq | compressor | saturation | chorus | delay | reverb | limiter" },
            ParamSpec { name: "params", param_type: ParamType::Object, required: false, description: "Effect parameter overrides" },
            ParamSpec { name: "enabled", param_type: ParamType::Boolean, required: false, description: "Enable/bypass" },
            ParamSpec { name: "fx_id", param_type: ParamType::String, required: false, description: "Specific module id" },
            ParamSpec { name: "remove", param_type: ParamType::Boolean, required: false, description: "Remove matching module" },
        ],
    },
    CommandSpec {
        id: "track.automation",
        category: CommandCategory::Mix,
        mutates: true,
        agent_allowed: true,
        description: "Set automation points for a track parameter target.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "target", param_type: ParamType::String, required: true, description: "volume | pan | filter_cutoff | reverb_send | delay_send" },
            ParamSpec { name: "points", param_type: ParamType::Array, required: true, description: "Array of {beat, value}" },
            ParamSpec { name: "enabled", param_type: ParamType::Boolean, required: false, description: "Lane enabled" },
        ],
    },
    CommandSpec {
        id: "track.step_pattern",
        category: CommandCategory::Midi,
        mutates: true,
        agent_allowed: true,
        description: "Configure step sequencer length, swing, and drum lanes on a drum track.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target drum track id" },
            ParamSpec { name: "length", param_type: ParamType::Integer, required: false, description: "16 | 32 | 64" },
            ParamSpec { name: "swing", param_type: ParamType::Number, required: false, description: "0.0..0.75" },
            ParamSpec { name: "lanes", param_type: ParamType::Object, required: false, description: "Map of sample_key -> step array" },
        ],
    },
    CommandSpec {
        id: "midi.write",
        category: CommandCategory::Midi,
        mutates: true,
        agent_allowed: true,
        description: "Write MIDI notes into a clip (auto-syncs linked pattern_id clips server-side).",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "notes", param_type: ParamType::Array, required: true, description: "Array of MidiNote objects" },
            ParamSpec { name: "clip_id", param_type: ParamType::String, required: false, description: "Target clip id" },
            ParamSpec { name: "clip_start_beat", param_type: ParamType::Number, required: false, description: "Start beat if creating clip" },
            ParamSpec { name: "replace", param_type: ParamType::Boolean, required: false, description: "Replace existing notes" },
        ],
    },
    CommandSpec {
        id: "midi.edit",
        category: CommandCategory::Midi,
        mutates: true,
        agent_allowed: true,
        description: "Edit or delete specific MIDI notes by id (auto-syncs linked pattern_id clips).",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "clip_id", param_type: ParamType::String, required: false, description: "Target clip id" },
            ParamSpec { name: "updates", param_type: ParamType::Array, required: false, description: "Partial note updates with id" },
            ParamSpec { name: "delete_ids", param_type: ParamType::Array, required: false, description: "Note ids to remove" },
        ],
    },
    CommandSpec {
        id: "midi.clear",
        category: CommandCategory::Midi,
        mutates: true,
        agent_allowed: true,
        description: "Clear MIDI notes inside a beat range on a track.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "start_beat", param_type: ParamType::Number, required: false, description: "Region start beat" },
            ParamSpec { name: "end_beat", param_type: ParamType::Number, required: false, description: "Optional region end beat" },
        ],
    },
    CommandSpec {
        id: "midi.chords",
        category: CommandCategory::Midi,
        mutates: true,
        agent_allowed: true,
        description: "Generate a chord progression into a track clip (auto-syncs linked patterns).",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "progression", param_type: ParamType::Array, required: false, description: "Roman numerals e.g. ['i','bVI','bIII','bVII']" },
            ParamSpec { name: "genre", param_type: ParamType::String, required: false, description: "Genre default progression" },
            ParamSpec { name: "octave", param_type: ParamType::Integer, required: false, description: "Base octave" },
            ParamSpec { name: "bars_per_chord", param_type: ParamType::Number, required: false, description: "Bars per chord" },
            ParamSpec { name: "voicing", param_type: ParamType::String, required: false, description: "block | arp | strum" },
            ParamSpec { name: "velocity", param_type: ParamType::Integer, required: false, description: "1..127" },
            ParamSpec { name: "start_beat", param_type: ParamType::Number, required: false, description: "Clip start beat" },
            ParamSpec { name: "replace", param_type: ParamType::Boolean, required: false, description: "Replace existing clip notes" },
        ],
    },
    CommandSpec {
        id: "midi.humanize",
        category: CommandCategory::Midi,
        mutates: true,
        agent_allowed: true,
        description: "Apply deterministic micro-timing and velocity humanization to MIDI notes.",
        params: &[
            ParamSpec { name: "track_id", param_type: ParamType::String, required: true, description: "Target track id" },
            ParamSpec { name: "clip_id", param_type: ParamType::String, required: false, description: "Optional clip id" },
            ParamSpec { name: "timing_jitter_beats", param_type: ParamType::Number, required: false, description: "Max beat offset" },
            ParamSpec { name: "velocity_jitter", param_type: ParamType::Integer, required: false, description: "Max velocity delta" },
        ],
    },
    CommandSpec {
        id: "group.create",
        category: CommandCategory::Arrangement,
        mutates: true,
        agent_allowed: true,
        description: "Create a track group and optionally assign tracks to it.",
        params: &[
            ParamSpec { name: "name", param_type: ParamType::String, required: true, description: "Group name" },
            ParamSpec { name: "color", param_type: ParamType::String, required: false, description: "Hex color" },
            ParamSpec { name: "track_ids", param_type: ParamType::Array, required: false, description: "Initial member track ids" },
        ],
    },
    CommandSpec {
        id: "vault.search",
        category: CommandCategory::Vault,
        mutates: false,
        agent_allowed: true,
        description: "Search non-private music recipes and song hubs in the connected Markdown Vault.",
        params: &[
            ParamSpec { name: "query", param_type: ParamType::String, required: false, description: "Search terms" },
            ParamSpec { name: "limit", param_type: ParamType::Integer, required: false, description: "Max results (1..25)" },
        ],
    },
    CommandSpec {
        id: "vault.save_recipe",
        category: CommandCategory::Vault,
        mutates: false,
        agent_allowed: true,
        description: "Save a reusable music recipe or Song Hub note into <VAULT>/virgo-studio/.",
        params: &[
            ParamSpec { name: "title", param_type: ParamType::String, required: true, description: "Recipe title" },
            ParamSpec { name: "recipe_type", param_type: ParamType::String, required: false, description: "synth_patch | vocal_chain | drum_kit | song_hub" },
            ParamSpec { name: "genre", param_type: ParamType::String, required: false, description: "Genre tag" },
            ParamSpec { name: "payload", param_type: ParamType::Object, required: false, description: "JSON recipe payload" },
            ParamSpec { name: "notes", param_type: ParamType::String, required: false, description: "Producer notes" },
            ParamSpec { name: "save_song_hub", param_type: ParamType::Boolean, required: false, description: "Save full Song Hub for active project" },
        ],
    },
    CommandSpec {
        id: "vault.log_session",
        category: CommandCategory::Vault,
        mutates: false,
        agent_allowed: true,
        description: "Append a timestamped session log entry into <VAULT>/virgo-studio/session-log.md.",
        params: &[
            ParamSpec { name: "summary", param_type: ParamType::String, required: true, description: "Session summary" },
            ParamSpec { name: "domain", param_type: ParamType::String, required: false, description: "Domain tag" },
            ParamSpec { name: "end_session", param_type: ParamType::Boolean, required: false, description: "Mark session-end" },
        ],
    },
    CommandSpec {
        id: "assets.list",
        category: CommandCategory::Assets,
        mutates: false,
        agent_allowed: true,
        description: "List installed SoundFonts, drum kits, SFX, and DiffSinger voicebanks.",
        params: &[],
    },
];

pub fn find_spec(id: &str) -> Option<&'static CommandSpec> {
    COMMAND_SPECS.iter().find(|s| s.id == id)
}
