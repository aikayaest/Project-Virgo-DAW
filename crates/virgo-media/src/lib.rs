//! Pure-Rust Audio Codecs (WAV/FLAC/MP3/OGG/AAC), Waveform Peaks, DAW Interchange Exporters
//! (`.mid`, `.dawproject`, `.virgodaw`), and ElevenLabs TTS client for Virgo Studio v2.

pub mod comping;
pub mod daw_export;
pub mod decode;
pub mod elevenlabs;
pub mod encode;
pub mod error;
pub mod renderer;

pub use comping::{FlattenedCompResult, flatten_comp_clip};

pub use daw_export::{
    DawExportResult, PPQ, build_dawproject_bytes, build_mid_bytes, compute_project_total_beats,
    export_daw_package, export_daw_package_with_stems, export_dawproject,
    export_dawproject_with_stems, export_mid_file, export_virgodaw_archive, safe_filename,
};
pub use decode::{
    DecodedAudio, ImportedAudioAsset, compute_waveform_peaks, decode_audio_bytes,
    decode_audio_file, import_audio_bytes_to_project, resample_stereo,
};
pub use elevenlabs::{
    ELEVENLABS_BASE_URL, ElevenLabsTtsRequest, ElevenLabsVoice, list_elevenlabs_voices,
    list_elevenlabs_voices_with_base, mask_api_key, synthesize_elevenlabs_tts,
    synthesize_elevenlabs_tts_with_base,
};
pub use encode::{
    WavBitDepth, apply_gain_and_ceiling, encode_flac_bytes, encode_mp3_bytes, write_flac,
    write_mp3, write_wav,
};
pub use error::MediaError;
pub use renderer::{
    AudioAssetCache, AudioExportOptions, AudioExportResult, GraphRenderer, OFFLINE_BLOCK_FRAMES,
    OfflineRenderOptions, OfflineRenderResult, PluginBlockMidiEvent, PluginSlotProcessor,
    StemCollector, bounce_midi_clip_to_wav, export_project_audio,
    export_project_audio_with_plugins, render_project_offline, render_project_offline_cached,
    render_project_offline_with_plugins, render_project_offline_with_plugins_cached,
    render_single_track_freeze,
};

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
    use midly::{Format, MetaMessage, MidiMessage, Smf, Timing, TrackEventKind};
    use quick_xml::Reader;
    use quick_xml::events::Event as XmlEvent;
    use std::f32::consts::TAU;
    use std::fs::{self, File};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;
    use tempfile::tempdir;
    use virgo_model::starter::build_starter_project;
    use virgo_model::{AutomationLane, AutomationPoint, Clip, ProjectState, Track};
    use zip::ZipArchive;

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    fn generate_stereo_sine(
        sample_rate: u32,
        duration_sec: f32,
        freq_l: f32,
        freq_r: f32,
        amp: f32,
    ) -> DecodedAudio {
        let frames = (sample_rate as f32 * duration_sec).round() as usize;
        let mut left = Vec::with_capacity(frames);
        let mut right = Vec::with_capacity(frames);
        for i in 0..frames {
            let t = (i as f32) / (sample_rate as f32);
            left.push((TAU * freq_l * t).sin() * amp);
            right.push((TAU * freq_r * t).sin() * amp);
        }
        DecodedAudio::new(sample_rate, left, right)
    }

    /// Measure DFT magnitude at a target frequency (Goertzel-style single-bin correlation).
    fn dft_magnitude_at(samples: &[f32], sample_rate: u32, freq_hz: f32) -> f32 {
        if samples.is_empty() || sample_rate == 0 {
            return 0.0;
        }
        let omega = TAU * freq_hz / (sample_rate as f32);
        let mut re = 0.0_f64;
        let mut im = 0.0_f64;
        for (i, &s) in samples.iter().enumerate() {
            let angle = f64::from(omega) * (i as f64);
            re += f64::from(s) * angle.cos();
            im -= f64::from(s) * angle.sin();
        }
        ((re * re + im * im).sqrt() * 2.0 / (samples.len() as f64)) as f32
    }

    fn rms(samples: &[f32]) -> f32 {
        if samples.is_empty() {
            return 0.0;
        }
        let sum_sq: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
        (sum_sq / samples.len() as f64).sqrt() as f32
    }

    #[test]
    fn wav_16_24_32f_round_trip() -> TestResult {
        let tmp = tempdir()?;
        let src = generate_stereo_sine(48_000, 0.25, 440.0, 660.0, 0.7);

        for (name, depth, max_err) in [
            ("out16.wav", WavBitDepth::Pcm16, 1.5e-4_f32),
            ("out24.wav", WavBitDepth::Pcm24, 2.0e-6_f32),
            ("out32f.wav", WavBitDepth::Float32, 1.0e-7_f32),
        ] {
            let path = tmp.path().join(name);
            write_wav(&path, &src.left, &src.right, src.sample_rate, depth)?;

            let dec_file = decode_audio_file(&path)?;
            assert_eq!(dec_file.sample_rate, 48_000);
            assert_eq!(dec_file.len(), src.len());
            assert!((dec_file.duration_sec() - 0.25).abs() < 1e-4);

            let max_diff_l = src
                .left
                .iter()
                .zip(dec_file.left.iter())
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f32, f32::max);
            let max_diff_r = src
                .right
                .iter()
                .zip(dec_file.right.iter())
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f32, f32::max);
            assert!(
                max_diff_l <= max_err,
                "{name}: left max diff {max_diff_l} > {max_err}"
            );
            assert!(
                max_diff_r <= max_err,
                "{name}: right max diff {max_diff_r} > {max_err}"
            );

            // Also verify bytes decoder path
            let raw = fs::read(&path)?;
            let dec_bytes = decode_audio_bytes(&raw, Some("wav"))?;
            assert_eq!(dec_bytes.len(), src.len());
        }

        Ok(())
    }

    #[test]
    fn flac_16_and_24_bit_encode_symphonia_decode_round_trip() -> TestResult {
        let tmp = tempdir()?;
        let src = generate_stereo_sine(44_100, 0.3, 440.0, 880.0, 0.65);

        for (bits, tol) in [(16_u8, 1.5e-4_f32), (24_u8, 2.0e-6_f32)] {
            let path = tmp.path().join(format!("tone_{bits}.flac"));
            write_flac(&path, &src.left, &src.right, src.sample_rate, bits)?;

            let decoded = decode_audio_file(&path)?;
            assert_eq!(decoded.sample_rate, 44_100);
            assert_eq!(decoded.len(), src.len());

            let max_diff_l = src
                .left
                .iter()
                .zip(decoded.left.iter())
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f32, f32::max);
            let max_diff_r = src
                .right
                .iter()
                .zip(decoded.right.iter())
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f32, f32::max);
            assert!(
                max_diff_l <= tol,
                "FLAC {bits}-bit left diff {max_diff_l} exceeded {tol}"
            );
            assert!(
                max_diff_r <= tol,
                "FLAC {bits}-bit right diff {max_diff_r} exceeded {tol}"
            );
        }

        Ok(())
    }

    #[test]
    fn mp3_320kbps_encode_symphonia_decode_preserves_pitch_and_energy() -> TestResult {
        let tmp = tempdir()?;
        let sr = 44_100;
        let src = generate_stereo_sine(sr, 0.8, 440.0, 660.0, 0.6);
        let path = tmp.path().join("tone_320k.mp3");

        write_mp3(&path, &src.left, &src.right, sr, 320)?;
        let file_len = fs::metadata(&path)?.len();
        assert!(file_len > 10_000, "MP3 output unexpectedly small: {file_len}");

        let decoded = decode_audio_file(&path)?;
        assert_eq!(decoded.sample_rate, sr);
        assert!(
            decoded.len() >= (sr as usize) / 2,
            "Decoded MP3 too short: {}",
            decoded.len()
        );

        // Trim edges slightly to avoid MP3 encoder/decoder priming transients.
        let start = decoded.len() / 6;
        let end = (decoded.len() * 5) / 6;
        let mid_l = &decoded.left[start..end];
        let mid_r = &decoded.right[start..end];

        let rms_l = rms(mid_l);
        let rms_r = rms(mid_r);
        let expected_rms = 0.6 / std::f32::consts::SQRT_2;
        assert!(
            rms_l > expected_rms * 0.6 && rms_l < expected_rms * 1.35,
            "MP3 left RMS {rms_l} far from expected {expected_rms}"
        );
        assert!(
            rms_r > expected_rms * 0.6 && rms_r < expected_rms * 1.35,
            "MP3 right RMS {rms_r} far from expected {expected_rms}"
        );

        // Dominant pitch check: 440 Hz on left, 660 Hz on right, low crosstalk/off-pitch energy.
        let mag_l_440 = dft_magnitude_at(mid_l, sr, 440.0);
        let mag_l_1000 = dft_magnitude_at(mid_l, sr, 1000.0);
        let mag_r_660 = dft_magnitude_at(mid_r, sr, 660.0);
        let mag_r_1000 = dft_magnitude_at(mid_r, sr, 1000.0);

        assert!(
            mag_l_440 > 0.35 && mag_l_440 > mag_l_1000 * 15.0,
            "Left channel did not preserve 440 Hz tone: 440Hz={mag_l_440}, 1000Hz={mag_l_1000}"
        );
        assert!(
            mag_r_660 > 0.35 && mag_r_660 > mag_r_1000 * 15.0,
            "Right channel did not preserve 660 Hz tone: 660Hz={mag_r_660}, 1000Hz={mag_r_1000}"
        );

        Ok(())
    }

    #[test]
    fn stereo_resampler_preserves_duration_and_frequency() {
        let src = generate_stereo_sine(44_100, 0.5, 440.0, 554.37, 0.8);
        let up = resample_stereo(&src, 48_000);
        assert_eq!(up.sample_rate, 48_000);
        assert!((up.duration_sec() - 0.5).abs() < 1e-3);

        // Check pitch integrity in the steady middle region.
        let mid_l = &up.left[2000..up.len() - 2000];
        let mid_r = &up.right[2000..up.len() - 2000];
        let mag_l = dft_magnitude_at(mid_l, 48_000, 440.0);
        let mag_r = dft_magnitude_at(mid_r, 48_000, 554.37);
        assert!(
            (mag_l - 0.8).abs() < 0.03,
            "Upsampled 440 Hz magnitude drifted: {mag_l}"
        );
        assert!(
            (mag_r - 0.8).abs() < 0.03,
            "Upsampled 554.37 Hz magnitude drifted: {mag_r}"
        );

        // Downsample back to 22050 Hz and verify duration & tone preservation.
        let down = resample_stereo(&up, 22_050);
        assert_eq!(down.sample_rate, 22_050);
        assert!((down.duration_sec() - 0.5).abs() < 2e-3);
        let dmid_l = &down.left[1000..down.len() - 1000];
        let dmag_l = dft_magnitude_at(dmid_l, 22_050, 440.0);
        assert!(
            (dmag_l - 0.8).abs() < 0.04,
            "Downsampled 440 Hz magnitude drifted: {dmag_l}"
        );
    }

    #[test]
    fn waveform_peaks_normalized_and_monotonic_on_ramp() {
        // Silence -> all zeros
        let zeros = vec![0.0_f32; 1024];
        let silent_peaks = compute_waveform_peaks(&zeros, &zeros, 64);
        assert_eq!(silent_peaks.len(), 64);
        assert!(silent_peaks.iter().all(|&p| p == 0.0));

        // Linear ramp from 0.0 to 1.0 -> monotonically rising peaks in [0, 1]
        let ramp: Vec<f32> = (0..2400).map(|i| i as f32 / 2400.0).collect();
        let peaks = compute_waveform_peaks(&ramp, &ramp, 240);
        assert_eq!(peaks.len(), 240);
        assert!(peaks.iter().all(|&p| (0.0..=1.0).contains(&p)));
        assert!(peaks[239] > 0.99);
        assert!(peaks[0] < 0.02);
        for w in peaks.windows(2) {
            assert!(w[1] >= w[0]);
        }

        // Overshoot (> 1.0) gets normalized strictly into [0, 1]
        let hot = vec![0.5_f32, 2.0_f32, -1.0_f32, 0.25_f32];
        let hot_peaks = compute_waveform_peaks(&hot, &hot, 4);
        assert!(hot_peaks.iter().all(|&p| (0.0..=1.0).contains(&p)));
        assert!((hot_peaks[1] - 1.0).abs() < 1e-6);
        assert!((hot_peaks[2] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn gain_and_ceiling_limiter_enforces_brickwall_smoothly() {
        let mut audio = generate_stereo_sine(44_100, 0.2, 440.0, 440.0, 0.5);
        // Apply +12 dB gain (peaks would reach ~2.0) with 0.891 (-1 dBTP) ceiling
        let ceiling = 0.891_f32;
        apply_gain_and_ceiling(&mut audio.left, &mut audio.right, 12.0, ceiling);

        let max_l = audio.left.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
        let max_r = audio.right.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
        assert!(max_l <= ceiling + 1e-6, "Left exceeded ceiling: {max_l}");
        assert!(max_r <= ceiling + 1e-6, "Right exceeded ceiling: {max_r}");
        assert!(max_l > ceiling * 0.85, "Limiter over-attenuated signal: {max_l}");

        // Below-knee transparency check
        let mut quiet = generate_stereo_sine(44_100, 0.05, 440.0, 440.0, 0.2);
        let expected_peak = 0.2 * 10.0_f32.powf(6.0 / 20.0); // ~0.399 < 0.85 * 0.995
        apply_gain_and_ceiling(&mut quiet.left, &mut quiet.right, 6.0, 0.995);
        let q_max = quiet.left.iter().map(|s| s.abs()).fold(0.0_f32, f32::max);
        assert!((q_max - expected_peak).abs() < 1e-3);
    }

    #[test]
    fn import_audio_bytes_writes_24bit_wav_and_computes_peaks() -> TestResult {
        let tmp = tempdir()?;
        let src = generate_stereo_sine(48_000, 0.2, 523.25, 659.25, 0.6);
        let mp3_bytes = encode_mp3_bytes(&src.left, &src.right, 48_000, 192)?;
        let data_uri = format!("data:audio/mpeg;base64,{}", BASE64_STANDARD.encode(&mp3_bytes));

        let imported = import_audio_bytes_to_project(
            tmp.path(),
            &data_uri,
            "../../evil/My Vocal Take.mp3",
            44_100,
        )?;

        assert!(imported.relative_path.starts_with("assets/audio/My_Vocal_Take_"));
        assert!(imported.relative_path.ends_with(".wav"));
        assert!(imported.absolute_path.is_file());
        assert!(imported.absolute_path.starts_with(tmp.path().join("assets").join("audio")));
        assert_eq!(imported.sample_rate, 44_100);
        assert!(imported.duration_sec > 0.15);
        assert!(!imported.waveform_peaks.is_empty());
        assert!(imported.waveform_peaks.iter().all(|&p| (0.0..=1.0).contains(&p)));

        // Verify saved file is genuinely 24-bit stereo WAV at 44100 Hz.
        let reader = hound::WavReader::open(&imported.absolute_path)?;
        assert_eq!(reader.spec().bits_per_sample, 24);
        assert_eq!(reader.spec().channels, 2);
        assert_eq!(reader.spec().sample_rate, 44_100);

        Ok(())
    }

    #[test]
    fn midi_smf_export_parses_cleanly_with_midly() -> TestResult {
        let tmp = tempdir()?;
        let proj = build_starter_project("Neon Horizon", "Synthpop", Some(124.0), Some("A"), Some("minor"), true);
        let mid_path = tmp.path().join("neon.mid");

        export_mid_file(&proj, &mid_path)?;
        let bytes = fs::read(&mid_path)?;
        let smf = Smf::parse(&bytes)?;

        assert_eq!(smf.header.format, Format::Parallel);
        assert_eq!(smf.header.timing, Timing::Metrical(midly::num::u15::new(PPQ)));
        assert!(smf.tracks.len() >= 2);

        // Verify Track 0 conductor meta events
        let conductor = &smf.tracks[0];
        let has_tempo = conductor
            .iter()
            .any(|ev| matches!(ev.kind, TrackEventKind::Meta(MetaMessage::Tempo(_))));
        let has_ts = conductor
            .iter()
            .any(|ev| matches!(ev.kind, TrackEventKind::Meta(MetaMessage::TimeSignature(4, 2, 24, 8))));
        let has_key = conductor
            .iter()
            .any(|ev| matches!(ev.kind, TrackEventKind::Meta(MetaMessage::KeySignature(0, true))));
        assert!(has_tempo, "Conductor missing Tempo meta event");
        assert!(has_ts, "Conductor missing TimeSignature meta event");
        assert!(has_key, "Conductor missing KeySignature meta event");

        // Verify drum channel 9 has NoteOn/NoteOff pairs & total notes > 0
        let mut drum_note_ons = 0usize;
        let mut drum_note_offs = 0usize;
        let mut melodic_note_ons = 0usize;

        for track in &smf.tracks[1..] {
            for ev in track {
                if let TrackEventKind::Midi { channel, message } = ev.kind {
                    match message {
                        MidiMessage::NoteOn { .. } => {
                            if channel.as_int() == 9 {
                                drum_note_ons += 1;
                            } else {
                                melodic_note_ons += 1;
                            }
                        }
                        MidiMessage::NoteOff { .. } if channel.as_int() == 9 => {
                            drum_note_offs += 1;
                        }
                        _ => {}
                    }
                }
            }
        }

        assert!(drum_note_ons > 0, "Expected drum hits on MIDI channel 9");
        assert_eq!(drum_note_ons, drum_note_offs, "Unmatched drum noteOn/noteOff");
        assert!(melodic_note_ons > 0, "Expected melodic MIDI notes");

        Ok(())
    }

    #[test]
    fn dawproject_and_virgodaw_and_package_exports_verify_zip_xml_and_sha256() -> TestResult {
        let tmp = tempdir()?;
        let project_dir = tmp.path().join("project");
        let output_dir = tmp.path().join("exports");
        let audio_dir = project_dir.join("assets").join("audio");
        fs::create_dir_all(&audio_dir)?;

        // Write a real 24-bit WAV audio asset into project_dir/assets/audio/
        let vocal_wav = audio_dir.join("lead_vocal.wav");
        let tone = generate_stereo_sine(44_100, 0.25, 440.0, 440.0, 0.5);
        write_wav(&vocal_wav, &tone.left, &tone.right, 44_100, WavBitDepth::Pcm24)?;

        let mut proj: ProjectState =
            build_starter_project("Starlight & Echoes", "Synthpop", Some(120.0), Some("C"), Some("minor"), true);

        // Add an audio track with volume automation so both XML audio clips & automation curves are exercised!
        let mut audio_trk = Track {
            id: "trk_vocal_1".into(),
            name: "Lead Vocal".into(),
            track_type: "audio".into(),
            bus: "vocals".into(),
            ..Track::default()
        };
        audio_trk.instrument.engine = "audio".into();
        audio_trk.clips.push(Clip {
            id: "clip_voc_1".into(),
            name: "Chorus Hook".into(),
            clip_type: "audio".into(),
            start_beat: 0.0,
            duration_beats: 4.0,
            raw_audio_path: Some("assets/audio/lead_vocal.wav".into()),
            use_processed: false,
            ..Clip::default()
        });
        audio_trk.automation.push(AutomationLane {
            id: "auto_vol_1".into(),
            target: "volume".into(),
            enabled: true,
            points: vec![
                AutomationPoint { beat: 0.0, value: 0.5, curve: 0.0 },
                AutomationPoint { beat: 4.0, value: 0.9, curve: 0.0 },
            ],
        });
        proj.tracks.push(audio_trk);

        // Export all formats via export_daw_package
        let res = export_daw_package(
            &proj,
            &project_dir,
            &output_dir,
            "all",
            true,
            Some("Starlight Export"),
        )?;

        assert_eq!(res.format, "all");
        let mid_path = res.midi_path.ok_or("missing midi_path")?;
        let dp_path = res.dawproject_path.ok_or("missing dawproject_path")?;
        let v_path = res.virgodaw_path.ok_or("missing virgodaw_path")?;
        assert!(mid_path.is_file());
        assert!(dp_path.is_file());
        assert!(v_path.is_file());

        // 1. Validate `.dawproject` ZIP contents & well-formed XML via `quick-xml` Reader
        {
            let file = File::open(&dp_path)?;
            let mut archive = ZipArchive::new(file)?;
            let mut has_embedded_wav = false;
            for i in 0..archive.len() {
                let name = archive.by_index(i)?.name().to_string();
                if name.starts_with("audio/") && name.ends_with(".wav") {
                    has_embedded_wav = true;
                }
            }
            assert!(has_embedded_wav, "Expected embedded audio WAV inside .dawproject");

            let mut meta_xml = String::new();
            archive.by_name("metadata.xml")?.read_to_string(&mut meta_xml)?;
            assert!(meta_xml.contains("Starlight &amp; Echoes"));
            validate_xml_well_formed(&meta_xml)?;

            let mut proj_xml = String::new();
            archive.by_name("project.xml")?.read_to_string(&mut proj_xml)?;
            assert!(proj_xml.contains("<Project version=\"1.0\">"));
            assert!(proj_xml.contains("<Tempo"));
            assert!(proj_xml.contains("<RealPoint"));
            assert!(proj_xml.contains("<Audio"));
            assert!(proj_xml.contains("<Notes>"));
            validate_xml_well_formed(&proj_xml)?;
        }

        // 2. Validate `.virgodaw` ZIP bundle (`project.json`, `assets/audio/*`, `manifest.json` + SHA-256)
        {
            let file = File::open(&v_path)?;
            let mut archive = ZipArchive::new(file)?;

            let mut proj_json = String::new();
            archive.by_name("project.json")?.read_to_string(&mut proj_json)?;
            let parsed_proj: ProjectState = serde_json::from_str(&proj_json)?;
            assert_eq!(parsed_proj.name, "Starlight & Echoes");
            assert_eq!(parsed_proj.tracks.len(), proj.tracks.len());

            let mut manifest_json = String::new();
            archive.by_name("manifest.json")?.read_to_string(&mut manifest_json)?;
            let manifest: serde_json::Value = serde_json::from_str(&manifest_json)?;
            assert_eq!(manifest["format"], "virgo-daw-bundle");
            assert_eq!(manifest["extension"], ".virgodaw");
            let sha_map = manifest["sha256"]
                .as_object()
                .ok_or("manifest.sha256 missing")?;
            assert!(sha_map.contains_key("project.json"));

            // Verify every listed SHA-256 matches the actual bytes inside the archive!
            let mut found_audio_asset = false;
            for (entry_name, expected_hash_val) in sha_map {
                let expected = expected_hash_val
                    .as_str()
                    .ok_or("non-string sha256 entry")?;
                let mut bytes = Vec::new();
                archive.by_name(entry_name)?.read_to_end(&mut bytes)?;
                let actual = daw_export::sha256_hex(&bytes);
                assert_eq!(actual, expected, "SHA-256 mismatch for {entry_name}");
                if entry_name.starts_with("assets/audio/") {
                    found_audio_asset = true;
                }
            }
            assert!(found_audio_asset, "Expected assets/audio/* inside .virgodaw");
        }

        Ok(())
    }

    fn validate_xml_well_formed(xml: &str) -> TestResult {
        let mut reader = Reader::from_str(xml);
        let mut depth: usize = 0;
        let mut saw_root = false;
        loop {
            match reader.read_event()? {
                XmlEvent::Start(_) => {
                    depth += 1;
                    saw_root = true;
                }
                XmlEvent::End(_) => {
                    depth = depth.checked_sub(1).ok_or("Unmatched XML closing tag")?;
                }
                XmlEvent::Empty(_) => {
                    saw_root = true;
                }
                XmlEvent::Eof => break,
                _ => {}
            }
        }
        assert!(saw_root, "XML document had no elements");
        assert_eq!(depth, 0, "XML tags did not balance cleanly");
        Ok(())
    }

    #[test]
    fn sha256_matches_nist_fips_180_4_vectors() {
        assert_eq!(
            daw_export::sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            daw_export::sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            daw_export::sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn elevenlabs_client_masks_keys_snaps_v3_stability_and_roundtrips_mock_http() -> TestResult {
        assert_eq!(mask_api_key(""), "");
        assert_eq!(mask_api_key("short"), "*****");
        assert_eq!(mask_api_key("sk_1234567890abcd"), "sk_1...abcd");

        // Verify Eleven v3 discrete TTD stability snapping (0.0, 0.5, 1.0)
        let req_v3 = ElevenLabsTtsRequest {
            text: "Hello Virgo".into(),
            voice_id: "voice_abc".into(),
            model_id: "eleven_v3".into(),
            stability: 0.72,
            similarity_boost: 0.8,
            style: 0.4,
            speed: 1.5, // clamped to 1.2
            target_sample_rate: 44_100,
        };
        let payload_v3 = elevenlabs::build_tts_request_body(&req_v3);
        assert_eq!(payload_v3["voice_settings"]["stability"], 0.5);
        assert!(payload_v3["voice_settings"].get("style").is_none());
        let speed_v3 = payload_v3["voice_settings"]["speed"]
            .as_f64()
            .ok_or("missing speed")?;
        assert!((speed_v3 - 1.2).abs() < 1e-5);

        // Prepare real MP3 bytes for mock TTS response
        let mock_audio = generate_stereo_sine(44_100, 0.3, 440.0, 440.0, 0.5);
        let mock_mp3 = encode_mp3_bytes(&mock_audio.left, &mock_audio.right, 44_100, 192)?;

        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let base_url = format!("http://{addr}/v1");
        let mp3_for_server = mock_mp3.clone();

        let server = thread::spawn(move || {
            // Serve 3 requests: GET /voices (200), GET /voices (401), POST /text-to-speech (200)
            for _ in 0..3 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                // Read complete HTTP request (headers + optional Content-Length body)
                // so closing the socket never triggers a Windows TCP RST while client writes.
                let mut req_bytes = Vec::new();
                let mut chunk = [0_u8; 2048];
                let mut header_end: Option<usize> = None;
                let mut content_len: usize = 0;

                while let Ok(n) = stream.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    req_bytes.extend_from_slice(&chunk[..n]);
                    if header_end.is_none()
                        && let Some(pos) = req_bytes.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        let end = pos + 4;
                        header_end = Some(end);
                        let headers_str = String::from_utf8_lossy(&req_bytes[..end]);
                        for line in headers_str.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.trim().eq_ignore_ascii_case("content-length")
                            {
                                content_len = v.trim().parse::<usize>().unwrap_or(0);
                            }
                        }
                    }
                    if let Some(end) = header_end
                        && req_bytes.len() >= end + content_len
                    {
                        break;
                    }
                }

                let req_str = String::from_utf8_lossy(&req_bytes);

                if req_str.contains("bad_key") {
                    let resp = b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 12\r\nConnection: close\r\n\r\nUnauthorized";
                    let _ = stream.write_all(resp);
                } else if req_str.starts_with("GET /v1/voices") {
                    let body = br#"{"voices":[{"voice_id":"v1","name":"Aria","category":"premade","labels":{"accent":"american","gender":"female","extra":null},"preview_url":"https://example.com/aria.mp3"}]}"#;
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(header.as_bytes());
                    let _ = stream.write_all(body);
                } else if req_str.starts_with("POST /v1/text-to-speech/v1") {
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        mp3_for_server.len()
                    );
                    let _ = stream.write_all(header.as_bytes());
                    let _ = stream.write_all(&mp3_for_server);
                }
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Write);
            }
        });

        // 1. Voice list succeeds and handles null label entries gracefully
        let voices = list_elevenlabs_voices_with_base(&base_url, "test_api_key")?;
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].voice_id, "v1");
        assert_eq!(voices[0].name, "Aria");
        assert_eq!(voices[0].accent(), "american");
        assert_eq!(voices[0].gender(), "female");

        // 2. Unauthorized 401 maps to MediaError::Unauthorized
        let err = list_elevenlabs_voices_with_base(&base_url, "bad_key");
        assert!(matches!(err, Err(MediaError::Unauthorized(_))));

        // 3. TTS synthesizes -> decodes MP3 -> writes 24-bit WAV
        let tmp = tempdir()?;
        let dest_wav = tmp.path().join("tts_out.wav");
        let tts_req = ElevenLabsTtsRequest {
            text: "Virgo Studio".into(),
            voice_id: "v1".into(),
            ..ElevenLabsTtsRequest::default()
        };
        let decoded = synthesize_elevenlabs_tts_with_base(&base_url, "test_api_key", &tts_req, &dest_wav)?;
        assert!(dest_wav.is_file());
        assert_eq!(decoded.sample_rate, 44_100);
        assert!(decoded.len() > 5_000);
        assert!(rms(&decoded.left) > 0.1);

        let wav_reader = hound::WavReader::open(&dest_wav)?;
        assert_eq!(wav_reader.spec().bits_per_sample, 24);
        assert_eq!(wav_reader.spec().channels, 2);

        let _ = server.join();
        Ok(())
    }
}
