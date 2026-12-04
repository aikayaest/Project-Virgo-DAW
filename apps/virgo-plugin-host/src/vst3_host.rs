//! Real 64-bit VST3 plugin scanner (`moduleinfo.json` fast-path + live COM `IPluginFactory`/`IPluginFactory2`)
//! and host (`IComponent` + `IAudioProcessor` + `IEditController` + `IBStream` + `IPlugView`)
//! using `vst3 0.3` and `libloading 0.9`.

use crate::editor_win32::{FloatingEditorWindow, close_floating_window, open_floating_window};
use libloading::Library;
use serde_json::Value;
use std::ffi::{CStr, c_char, c_void};
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::Mutex;
use virgo_ipc::{
    ParamChangeEvent, PluginFormat, PluginMidiEvent, PluginParamInfo, ScannedPluginInfo,
    ShmAudioBuffer,
};
use vst3::Steinberg::Vst::{
    AudioBusBuffers, AudioBusBuffers__type0, BusDirections_, Event, Event_, Event__type0,
    FrameRate, IAudioProcessor, IAudioProcessorTrait, IComponent, IComponentHandler,
    IComponentHandlerTrait, IComponentTrait, IEditController, IEditControllerTrait, IEventList,
    IEventListTrait, IHostApplication, IHostApplicationTrait, IParamValueQueue,
    IParamValueQueueTrait, IParameterChanges, IParameterChangesTrait, MediaTypes_, NoteOffEvent,
    NoteOnEvent, ParamID, ParamValue, ParameterInfo, ParameterInfo_, ProcessContext,
    ProcessContext_, ProcessData, ProcessModes_, ProcessSetup, String128, SymbolicSampleSizes_,
    ViewType,
};
use vst3::Steinberg::{
    FIDString, FUnknown, IBStream, IBStream_, IBStreamTrait, IPlugView, IPlugViewTrait,
    IPluginBaseTrait, IPluginFactory, IPluginFactory2, IPluginFactory2Trait, IPluginFactoryTrait,
    PClassInfo, PClassInfo2, PFactoryInfo, TUID, ViewRect, char8, int32, int64, kInvalidArgument,
    kNotImplemented, kPlatformTypeHWND, kResultFalse, kResultOk, tresult,
};
use vst3::{Class, ComPtr, ComWrapper, Interface};

const MAX_QUERIED_PARAMS: i32 = 128;
const AUDIO_MODULE_CATEGORY: &str = "Audio Module Class";
const STATE_ENVELOPE_MAGIC: [u8; 4] = *b"VGVS";

type InitDllFn = unsafe extern "system" fn() -> bool;
type ExitDllFn = unsafe extern "system" fn() -> bool;
type GetPluginFactoryFn = unsafe extern "system" fn() -> *mut IPluginFactory;

/// Scan a `.vst3` bundle or binary.
///
/// 1. Fast-path: parses `Contents/Resources/moduleinfo.json` with zero DLL loading.
/// 2. Live COM fallback: loads `Contents/x86_64-win/*.vst3` (or bare `.vst3`), calls `InitDll` +
///    `GetPluginFactory`, and queries `IPluginFactory2` / `IPluginFactory`.
pub fn scan_vst3_bundle(path: &Path) -> Result<Vec<ScannedPluginInfo>, String> {
    if let Some(fast) = try_scan_moduleinfo_json(path)
        && !fast.is_empty()
    {
        return Ok(fast);
    }

    let dll_path = resolve_vst3_binary(path)?;
    let module = Vst3ModuleGuard::load(&dll_path)?;
    let factory = module.get_factory()?;

    let mut factory_info: PFactoryInfo = zeroed_factory_info();
    #[allow(unsafe_code)]
    // SAFETY: `factory` is a valid COM pointer obtained from `GetPluginFactory`.
    let factory_vendor = unsafe {
        if factory.getFactoryInfo(&mut factory_info) == kResultOk {
            char8_array_to_string(&factory_info.vendor)
        } else {
            String::new()
        }
    };

    #[allow(unsafe_code)]
    // SAFETY: `factory` is valid for COM method calls.
    let count = unsafe { factory.countClasses() };
    let factory2 = factory.cast::<IPluginFactory2>();
    let path_str = path.to_string_lossy().to_string();
    let mut plugins = Vec::new();

    for idx in 0..count.max(0) {
        if let Some(ref f2) = factory2 {
            let mut info2 = zeroed_class_info2();
            #[allow(unsafe_code)]
            // SAFETY: `f2` is a valid `IPluginFactory2` COM interface.
            let res = unsafe { f2.getClassInfo2(idx, &mut info2) };
            if res != kResultOk {
                continue;
            }
            let category = char8_array_to_string(&info2.category);
            if category != AUDIO_MODULE_CATEGORY {
                continue;
            }
            let id = format_tuid_cid(&info2.cid);
            let name = char8_array_to_string(&info2.name);
            let vendor_raw = char8_array_to_string(&info2.vendor);
            let vendor = if vendor_raw.is_empty() {
                factory_vendor.clone()
            } else {
                vendor_raw
            };
            let version = char8_array_to_string(&info2.version);
            let subcats_raw = char8_array_to_string(&info2.subCategories);
            let features: Vec<String> = subcats_raw
                .split('|')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let is_instrument = features.iter().any(|s| {
                let lower = s.to_ascii_lowercase();
                lower.contains("instrument") || lower.contains("synth")
            });
            plugins.push(ScannedPluginInfo {
                id,
                name,
                vendor,
                version,
                format: PluginFormat::Vst3,
                path: path_str.clone(),
                is_instrument,
                has_gui: true,
                description: features.join(", "),
                features,
            });
        } else {
            let mut info1 = zeroed_class_info();
            #[allow(unsafe_code)]
            // SAFETY: `factory` is a valid `IPluginFactory` COM interface.
            let res = unsafe { factory.getClassInfo(idx, &mut info1) };
            if res != kResultOk {
                continue;
            }
            let category = char8_array_to_string(&info1.category);
            if category != AUDIO_MODULE_CATEGORY {
                continue;
            }
            let id = format_tuid_cid(&info1.cid);
            let name = char8_array_to_string(&info1.name);
            plugins.push(ScannedPluginInfo {
                id,
                name,
                vendor: factory_vendor.clone(),
                version: String::new(),
                format: PluginFormat::Vst3,
                path: path_str.clone(),
                is_instrument: false,
                has_gui: true,
                features: Vec::new(),
                description: String::new(),
            });
        }
    }

    drop(factory2);
    drop(factory);
    drop(module);
    Ok(plugins)
}

/// Fast-path `Contents/Resources/moduleinfo.json` parser (no DLL loaded).
pub fn try_scan_moduleinfo_json(bundle_path: &Path) -> Option<Vec<ScannedPluginInfo>> {
    let candidates = [
        bundle_path
            .join("Contents")
            .join("Resources")
            .join("moduleinfo.json"),
        bundle_path.join("moduleinfo.json"),
    ];
    let info_path = candidates.into_iter().find(|p| p.is_file())?;
    let raw = fs::read_to_string(&info_path).ok()?;
    let cleaned = strip_trailing_json_commas(&raw);
    let root: Value = serde_json::from_str(&cleaned).ok()?;

    let factory_vendor = root
        .get("Factory Info")
        .and_then(|v| v.get("Vendor"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let classes = root.get("Classes")?.as_array()?;
    let path_str = bundle_path.to_string_lossy().to_string();
    let mut plugins = Vec::new();

    for cls in classes {
        let category = cls
            .get("Category")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if category != AUDIO_MODULE_CATEGORY {
            continue;
        }
        let Some(cid) = cls.get("CID").and_then(Value::as_str) else {
            continue;
        };
        let cid_clean = cid.trim().to_ascii_uppercase();
        if cid_clean.is_empty() {
            continue;
        }
        let name = cls
            .get("Name")
            .and_then(Value::as_str)
            .unwrap_or(&cid_clean)
            .to_string();
        let vendor = cls
            .get("Vendor")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| factory_vendor.clone());
        let version = cls
            .get("Version")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let features: Vec<String> = cls
            .get("Sub Categories")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let is_instrument = features.iter().any(|f| {
            let lower = f.to_ascii_lowercase();
            lower.contains("instrument") || lower.contains("synth")
        });

        plugins.push(ScannedPluginInfo {
            id: cid_clean,
            name,
            vendor,
            version,
            format: PluginFormat::Vst3,
            path: path_str.clone(),
            is_instrument,
            has_gui: true,
            description: features.join(", "),
            features,
        });
    }

    Some(plugins)
}

fn strip_trailing_json_commas(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut in_string = false;
    let mut escaped = false;
    let mut i = 0;

    while i < bytes.len() {
        let ch = bytes[i] as char;
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && (bytes[j] == b']' || bytes[j] == b'}') {
                i += 1;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

fn resolve_vst3_binary(path: &Path) -> Result<PathBuf, String> {
    if path.is_file() {
        return Ok(path.to_path_buf());
    }
    let arch_dir = path.join("Contents").join("x86_64-win");
    if arch_dir.is_dir() {
        if let Some(stem) = path.file_stem() {
            let exact = arch_dir.join(format!("{}.vst3", stem.to_string_lossy()));
            if exact.is_file() {
                return Ok(exact);
            }
        }
        if let Ok(entries) = fs::read_dir(&arch_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("vst3") || ext.eq_ignore_ascii_case("dll"))
                {
                    return Ok(p);
                }
            }
        }
    }
    Err(format!(
        "Could not locate 64-bit Windows VST3 binary inside '{}'",
        path.display()
    ))
}

struct Vst3ModuleGuard {
    library: Library,
    init_called: bool,
}

impl Vst3ModuleGuard {
    fn load(dll_path: &Path) -> Result<Self, String> {
        #[allow(unsafe_code)]
        // SAFETY: External 64-bit VST3 DLL is loaded strictly inside this isolated worker process.
        let library = unsafe { Library::new(dll_path) }
            .map_err(|e| format!("Failed to load VST3 DLL '{}': {e}", dll_path.display()))?;

        #[allow(unsafe_code)]
        // SAFETY: Calling optional VST3 `InitDll` entry point per Steinberg module contract.
        let init_called = unsafe {
            if let Ok(init_fn) = library.get::<InitDllFn>(b"InitDll\0") {
                if !init_fn() {
                    return Err(format!("VST3 InitDll returned false for '{}'", dll_path.display()));
                }
                true
            } else {
                false
            }
        };

        Ok(Self {
            library,
            init_called,
        })
    }

    fn get_factory(&self) -> Result<ComPtr<IPluginFactory>, String> {
        #[allow(unsafe_code)]
        // SAFETY: Resolving and invoking standard VST3 `GetPluginFactory` symbol.
        let raw = unsafe {
            let sym = self
                .library
                .get::<GetPluginFactoryFn>(b"GetPluginFactory\0")
                .map_err(|e| format!("Missing VST3 GetPluginFactory export: {e}"))?;
            sym()
        };
        #[allow(unsafe_code)]
        // SAFETY: `GetPluginFactory` returns an owned reference to an `IPluginFactory` COM object.
        unsafe { ComPtr::from_raw(raw) }
            .ok_or_else(|| "VST3 GetPluginFactory returned null".to_string())
    }
}

impl Drop for Vst3ModuleGuard {
    fn drop(&mut self) {
        if self.init_called {
            #[allow(unsafe_code)]
            // SAFETY: Paired with successful `InitDll` call; all COM pointers drop before this guard.
            unsafe {
                if let Ok(exit_fn) = self.library.get::<ExitDllFn>(b"ExitDll\0") {
                    let _ = exit_fn();
                }
            }
        }
    }
}

// ============================================================================
// Host-side COM objects (`IHostApplication`, `IComponentHandler`, `IBStream`,
// `IParameterChanges`, `IEventList`)
// ============================================================================

struct VirgoHostApp;

impl Class for VirgoHostApp {
    type Interfaces = (IHostApplication,);
}

impl IHostApplicationTrait for VirgoHostApp {
    #[allow(unsafe_code)]
    unsafe fn getName(&self, name: *mut String128) -> tresult {
        if name.is_null() {
            return kInvalidArgument;
        }
        let mut buf: String128 = [0; 128];
        for (dst, ch) in buf.iter_mut().zip("Virgo Studio".encode_utf16()) {
            *dst = ch;
        }
        unsafe { *name = buf };
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn createInstance(
        &self,
        _cid: *mut TUID,
        _iid: *mut TUID,
        obj: *mut *mut c_void,
    ) -> tresult {
        if !obj.is_null() {
            unsafe { *obj = null_mut() };
        }
        kNotImplemented
    }
}

struct VirgoComponentHandler;

impl Class for VirgoComponentHandler {
    type Interfaces = (IComponentHandler,);
}

impl IComponentHandlerTrait for VirgoComponentHandler {
    #[allow(unsafe_code)]
    unsafe fn beginEdit(&self, _id: ParamID) -> tresult {
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn performEdit(&self, _id: ParamID, _value_normalized: ParamValue) -> tresult {
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn endEdit(&self, _id: ParamID) -> tresult {
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn restartComponent(&self, _flags: int32) -> tresult {
        kResultOk
    }
}

struct MemoryBStream {
    inner: Mutex<(Vec<u8>, usize)>,
}

impl MemoryBStream {
    fn new() -> Self {
        Self {
            inner: Mutex::new((Vec::new(), 0)),
        }
    }

    fn from_bytes(bytes: Vec<u8>) -> Self {
        Self {
            inner: Mutex::new((bytes, 0)),
        }
    }

    fn rewind(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.1 = 0;
        }
    }

    fn snapshot(&self) -> Vec<u8> {
        self.inner
            .lock()
            .map(|g| g.0.clone())
            .unwrap_or_default()
    }
}

impl Class for MemoryBStream {
    type Interfaces = (IBStream,);
}

impl IBStreamTrait for MemoryBStream {
    #[allow(unsafe_code)]
    unsafe fn read(
        &self,
        buffer: *mut c_void,
        num_bytes: int32,
        num_bytes_read: *mut int32,
    ) -> tresult {
        if buffer.is_null() || num_bytes < 0 {
            return kInvalidArgument;
        }
        let Ok(mut guard) = self.inner.lock() else {
            return kResultFalse;
        };
        let (ref data, ref mut pos) = *guard;
        let available = data.len().saturating_sub(*pos);
        let to_read = available.min(num_bytes as usize);
        if to_read > 0 {
            unsafe {
                std::ptr::copy_nonoverlapping(
                    data.as_ptr().add(*pos),
                    buffer.cast::<u8>(),
                    to_read,
                );
            }
            *pos += to_read;
        }
        if !num_bytes_read.is_null() {
            unsafe { *num_bytes_read = to_read as int32 };
        }
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn write(
        &self,
        buffer: *mut c_void,
        num_bytes: int32,
        num_bytes_written: *mut int32,
    ) -> tresult {
        if buffer.is_null() || num_bytes < 0 {
            return kInvalidArgument;
        }
        let Ok(mut guard) = self.inner.lock() else {
            return kResultFalse;
        };
        let (ref mut data, ref mut pos) = *guard;
        let n = num_bytes as usize;
        if n > 0 {
            let src = unsafe { std::slice::from_raw_parts(buffer.cast::<u8>(), n) };
            let end = pos.saturating_add(n);
            if end > data.len() {
                data.resize(end, 0);
            }
            data[*pos..end].copy_from_slice(src);
            *pos = end;
        }
        if !num_bytes_written.is_null() {
            unsafe { *num_bytes_written = n as int32 };
        }
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn seek(&self, pos: int64, mode: int32, result: *mut int64) -> tresult {
        let Ok(mut guard) = self.inner.lock() else {
            return kResultFalse;
        };
        let len = guard.0.len() as i64;
        let cur = guard.1 as i64;
        let target = match mode {
            m if m == IBStream_::IStreamSeekMode_::kIBSeekSet => pos,
            m if m == IBStream_::IStreamSeekMode_::kIBSeekCur => cur.saturating_add(pos),
            m if m == IBStream_::IStreamSeekMode_::kIBSeekEnd => len.saturating_add(pos),
            _ => return kInvalidArgument,
        };
        let clamped = target.clamp(0, len) as usize;
        guard.1 = clamped;
        if !result.is_null() {
            unsafe { *result = clamped as int64 };
        }
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn tell(&self, pos: *mut int64) -> tresult {
        if pos.is_null() {
            return kInvalidArgument;
        }
        let Ok(guard) = self.inner.lock() else {
            return kResultFalse;
        };
        unsafe { *pos = guard.1 as int64 };
        kResultOk
    }
}

struct ParamQueue {
    param_id: ParamID,
    points: Mutex<Vec<(int32, ParamValue)>>,
}

impl Class for ParamQueue {
    type Interfaces = (IParamValueQueue,);
}

impl IParamValueQueueTrait for ParamQueue {
    #[allow(unsafe_code)]
    unsafe fn getParameterId(&self) -> ParamID {
        self.param_id
    }

    #[allow(unsafe_code)]
    unsafe fn getPointCount(&self) -> int32 {
        self.points.lock().map(|g| g.len() as int32).unwrap_or(0)
    }

    #[allow(unsafe_code)]
    unsafe fn getPoint(
        &self,
        index: int32,
        sample_offset: *mut int32,
        value: *mut ParamValue,
    ) -> tresult {
        if index < 0 || sample_offset.is_null() || value.is_null() {
            return kInvalidArgument;
        }
        let Ok(guard) = self.points.lock() else {
            return kResultFalse;
        };
        let Some(&(off, val)) = guard.get(index as usize) else {
            return kInvalidArgument;
        };
        unsafe {
            *sample_offset = off;
            *value = val;
        }
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn addPoint(
        &self,
        sample_offset: int32,
        value: ParamValue,
        index: *mut int32,
    ) -> tresult {
        let Ok(mut guard) = self.points.lock() else {
            return kResultFalse;
        };
        let idx = guard.len() as int32;
        guard.push((sample_offset, value));
        if !index.is_null() {
            unsafe { *index = idx };
        }
        kResultOk
    }
}

struct HostParameterChanges {
    queues: Mutex<Vec<ComWrapper<ParamQueue>>>,
}

impl HostParameterChanges {
    fn from_pairs(pairs: &[(u32, f64)]) -> Self {
        let mut queues: Vec<ComWrapper<ParamQueue>> = Vec::new();
        for &(param_id, value) in pairs {
            if let Some(existing) = queues.iter().find(|q| q.param_id == param_id) {
                if let Ok(mut pts) = existing.points.lock() {
                    pts.push((0, value.clamp(0.0, 1.0)));
                }
            } else {
                queues.push(ComWrapper::new(ParamQueue {
                    param_id,
                    points: Mutex::new(vec![(0, value.clamp(0.0, 1.0))]),
                }));
            }
        }
        Self {
            queues: Mutex::new(queues),
        }
    }
}

impl Class for HostParameterChanges {
    type Interfaces = (IParameterChanges,);
}

impl IParameterChangesTrait for HostParameterChanges {
    #[allow(unsafe_code)]
    unsafe fn getParameterCount(&self) -> int32 {
        self.queues.lock().map(|g| g.len() as int32).unwrap_or(0)
    }

    #[allow(unsafe_code)]
    unsafe fn getParameterData(&self, index: int32) -> *mut IParamValueQueue {
        if index < 0 {
            return null_mut();
        }
        let Ok(guard) = self.queues.lock() else {
            return null_mut();
        };
        guard
            .get(index as usize)
            .and_then(|q| q.as_com_ref::<IParamValueQueue>())
            .map_or(null_mut(), |r| r.as_ptr())
    }

    #[allow(unsafe_code)]
    unsafe fn addParameterData(
        &self,
        id: *const ParamID,
        index: *mut int32,
    ) -> *mut IParamValueQueue {
        if id.is_null() {
            return null_mut();
        }
        let param_id = unsafe { *id };
        let Ok(mut guard) = self.queues.lock() else {
            return null_mut();
        };
        if let Some((i, existing)) = guard
            .iter()
            .enumerate()
            .find(|(_, q)| q.param_id == param_id)
        {
            if !index.is_null() {
                unsafe { *index = i as int32 };
            }
            return existing
                .as_com_ref::<IParamValueQueue>()
                .map_or(null_mut(), |r| r.as_ptr());
        }
        let idx = guard.len() as int32;
        guard.push(ComWrapper::new(ParamQueue {
            param_id,
            points: Mutex::new(Vec::new()),
        }));
        if !index.is_null() {
            unsafe { *index = idx };
        }
        guard
            .last()
            .and_then(|q| q.as_com_ref::<IParamValueQueue>())
            .map_or(null_mut(), |r| r.as_ptr())
    }
}

struct HostEventList {
    events: Mutex<Vec<Event>>,
}

impl HostEventList {
    fn from_midi(midi_events: &[PluginMidiEvent]) -> Self {
        let mut out = Vec::with_capacity(midi_events.len());
        for ev in midi_events {
            let status_hi = ev.status & 0xF0;
            let channel = i16::from(ev.status & 0x0F);
            let pitch = i16::from(ev.data1 & 0x7F);
            let vel = f32::from(ev.data2 & 0x7F) / 127.0;

            if status_hi == 0x90 && ev.data2 > 0 {
                out.push(Event {
                    busIndex: 0,
                    sampleOffset: ev.sample_offset as int32,
                    ppqPosition: 0.0,
                    flags: Event_::EventFlags_::kIsLive as u16,
                    r#type: Event_::EventTypes_::kNoteOnEvent as u16,
                    __field0: Event__type0 {
                        noteOn: NoteOnEvent {
                            channel,
                            pitch,
                            tuning: 0.0,
                            velocity: vel,
                            length: 0,
                            noteId: -1,
                        },
                    },
                });
            } else if status_hi == 0x80 || (status_hi == 0x90 && ev.data2 == 0) {
                out.push(Event {
                    busIndex: 0,
                    sampleOffset: ev.sample_offset as int32,
                    ppqPosition: 0.0,
                    flags: Event_::EventFlags_::kIsLive as u16,
                    r#type: Event_::EventTypes_::kNoteOffEvent as u16,
                    __field0: Event__type0 {
                        noteOff: NoteOffEvent {
                            channel,
                            pitch,
                            velocity: vel,
                            noteId: -1,
                            tuning: 0.0,
                        },
                    },
                });
            }
        }
        Self {
            events: Mutex::new(out),
        }
    }
}

impl Class for HostEventList {
    type Interfaces = (IEventList,);
}

impl IEventListTrait for HostEventList {
    #[allow(unsafe_code)]
    unsafe fn getEventCount(&self) -> int32 {
        self.events.lock().map(|g| g.len() as int32).unwrap_or(0)
    }

    #[allow(unsafe_code)]
    unsafe fn getEvent(&self, index: int32, e: *mut Event) -> tresult {
        if index < 0 || e.is_null() {
            return kInvalidArgument;
        }
        let Ok(guard) = self.events.lock() else {
            return kResultFalse;
        };
        let Some(&ev) = guard.get(index as usize) else {
            return kInvalidArgument;
        };
        unsafe { *e = ev };
        kResultOk
    }

    #[allow(unsafe_code)]
    unsafe fn addEvent(&self, e: *mut Event) -> tresult {
        if e.is_null() {
            return kInvalidArgument;
        }
        let Ok(mut guard) = self.events.lock() else {
            return kResultFalse;
        };
        guard.push(unsafe { *e });
        kResultOk
    }
}

// ============================================================================
// Active 64-bit VST3 plugin instance
// ============================================================================

/// Active 64-bit VST3 plugin instance hosted out-of-process.
///
/// Field declaration order ensures all COM objects and Win32 editor windows are dropped
/// BEFORE `_module` calls `ExitDll` and unloads the DLL.
pub struct Vst3Instance {
    editor: Option<FloatingEditorWindow>,
    plug_view: Option<ComPtr<IPlugView>>,
    controller: Option<ComPtr<IEditController>>,
    controller_is_separate: bool,
    processor: ComPtr<IAudioProcessor>,
    component: ComPtr<IComponent>,
    _host_app: ComWrapper<VirgoHostApp>,
    _component_handler: ComWrapper<VirgoComponentHandler>,
    pending_params: Vec<(u32, f64)>,
    sample_rate: f64,
    audio_in_busses: i32,
    audio_out_busses: i32,
    active: bool,
    processing: bool,
    _module: Vst3ModuleGuard,
}

impl Vst3Instance {
    pub fn new(
        path: &Path,
        plugin_id: &str,
        sample_rate: f64,
        max_frames: u32,
    ) -> Result<Self, String> {
        let dll_path = resolve_vst3_binary(path)?;
        let module = Vst3ModuleGuard::load(&dll_path)?;
        let factory = module.get_factory()?;

        let cid = resolve_class_cid(&factory, plugin_id)?;
        let host_app = ComWrapper::new(VirgoHostApp);
        let component_handler = ComWrapper::new(VirgoComponentHandler);

        let mut raw_comp: *mut c_void = null_mut();
        #[allow(unsafe_code)]
        // SAFETY: Creating `IComponent` from a factory-validated `cid`.
        let create_res = unsafe {
            factory.createInstance(
                cid.as_ptr().cast::<c_char>() as FIDString,
                IComponent::IID.as_ptr().cast::<c_char>() as FIDString,
                &mut raw_comp,
            )
        };
        if create_res != kResultOk || raw_comp.is_null() {
            return Err(format!(
                "VST3 createInstance(IComponent) failed for '{plugin_id}' (code {create_res:#x})"
            ));
        }
        #[allow(unsafe_code)]
        // SAFETY: `createInstance` returned an owned `IComponent` COM pointer.
        let component = unsafe { ComPtr::<IComponent>::from_raw(raw_comp.cast()) }
            .ok_or_else(|| "VST3 IComponent pointer was null".to_string())?;

        let host_unk_ptr = host_app
            .as_com_ref::<IHostApplication>()
            .map_or(null_mut(), |r| r.as_ptr().cast::<FUnknown>());

        #[allow(unsafe_code)]
        // SAFETY: Initializing component with a live `IHostApplication` pointer.
        let init_res = unsafe { component.initialize(host_unk_ptr) };
        if init_res != kResultOk {
            return Err(format!(
                "VST3 IComponent::initialize failed for '{plugin_id}' (code {init_res:#x})"
            ));
        }

        let processor = component
            .cast::<IAudioProcessor>()
            .ok_or_else(|| format!("VST3 plugin '{plugin_id}' does not implement IAudioProcessor"))?;

        let (controller, controller_is_separate) = if let Some(ctrl) = component.cast::<IEditController>() {
            (Some(ctrl), false)
        } else {
            let mut ctrl_cid: TUID = [0; 16];
            #[allow(unsafe_code)]
            // SAFETY: Querying paired controller class ID on initialized component.
            let got_cid = unsafe { component.getControllerClassId(&mut ctrl_cid) == kResultOk };
            if got_cid && ctrl_cid.iter().any(|&b| b != 0) {
                let mut raw_ctrl: *mut c_void = null_mut();
                #[allow(unsafe_code)]
                // SAFETY: Creating separate `IEditController` from `factory`.
                let res = unsafe {
                    factory.createInstance(
                        ctrl_cid.as_ptr().cast::<c_char>() as FIDString,
                        IEditController::IID.as_ptr().cast::<c_char>() as FIDString,
                        &mut raw_ctrl,
                    )
                };
                if res == kResultOk && !raw_ctrl.is_null() {
                    #[allow(unsafe_code)]
                    // SAFETY: `createInstance` returned an owned `IEditController` COM pointer.
                    if let Some(ctrl) = unsafe { ComPtr::<IEditController>::from_raw(raw_ctrl.cast()) }
                    {
                        #[allow(unsafe_code)]
                        // SAFETY: Initializing separate controller with host context.
                        let _ = unsafe { ctrl.initialize(host_unk_ptr) };
                        (Some(ctrl), true)
                    } else {
                        (None, false)
                    }
                } else {
                    (None, false)
                }
            } else {
                (None, false)
            }
        };

        if let Some(ref ctrl) = controller
            && let Some(handler_ref) = component_handler.as_com_ref::<IComponentHandler>()
        {
            #[allow(unsafe_code)]
            // SAFETY: `component_handler` stays alive for the lifetime of `Vst3Instance`.
            let _ = unsafe { ctrl.setComponentHandler(handler_ref.as_ptr()) };
        }

        #[allow(unsafe_code)]
        // SAFETY: Querying and activating main audio/event busses on initialized component.
        let (audio_in_busses, audio_out_busses) = unsafe {
            let in_audio = component.getBusCount(MediaTypes_::kAudio, BusDirections_::kInput);
            let out_audio = component.getBusCount(MediaTypes_::kAudio, BusDirections_::kOutput);
            let in_events = component.getBusCount(MediaTypes_::kEvent, BusDirections_::kInput);
            for i in 0..in_audio.min(2) {
                let _ = component.activateBus(MediaTypes_::kAudio, BusDirections_::kInput, i, 1);
            }
            for i in 0..out_audio.min(1) {
                let _ = component.activateBus(MediaTypes_::kAudio, BusDirections_::kOutput, i, 1);
            }
            if in_events > 0 {
                let _ = component.activateBus(MediaTypes_::kEvent, BusDirections_::kInput, 0, 1);
            }
            (in_audio.min(2), out_audio.min(1))
        };

        let sr = if sample_rate.is_finite() && sample_rate >= 8_000.0 {
            sample_rate
        } else {
            48_000.0
        };
        let mut setup = ProcessSetup {
            processMode: ProcessModes_::kRealtime,
            symbolicSampleSize: SymbolicSampleSizes_::kSample32,
            maxSamplesPerBlock: max_frames.clamp(1, 16_384) as int32,
            sampleRate: sr,
        };
        #[allow(unsafe_code)]
        // SAFETY: Standard VST3 activation sequence (`setupProcessing` -> `setActive` -> `setProcessing`).
        let (active, processing) = unsafe {
            let setup_res = processor.setupProcessing(&mut setup);
            if setup_res != kResultOk {
                return Err(format!(
                    "VST3 setupProcessing failed for '{plugin_id}' (code {setup_res:#x})"
                ));
            }
            let act_res = component.setActive(1);
            if act_res != kResultOk {
                return Err(format!(
                    "VST3 setActive(1) failed for '{plugin_id}' (code {act_res:#x})"
                ));
            }
            let proc_res = processor.setProcessing(1);
            (true, proc_res == kResultOk || proc_res == kNotImplemented)
        };

        drop(factory);
        Ok(Self {
            editor: None,
            plug_view: None,
            controller,
            controller_is_separate,
            processor,
            component,
            _host_app: host_app,
            _component_handler: component_handler,
            pending_params: Vec::new(),
            sample_rate: sr,
            audio_in_busses,
            audio_out_busses,
            active,
            processing,
            _module: module,
        })
    }

    #[must_use]
    pub fn has_gui(&self) -> bool {
        self.controller.is_some()
    }

    #[must_use]
    pub fn latency_samples(&self) -> u32 {
        #[allow(unsafe_code)]
        // SAFETY: `self.processor` is a live `IAudioProcessor`.
        unsafe {
            self.processor.getLatencySamples()
        }
    }

    #[must_use]
    pub fn get_params(&self) -> Vec<PluginParamInfo> {
        let Some(ref ctrl) = self.controller else {
            return Vec::new();
        };
        #[allow(unsafe_code)]
        // SAFETY: Querying parameter descriptors and normalized values on live `IEditController`.
        unsafe {
            let count = ctrl.getParameterCount().clamp(0, MAX_QUERIED_PARAMS);
            let mut out = Vec::with_capacity(count as usize);
            for idx in 0..count {
                let mut info = ParameterInfo {
                    id: 0,
                    title: [0; 128],
                    shortTitle: [0; 128],
                    units: [0; 128],
                    stepCount: 0,
                    defaultNormalizedValue: 0.0,
                    unitId: 0,
                    flags: 0,
                };
                if ctrl.getParameterInfo(idx, &mut info) != kResultOk {
                    continue;
                }
                if (info.flags & ParameterInfo_::ParameterFlags_::kIsHidden) != 0 {
                    continue;
                }
                let value = ctrl.getParamNormalized(info.id);
                let name = utf16_array_to_string(&info.title);
                let unit = utf16_array_to_string(&info.units);
                out.push(PluginParamInfo {
                    id: info.id,
                    name: if name.is_empty() {
                        format!("Param {}", info.id)
                    } else {
                        name
                    },
                    min: 0.0,
                    max: 1.0,
                    default_value: info.defaultNormalizedValue,
                    value,
                    unit,
                    automatable: (info.flags & ParameterInfo_::ParameterFlags_::kCanAutomate) != 0,
                });
            }
            out
        }
    }

    pub fn set_param(&mut self, param_id: u32, value: f64) -> Result<(), String> {
        if !value.is_finite() {
            return Err("Parameter value must be finite".to_string());
        }
        let norm = value.clamp(0.0, 1.0);
        if let Some(ref ctrl) = self.controller {
            #[allow(unsafe_code)]
            // SAFETY: Updating normalized parameter value on live `IEditController`.
            let _ = unsafe { ctrl.setParamNormalized(param_id, norm) };
        }
        self.pending_params.push((param_id, norm));
        Ok(())
    }

    pub fn save_state(&mut self) -> Result<Vec<u8>, String> {
        let comp_stream = ComWrapper::new(MemoryBStream::new());
        let Some(comp_stream_ref) = comp_stream.as_com_ref::<IBStream>() else {
            return Err("Failed to acquire IBStream COM reference".to_string());
        };
        #[allow(unsafe_code)]
        // SAFETY: Passing our valid `IBStream` to `IComponent::getState`.
        let comp_res = unsafe { self.component.getState(comp_stream_ref.as_ptr()) };
        if comp_res != kResultOk && comp_res != kNotImplemented {
            return Err(format!("VST3 IComponent::getState failed (code {comp_res:#x})"));
        }
        let comp_bytes = comp_stream.snapshot();

        let ctrl_bytes = if let Some(ref ctrl) = self.controller {
            let ctrl_stream = ComWrapper::new(MemoryBStream::new());
            if let Some(ctrl_ref) = ctrl_stream.as_com_ref::<IBStream>() {
                #[allow(unsafe_code)]
                // SAFETY: Passing our valid `IBStream` to `IEditController::getState`.
                let res = unsafe { ctrl.getState(ctrl_ref.as_ptr()) };
                if res == kResultOk {
                    ctrl_stream.snapshot()
                } else {
                    Vec::new()
                }
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };

        let mut out = Vec::with_capacity(12 + comp_bytes.len() + ctrl_bytes.len());
        out.extend_from_slice(&STATE_ENVELOPE_MAGIC);
        out.extend_from_slice(&(comp_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&comp_bytes);
        out.extend_from_slice(&(ctrl_bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&ctrl_bytes);
        Ok(out)
    }

    pub fn load_state(&mut self, bytes: &[u8]) -> Result<(), String> {
        let (comp_bytes, ctrl_bytes) = decode_vst3_state_envelope(bytes);

        let comp_stream = ComWrapper::new(MemoryBStream::from_bytes(comp_bytes.to_vec()));
        let Some(comp_stream_ref) = comp_stream.as_com_ref::<IBStream>() else {
            return Err("Failed to acquire IBStream COM reference".to_string());
        };
        #[allow(unsafe_code)]
        // SAFETY: Passing valid `IBStream` to `IComponent::setState`.
        let res = unsafe { self.component.setState(comp_stream_ref.as_ptr()) };
        if res != kResultOk && res != kNotImplemented {
            return Err(format!("VST3 IComponent::setState failed (code {res:#x})"));
        }

        if let Some(ref ctrl) = self.controller {
            comp_stream.rewind();
            #[allow(unsafe_code)]
            // SAFETY: Synchronizing controller with restored component state.
            let _ = unsafe { ctrl.setComponentState(comp_stream_ref.as_ptr()) };

            if !ctrl_bytes.is_empty() {
                let ctrl_stream = ComWrapper::new(MemoryBStream::from_bytes(ctrl_bytes.to_vec()));
                if let Some(ctrl_ref) = ctrl_stream.as_com_ref::<IBStream>() {
                    #[allow(unsafe_code)]
                    // SAFETY: Restoring separate controller state bytes.
                    let _ = unsafe { ctrl.setState(ctrl_ref.as_ptr()) };
                }
            }
        }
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
        let mut combined_params: Vec<(u32, f64)> = std::mem::take(&mut self.pending_params);
        for pc in param_changes {
            combined_params.push((pc.param_id, pc.value));
        }

        let in_param_changes = ComWrapper::new(HostParameterChanges::from_pairs(&combined_params));
        let out_param_changes = ComWrapper::new(HostParameterChanges::from_pairs(&[]));
        let in_event_list = ComWrapper::new(HostEventList::from_midi(midi_events));
        let out_event_list = ComWrapper::new(HostEventList::from_midi(&[]));

        let slices = shm.host_slices_mut().map_err(|e| e.to_string())?;
        let num_frames = slices.num_frames as int32;

        let mut in_main_ptrs = [slices.in_l.as_mut_ptr(), slices.in_r.as_mut_ptr()];
        let mut in_sc_ptrs = [slices.sc_l.as_mut_ptr(), slices.sc_r.as_mut_ptr()];
        let mut out_main_ptrs = [slices.out_l.as_mut_ptr(), slices.out_r.as_mut_ptr()];

        let mut input_busses = [
            AudioBusBuffers {
                numChannels: 2,
                silenceFlags: 0,
                __field0: AudioBusBuffers__type0 {
                    channelBuffers32: in_main_ptrs.as_mut_ptr(),
                },
            },
            AudioBusBuffers {
                numChannels: 2,
                silenceFlags: if slices.has_sidechain { 0 } else { 0b11 },
                __field0: AudioBusBuffers__type0 {
                    channelBuffers32: in_sc_ptrs.as_mut_ptr(),
                },
            },
        ];
        let mut output_busses = [AudioBusBuffers {
            numChannels: 2,
            silenceFlags: 0,
            __field0: AudioBusBuffers__type0 {
                channelBuffers32: out_main_ptrs.as_mut_ptr(),
            },
        }];

        let num_inputs = if self.audio_in_busses <= 0 {
            0
        } else if self.audio_in_busses >= 2 && slices.has_sidechain {
            2
        } else {
            1
        };
        let num_outputs = if self.audio_out_busses <= 0 { 0 } else { 1 };

        let safe_bpm = if bpm.is_finite() && bpm > 1.0 {
            bpm
        } else {
            120.0
        };
        let seconds = (sample_pos as f64) / self.sample_rate.max(1.0);
        let beats = seconds * safe_bpm / 60.0;
        let mut ctx_state = (ProcessContext_::StatesAndFlags_::kTempoValid
            | ProcessContext_::StatesAndFlags_::kTimeSigValid
            | ProcessContext_::StatesAndFlags_::kProjectTimeMusicValid
            | ProcessContext_::StatesAndFlags_::kBarPositionValid) as u32;
        if is_playing {
            ctx_state |= ProcessContext_::StatesAndFlags_::kPlaying as u32;
        }
        let mut context = ProcessContext {
            state: ctx_state,
            sampleRate: self.sample_rate,
            projectTimeSamples: sample_pos as int64,
            systemTime: 0,
            continousTimeSamples: sample_pos as int64,
            projectTimeMusic: beats,
            barPositionMusic: (beats / 4.0).floor() * 4.0,
            cycleStartMusic: 0.0,
            cycleEndMusic: 16.0,
            tempo: safe_bpm,
            timeSigNumerator: 4,
            timeSigDenominator: 4,
            chord: vst3::Steinberg::Vst::Chord {
                keyNote: 0,
                rootNote: 0,
                chordMask: 0,
            },
            smpteOffsetSubframes: 0,
            frameRate: FrameRate {
                framesPerSecond: 30,
                flags: 0,
            },
            samplesToNextClock: 0,
        };

        let mut data = ProcessData {
            processMode: ProcessModes_::kRealtime,
            symbolicSampleSize: SymbolicSampleSizes_::kSample32,
            numSamples: num_frames,
            numInputs: num_inputs,
            numOutputs: num_outputs,
            inputs: if num_inputs > 0 {
                input_busses.as_mut_ptr()
            } else {
                null_mut()
            },
            outputs: if num_outputs > 0 {
                output_busses.as_mut_ptr()
            } else {
                null_mut()
            },
            inputParameterChanges: in_param_changes
                .as_com_ref::<IParameterChanges>()
                .map_or(null_mut(), |r| r.as_ptr()),
            outputParameterChanges: out_param_changes
                .as_com_ref::<IParameterChanges>()
                .map_or(null_mut(), |r| r.as_ptr()),
            inputEvents: in_event_list
                .as_com_ref::<IEventList>()
                .map_or(null_mut(), |r| r.as_ptr()),
            outputEvents: out_event_list
                .as_com_ref::<IEventList>()
                .map_or(null_mut(), |r| r.as_ptr()),
            processContext: &mut context,
        };

        #[allow(unsafe_code)]
        // SAFETY: All channel buffer pointers, parameter queues, event lists, and process context
        // remain valid for the entire duration of `IAudioProcessor::process`.
        let res = unsafe { self.processor.process(&mut data) };
        if res != kResultOk {
            return Err(format!("VST3 IAudioProcessor::process failed (code {res:#x})"));
        }
        Ok(self.latency_samples())
    }

    pub fn open_editor(&mut self, title: &str) -> Result<(u32, u32), String> {
        if let Some(existing) = self.editor.as_ref()
            && existing.is_open()
        {
            return Ok(existing.size());
        }

        let ctrl = self
            .controller
            .as_ref()
            .ok_or_else(|| "VST3 plugin has no IEditController for GUI".to_string())?;

        #[allow(unsafe_code)]
        // SAFETY: Requesting standard editor view from live `IEditController`.
        let raw_view = unsafe { ctrl.createView(ViewType::kEditor) };
        #[allow(unsafe_code)]
        // SAFETY: `createView` returns an owned `IPlugView` COM pointer.
        let view = unsafe { ComPtr::<IPlugView>::from_raw(raw_view) }
            .ok_or_else(|| "VST3 plugin returned no editor IPlugView".to_string())?;

        #[allow(unsafe_code)]
        // SAFETY: Querying HWND platform support and preferred editor dimensions.
        let (supported, width, height) = unsafe {
            let ok = view.isPlatformTypeSupported(kPlatformTypeHWND) == kResultOk;
            let mut rect = ViewRect {
                left: 0,
                top: 0,
                right: 800,
                bottom: 600,
            };
            let _ = view.getSize(&mut rect);
            let w = (rect.right - rect.left).clamp(240, 3840) as u32;
            let h = (rect.bottom - rect.top).clamp(160, 2160) as u32;
            (ok, w, h)
        };
        if !supported {
            return Err("VST3 editor view does not support Win32 HWND".to_string());
        }

        let window = open_floating_window(title, width, height)?;
        let hwnd_ptr = window.hwnd_ptr();
        #[allow(unsafe_code)]
        // SAFETY: `window` stays alive in `self.editor` until `close_editor` calls `view.removed()`.
        let attach_res = unsafe { view.attached(hwnd_ptr, kPlatformTypeHWND) };
        if attach_res != kResultOk {
            close_floating_window(window);
            return Err(format!(
                "VST3 IPlugView::attached failed (code {attach_res:#x})"
            ));
        }
        let dims = window.size();
        self.plug_view = Some(view);
        self.editor = Some(window);
        Ok(dims)
    }

    pub fn close_editor(&mut self) {
        if let Some(view) = self.plug_view.take() {
            #[allow(unsafe_code)]
            // SAFETY: Detaching `IPlugView` before closing the parent HWND.
            unsafe {
                let _ = view.removed();
            }
        }
        if let Some(window) = self.editor.take() {
            close_floating_window(window);
        }
    }
}

impl Drop for Vst3Instance {
    fn drop(&mut self) {
        self.close_editor();
        #[allow(unsafe_code)]
        // SAFETY: Clean VST3 teardown sequence before COM pointers and DLL unload.
        unsafe {
            if self.processing {
                let _ = self.processor.setProcessing(0);
                self.processing = false;
            }
            if self.active {
                let _ = self.component.setActive(0);
                self.active = false;
            }
            if self.controller_is_separate
                && let Some(ref ctrl) = self.controller
            {
                let _ = ctrl.terminate();
            }
            let _ = self.component.terminate();
        }
    }
}

fn decode_vst3_state_envelope(bytes: &[u8]) -> (&[u8], &[u8]) {
    if bytes.len() >= 12 && bytes[0..4] == STATE_ENVELOPE_MAGIC {
        let comp_len = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
        let comp_end = 8usize.saturating_add(comp_len);
        if comp_end.saturating_add(4) <= bytes.len() {
            let ctrl_len = u32::from_le_bytes([
                bytes[comp_end],
                bytes[comp_end + 1],
                bytes[comp_end + 2],
                bytes[comp_end + 3],
            ]) as usize;
            let ctrl_start = comp_end + 4;
            let ctrl_end = ctrl_start.saturating_add(ctrl_len);
            if ctrl_end <= bytes.len() {
                return (&bytes[8..comp_end], &bytes[ctrl_start..ctrl_end]);
            }
        }
    }
    (bytes, &[])
}

fn resolve_class_cid(factory: &ComPtr<IPluginFactory>, plugin_id: &str) -> Result<TUID, String> {
    let target_upper = plugin_id.trim().to_ascii_uppercase();
    #[allow(unsafe_code)]
    // SAFETY: Querying class count on valid `IPluginFactory`.
    let count = unsafe { factory.countClasses() };
    for idx in 0..count.max(0) {
        let mut info = zeroed_class_info();
        #[allow(unsafe_code)]
        // SAFETY: Querying class info on valid `IPluginFactory`.
        if unsafe { factory.getClassInfo(idx, &mut info) } != kResultOk {
            continue;
        }
        let cat = char8_array_to_string(&info.category);
        if cat != AUDIO_MODULE_CATEGORY {
            continue;
        }
        let cid_hex = format_tuid_cid(&info.cid);
        let raw_hex = format_tuid_raw_hex(&info.cid);
        let name = char8_array_to_string(&info.name);
        if cid_hex == target_upper || raw_hex == target_upper || name.eq_ignore_ascii_case(plugin_id)
        {
            return Ok(info.cid);
        }
    }

    if let Some(parsed) = parse_tuid_cid(&target_upper) {
        return Ok(parsed);
    }

    Err(format!(
        "VST3 class '{plugin_id}' not found in plugin factory"
    ))
}

fn format_tuid_cid(cid: &TUID) -> String {
    let b: [u8; 16] = cid.map(|v| v as u8);
    #[cfg(target_os = "windows")]
    let (a, b_word, c, d) = (
        u32::from_le_bytes([b[0], b[1], b[2], b[3]]),
        (u32::from(u16::from_le_bytes([b[4], b[5]])) << 16)
            | u32::from(u16::from_le_bytes([b[6], b[7]])),
        u32::from_be_bytes([b[8], b[9], b[10], b[11]]),
        u32::from_be_bytes([b[12], b[13], b[14], b[15]]),
    );
    #[cfg(not(target_os = "windows"))]
    let (a, b_word, c, d) = (
        u32::from_be_bytes([b[0], b[1], b[2], b[3]]),
        u32::from_be_bytes([b[4], b[5], b[6], b[7]]),
        u32::from_be_bytes([b[8], b[9], b[10], b[11]]),
        u32::from_be_bytes([b[12], b[13], b[14], b[15]]),
    );
    format!("{a:08X}{b_word:08X}{c:08X}{d:08X}")
}

fn format_tuid_raw_hex(cid: &TUID) -> String {
    let mut s = String::with_capacity(32);
    for &byte in cid {
        use std::fmt::Write as _;
        let _ = write!(s, "{:02X}", byte as u8);
    }
    s
}

fn parse_tuid_cid(hex_str: &str) -> Option<TUID> {
    let clean: String = hex_str.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.len() != 32 {
        return None;
    }
    let a = u32::from_str_radix(clean.get(0..8)?, 16).ok()?;
    let b = u32::from_str_radix(clean.get(8..16)?, 16).ok()?;
    let c = u32::from_str_radix(clean.get(16..24)?, 16).ok()?;
    let d = u32::from_str_radix(clean.get(24..32)?, 16).ok()?;
    Some(vst3::uid(a, b, c, d))
}

fn char8_array_to_string(arr: &[char8]) -> String {
    let bytes: Vec<u8> = arr
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(cstr) = CStr::from_bytes_until_nul(&[bytes.as_slice(), &[0]].concat()) {
        return cstr.to_string_lossy().trim().to_string();
    }
    String::from_utf8_lossy(&bytes).trim().to_string()
}

fn utf16_array_to_string(arr: &[u16]) -> String {
    let len = arr.iter().position(|&c| c == 0).unwrap_or(arr.len());
    String::from_utf16_lossy(&arr[..len]).trim().to_string()
}

fn zeroed_factory_info() -> PFactoryInfo {
    PFactoryInfo {
        vendor: [0; 64],
        url: [0; 256],
        email: [0; 128],
        flags: 0,
    }
}

fn zeroed_class_info() -> PClassInfo {
    PClassInfo {
        cid: [0; 16],
        cardinality: 0,
        category: [0; 32],
        name: [0; 64],
    }
}

fn zeroed_class_info2() -> PClassInfo2 {
    PClassInfo2 {
        cid: [0; 16],
        cardinality: 0,
        category: [0; 32],
        name: [0; 64],
        classFlags: 0,
        subCategories: [0; 128],
        vendor: [0; 64],
        version: [0; 64],
        sdkVersion: [0; 64],
    }
}
