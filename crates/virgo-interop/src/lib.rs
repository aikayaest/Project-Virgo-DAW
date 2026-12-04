//! Pure-Rust DAW project importers (`.dawproject` v1.0, `.mid` SMF, `.als` Ableton Live,
//! `.flp` FL Studio) with structured dropped-device warning reports.

pub mod als_import;
pub mod dawproject_import;
pub mod error;
pub mod flp_import;
pub mod midi_import;
pub mod report;

use std::path::Path;

pub use als_import::{import_als_bytes, import_als_file};
pub use dawproject_import::{import_dawproject_bytes, import_dawproject_file};
pub use error::InteropError;
pub use flp_import::{import_flp_bytes, import_flp_file};
pub use midi_import::{import_mid_bytes, import_mid_file};
pub use report::{ImportReport, ImportWarning};

/// Unified external DAW project importer auto-detecting `.dawproject`, `.mid`/`.midi`,
/// `.als` (Ableton Live), and `.flp` (FL Studio).
///
/// When importing `.dawproject` archives, `dest_audio_dir` controls where embedded `audio/*`
/// assets are safely extracted (with strict path-traversal rejection).
pub fn import_external_project(
    path: &Path,
    dest_audio_dir: Option<&Path>,
) -> Result<ImportReport, InteropError> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);

    match ext.as_deref() {
        Some("dawproject") => import_dawproject_file(path, dest_audio_dir),
        Some("mid" | "midi" | "smf") => import_mid_file(path),
        Some("als") => import_als_file(path),
        Some("flp") => import_flp_file(path),
        Some(other) => Err(InteropError::UnsupportedFormat(format!(
            "Unsupported extension '.{other}' (supported: .dawproject, .mid, .midi, .als, .flp)"
        ))),
        None => Err(InteropError::UnsupportedFormat(format!(
            "Missing file extension on '{}' (supported: .dawproject, .mid, .midi, .als, .flp)",
            path.display()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::GzEncoder;
    use midly::num::{u4, u7, u15, u24, u28};
    use midly::{Format, Header, MetaMessage, MidiMessage, Smf, Timing, TrackEvent, TrackEventKind};
    use std::f32::consts::TAU;
    use std::fs;
    use std::io::{Cursor, Write};
    use tempfile::tempdir;
    use virgo_media::{WavBitDepth, build_dawproject_bytes, build_mid_bytes, write_wav};
    use virgo_model::starter::build_starter_project;
    use virgo_model::{
        AutomationLane, AutomationPoint, Clip, MidiNote, ProjectState, TempoCurve, Track,
    };
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    fn generate_sine_wav(path: &Path, sr: u32, duration_sec: f32) -> TestResult {
        let frames = (sr as f32 * duration_sec).round() as usize;
        let mut left = Vec::with_capacity(frames);
        let mut right = Vec::with_capacity(frames);
        for i in 0..frames {
            let t = (i as f32) / (sr as f32);
            left.push((TAU * 440.0 * t).sin() * 0.6);
            right.push((TAU * 554.37 * t).sin() * 0.6);
        }
        write_wav(path, &left, &right, sr, WavBitDepth::Pcm24)?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // 1. LOSSLESS .MID EXPORT -> IMPORT ROUND-TRIP + DYNAMIC TEMPO / TIME-SIG
    // -----------------------------------------------------------------------

    #[test]
    fn midi_export_import_round_trip_preserves_bpm_tracks_pitches_and_timings() -> TestResult {
        let mut proj = build_starter_project(
            "Midnight Arcade",
            "Synthpop",
            Some(124.0),
            Some("A"),
            Some("minor"),
            true,
        );
        // Set distinctive volume & pan on the second track so CC7/CC10 round-trip is verified.
        if let Some(trk) = proj.tracks.get_mut(1) {
            trk.volume = 0.75;
            trk.pan = -0.5;
        }

        let expected_non_audio_tracks = proj
            .tracks
            .iter()
            .filter(|t| t.track_type != "audio" && t.instrument.engine != "audio")
            .count();

        // Capture original note pitches and absolute start beats on melodic tracks (tracks 1..).
        let mut orig_melodic_notes: Vec<(i32, f64)> = proj
            .tracks
            .iter()
            .filter(|t| t.track_type != "drums" && t.track_type != "audio")
            .flat_map(|t| t.clips.iter())
            .flat_map(|c| {
                c.notes
                    .iter()
                    .map(move |n| (n.pitch, c.start_beat + n.start_beat))
            })
            .collect();
        orig_melodic_notes.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

        let mid_bytes = build_mid_bytes(&proj)?;
        let report = import_mid_bytes(&mid_bytes, "fallback")?;

        assert_eq!(report.source_format, "midi");
        assert!(report.project.validate().is_ok());
        assert_eq!(report.project.name, "Midnight Arcade");
        assert!((report.project.transport.bpm - 124.0).abs() < 0.01);
        assert_eq!(report.project.transport.time_signature_num, 4);
        assert_eq!(report.project.transport.time_signature_den, 4);
        assert_eq!(report.project.transport.key, "A");
        assert_eq!(report.project.transport.scale, "minor");
        assert_eq!(report.imported_tracks, expected_non_audio_tracks);
        assert!(!report.project.transport.tempo_map.is_empty());
        assert!(!report.project.transport.time_sig_map.is_empty());

        // Verify drum channel 9 detected properly.
        let drum_track = report
            .project
            .tracks
            .iter()
            .find(|t| t.track_type == "drums")
            .ok_or("expected imported drum track")?;
        assert_eq!(drum_track.bus, "drums");
        assert_eq!(drum_track.instrument.engine, "drums");
        assert!(
            drum_track.clips.iter().map(|c| c.notes.len()).sum::<usize>() > 0,
            "expected imported drum hits"
        );

        // Verify CC7 volume & CC10 pan restored accurately on track 1.
        let trk1 = report
            .project
            .tracks
            .get(1)
            .ok_or("expected second imported track")?;
        assert!((trk1.volume - 0.75).abs() < 0.03, "vol={}", trk1.volume);
        assert!((trk1.pan - (-0.5)).abs() < 0.03, "pan={}", trk1.pan);

        // Verify exact melodic note count, pitches, and beat timings.
        let mut imp_melodic_notes: Vec<(i32, f64)> = report
            .project
            .tracks
            .iter()
            .filter(|t| t.track_type != "drums")
            .flat_map(|t| t.clips.iter())
            .flat_map(|c| {
                c.notes
                    .iter()
                    .map(move |n| (n.pitch, c.start_beat + n.start_beat))
            })
            .collect();
        imp_melodic_notes.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

        assert_eq!(imp_melodic_notes.len(), orig_melodic_notes.len());
        for ((op, ob), (ip, ib)) in orig_melodic_notes.iter().zip(imp_melodic_notes.iter()) {
            assert_eq!(op, ip, "pitch mismatch");
            assert!((ob - ib).abs() < 0.01, "beat timing mismatch: {ob} vs {ib}");
        }

        Ok(())
    }

    #[test]
    fn midi_format0_multi_tempo_and_time_sig_map_import() -> TestResult {
        let header = Header::new(Format::SingleTrack, Timing::Metrical(u15::new(480)));
        let mut smf = Smf::new(header);
        let name = b"Format0 Suite";
        let events = vec![
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Meta(MetaMessage::TrackName(name)),
            },
            // Bar 1 (beat 0): 120 BPM, 4/4, C minor (-3 fifths, minor=true)
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Meta(MetaMessage::Tempo(u24::new(500_000))),
            },
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Meta(MetaMessage::TimeSignature(4, 2, 24, 8)),
            },
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Meta(MetaMessage::KeySignature(-3, true)),
            },
            // Program change 33 (Electric Bass) on ch 0
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Midi {
                    channel: u4::new(0),
                    message: MidiMessage::ProgramChange {
                        program: u7::new(33),
                    },
                },
            },
            // Melodic note on ch 0 at beat 0 -> 1
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Midi {
                    channel: u4::new(0),
                    message: MidiMessage::NoteOn {
                        key: u7::new(48),
                        vel: u7::new(105),
                    },
                },
            },
            // Kick on ch 9 at beat 0
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Midi {
                    channel: u4::new(9),
                    message: MidiMessage::NoteOn {
                        key: u7::new(36),
                        vel: u7::new(120),
                    },
                },
            },
            // NoteOff at beat 1 (480 ticks)
            TrackEvent {
                delta: u28::new(480),
                kind: TrackEventKind::Midi {
                    channel: u4::new(0),
                    message: MidiMessage::NoteOff {
                        key: u7::new(48),
                        vel: u7::new(0),
                    },
                },
            },
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Midi {
                    channel: u4::new(9),
                    message: MidiMessage::NoteOn {
                        key: u7::new(36),
                        vel: u7::new(0), // vel=0 NoteOff
                    },
                },
            },
            // At beat 4 (Bar 2, +1440 ticks): tempo jumps to 150 BPM (400_000 us) & time sig -> 3/4
            TrackEvent {
                delta: u28::new(1440),
                kind: TrackEventKind::Meta(MetaMessage::Tempo(u24::new(400_000))),
            },
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Meta(MetaMessage::TimeSignature(3, 2, 24, 8)),
            },
            TrackEvent {
                delta: u28::new(0),
                kind: TrackEventKind::Meta(MetaMessage::EndOfTrack),
            },
        ];
        smf.tracks.push(events);

        let mut bytes = Vec::new();
        smf.write_std(&mut bytes)?;

        let report = import_mid_bytes(&bytes, "unused")?;
        assert!(report.project.validate().is_ok());
        assert_eq!(report.project.name, "Format0 Suite");
        assert_eq!(report.project.transport.key, "C");
        assert_eq!(report.project.transport.scale, "minor");
        assert_eq!(report.project.transport.tempo_map.len(), 2);
        assert!((report.project.transport.tempo_map[0].bpm - 120.0).abs() < 0.01);
        assert!((report.project.transport.tempo_map[1].beat - 4.0).abs() < 0.001);
        assert!((report.project.transport.tempo_map[1].bpm - 150.0).abs() < 0.01);
        assert_eq!(report.project.transport.time_sig_map.len(), 2);
        assert_eq!(report.project.transport.time_sig_map[1].bar, 2);
        assert_eq!(report.project.transport.time_sig_map[1].numerator, 3);
        assert_eq!(report.project.transport.time_sig_map[1].denominator, 4);

        // Channel 0 (SF2 bass) + Channel 9 (drums) split into 2 tracks!
        assert_eq!(report.imported_tracks, 2);
        let bass = &report.project.tracks[0];
        assert_eq!(bass.instrument.engine, "sf2");
        assert_eq!(bass.instrument.sf2_program, 33);
        let drums = &report.project.tracks[1];
        assert_eq!(drums.track_type, "drums");
        assert_eq!(drums.bus, "drums");

        Ok(())
    }

    // -----------------------------------------------------------------------
    // 2. LOSSLESS .DAWPROJECT EXPORT -> IMPORT + AUDIO EXTRACTION + SECURITY
    // -----------------------------------------------------------------------

    #[test]
    fn dawproject_export_import_round_trip_preserves_tracks_clips_notes_audio_and_automation()
    -> TestResult {
        let tmp = tempdir()?;
        let project_dir = tmp.path().join("src_project");
        let audio_dir = project_dir.join("assets").join("audio");
        fs::create_dir_all(&audio_dir)?;

        let vocal_wav = audio_dir.join("chorus_vox.wav");
        generate_sine_wav(&vocal_wav, 44_100, 0.25)?;

        let mut proj = build_starter_project(
            "Starlight & Echoes",
            "Synthpop",
            Some(126.0),
            Some("C"),
            Some("minor"),
            true,
        );

        let mut vox_track = Track {
            id: "trk_vox_lead".to_string(),
            name: "Chorus Lead Vocal".to_string(),
            track_type: "audio".to_string(),
            bus: "vocals".to_string(),
            color: "#ec4899".to_string(),
            volume: 0.92,
            pan: 0.25,
            mute: false,
            solo: true,
            ..Track::default()
        };
        vox_track.instrument.engine = "audio".to_string();
        vox_track.clips.push(Clip {
            id: "clip_vox_1".to_string(),
            name: "Chorus Hook".to_string(),
            clip_type: "audio".to_string(),
            start_beat: 4.0,
            duration_beats: 8.0,
            offset_beats: 0.5,
            raw_audio_path: Some("assets/audio/chorus_vox.wav".to_string()),
            use_processed: false,
            ..Clip::default()
        });
        vox_track.automation.push(AutomationLane {
            id: "auto_vox_vol".to_string(),
            target: "volume".to_string(),
            enabled: true,
            points: vec![
                AutomationPoint {
                    beat: 0.0,
                    value: 0.4,
                    curve: 0.0,
                },
                AutomationPoint {
                    beat: 8.0,
                    value: 0.9,
                    curve: 0.0,
                },
            ],
        });
        vox_track.automation.push(AutomationLane {
            id: "auto_vox_pan".to_string(),
            target: "pan".to_string(),
            enabled: true,
            points: vec![
                AutomationPoint {
                    beat: 0.0,
                    value: 0.25,
                    curve: 0.0,
                },
                AutomationPoint {
                    beat: 8.0,
                    value: 0.75,
                    curve: 0.0,
                },
            ],
        });
        proj.tracks.push(vox_track);

        let dp_bytes = build_dawproject_bytes(&proj, &project_dir, true, None)?;
        let dp_path = tmp.path().join("starlight.dawproject");
        fs::write(&dp_path, &dp_bytes)?;

        let extract_dir = tmp.path().join("extracted_audio");
        let report = import_dawproject_file(&dp_path, Some(&extract_dir))?;

        assert_eq!(report.source_format, "dawproject");
        assert!(report.project.validate().is_ok());
        assert_eq!(report.project.name, "Starlight & Echoes");
        assert_eq!(report.project.genre, "Synthpop");
        assert!((report.project.transport.bpm - 126.0).abs() < 0.01);
        assert_eq!(report.imported_tracks, proj.tracks.len());
        assert_eq!(report.extracted_audio_files.len(), 1);

        let extracted_path = Path::new(&report.extracted_audio_files[0]);
        assert!(extracted_path.is_file());
        assert!(extracted_path.starts_with(&extract_dir));

        let imp_vox = report
            .project
            .tracks
            .iter()
            .find(|t| t.id == "trk_vox_lead")
            .ok_or("missing Chorus Lead Vocal track by id")?;
        assert_eq!(imp_vox.name, "Chorus Lead Vocal");
        assert_eq!(imp_vox.track_type, "audio");
        assert_eq!(imp_vox.bus, "vocals");
        assert!((imp_vox.volume - 0.92).abs() < 0.01);
        assert!((imp_vox.pan - 0.25).abs() < 0.01);
        assert!(imp_vox.solo);
        assert_eq!(imp_vox.clips.len(), 1);
        let imp_clip = &imp_vox.clips[0];
        assert!((imp_clip.start_beat - 4.0).abs() < 0.01);
        assert!((imp_clip.duration_beats - 8.0).abs() < 0.01);
        assert!((imp_clip.offset_beats - 0.5).abs() < 0.01);
        assert!(
            !imp_clip.waveform_peaks.is_empty(),
            "expected computed waveform peaks for extracted audio clip"
        );
        assert!(imp_clip.waveform_peaks.iter().all(|&p| (0.0..=1.0).contains(&p)));

        // Verify volume & pan automation curves round-tripped accurately!
        let vol_lane = imp_vox
            .automation
            .iter()
            .find(|a| a.target == "volume")
            .ok_or("missing volume automation lane")?;
        assert_eq!(vol_lane.points.len(), 2);
        assert!((vol_lane.points[0].value - 0.4).abs() < 0.01);
        assert!((vol_lane.points[1].value - 0.9).abs() < 0.01);

        let pan_lane = imp_vox
            .automation
            .iter()
            .find(|a| a.target == "pan")
            .ok_or("missing pan automation lane")?;
        assert_eq!(pan_lane.points.len(), 2);
        assert!((pan_lane.points[0].value - 0.25).abs() < 0.01);
        assert!((pan_lane.points[1].value - 0.75).abs() < 0.01);

        // Verify MIDI notes preserved across melodic tracks.
        assert!(report.imported_notes > 0);

        Ok(())
    }

    #[test]
    fn dawproject_blocks_path_traversal_and_reports_unknown_plugins() -> TestResult {
        // 1. Malicious ZIP entry with `../` traversal must be blocked with InteropError::UnsafePath.
        let mut evil_buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut evil_buf);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("project.xml", opts)?;
            zip.write_all(b"<Project version=\"1.0\"><Transport/><Structure/><Arrangement/></Project>")?;
            zip.start_file("audio/../../evil.wav", opts)?;
            zip.write_all(b"RIFFFAKE")?;
            zip.finish()?;
        }
        let tmp = tempdir()?;
        let evil_res = import_dawproject_bytes(evil_buf.get_ref(), "evil", Some(tmp.path()));
        assert!(
            matches!(evil_res, Err(InteropError::UnsafePath(_))),
            "expected UnsafePath error for .. traversal, got {evil_res:?}"
        );
        assert!(!tmp.path().join("evil.wav").exists());

        // 2. Malicious absolute path inside XML `<File path="/etc/passwd"/>` must also be blocked.
        let mut abs_buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut abs_buf);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("project.xml", opts)?;
            let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Project version="1.0">
  <Transport><Tempo id="t1" value="120" unit="bpm"/></Transport>
  <Structure>
    <Track id="t_audio" name="Audio" contentType="audio">
      <Channel id="c1" role="regular"/>
    </Track>
  </Structure>
  <Arrangement>
    <Lanes timeUnit="beats">
      <Lanes track="t_audio">
        <Clips>
          <Clip name="Bad" time="0" duration="4">
            <Audio sampleRate="44100" channels="2" duration="2">
              <File path="/etc/passwd"/>
            </Audio>
          </Clip>
        </Clips>
      </Lanes>
    </Lanes>
  </Arrangement>
</Project>"#;
            zip.write_all(xml.as_bytes())?;
            zip.finish()?;
        }
        let abs_res = import_dawproject_bytes(abs_buf.get_ref(), "abs", Some(tmp.path()));
        assert!(
            matches!(abs_res, Err(InteropError::UnsafePath(_))),
            "expected UnsafePath error for absolute path, got {abs_res:?}"
        );

        // 3. Windows drive-letter path traversal inside XML must also be blocked.
        let mut win_buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut win_buf);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("project.xml", opts)?;
            let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Project version="1.0">
  <Transport><Tempo id="t1" value="120" unit="bpm"/></Transport>
  <Structure>
    <Track id="t_audio" name="Audio" contentType="audio">
      <Channel id="c1" role="regular"/>
    </Track>
  </Structure>
  <Arrangement>
    <Lanes timeUnit="beats">
      <Lanes track="t_audio">
        <Clips>
          <Clip name="BadWin" time="0" duration="4">
            <Audio sampleRate="44100" channels="2" duration="2">
              <File path="C:\Windows\win.ini"/>
            </Audio>
          </Clip>
        </Clips>
      </Lanes>
    </Lanes>
  </Arrangement>
</Project>"#;
            zip.write_all(xml.as_bytes())?;
            zip.finish()?;
        }
        let win_res = import_dawproject_bytes(win_buf.get_ref(), "win", Some(tmp.path()));
        assert!(
            matches!(win_res, Err(InteropError::UnsafePath(_))),
            "expected UnsafePath error for Windows drive path, got {win_res:?}"
        );

        // 4. Unknown third-party `<Plugin>` and `<Device>` elements log structured warnings cleanly.
        let mut plg_buf = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut plg_buf);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("project.xml", opts)?;
            let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Project version="1.0">
  <Transport><Tempo id="t1" value="128" unit="bpm"/></Transport>
  <Structure>
    <Track id="t_lead" name="Supersaw Lead" contentType="notes">
      <Channel id="c1" role="regular">
        <Volume id="v1" value="0.8" unit="linear"/>
        <Devices>
          <ClapPlugin deviceName="u-he Diva" deviceID="com.u-he.diva"/>
          <Device name="Valhalla VintageVerb"/>
        </Devices>
      </Channel>
    </Track>
  </Structure>
  <Arrangement><Lanes timeUnit="beats"/></Arrangement>
</Project>"#;
            zip.write_all(xml.as_bytes())?;
            zip.finish()?;
        }
        let plg_report = import_dawproject_bytes(plg_buf.get_ref(), "plugins", None)?;
        assert!(plg_report.project.validate().is_ok());
        assert_eq!(plg_report.warnings.len(), 2);
        assert_eq!(
            plg_report.warnings[0].device_name.as_deref(),
            Some("u-he Diva")
        );
        assert_eq!(
            plg_report.warnings[0].source_track.as_deref(),
            Some("Supersaw Lead")
        );
        assert_eq!(
            plg_report.warnings[1].device_name.as_deref(),
            Some("Valhalla VintageVerb")
        );

        Ok(())
    }

    // -----------------------------------------------------------------------
    // 3. REAL GZIPPED ABLETON LIVE (.ALS) XML FIXTURE
    // -----------------------------------------------------------------------

    #[test]
    fn ableton_gzipped_als_import_extracts_tempo_tracks_notes_mixer_and_dropped_devices()
    -> TestResult {
        let als_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="12.0_12049" Creator="Ableton Live 12.0">
  <LiveSet>
    <Tracks>
      <MidiTrack Id="1">
        <Name>
          <EffectiveName Value="Acid Lead"/>
        </Name>
        <DeviceChain>
          <MainSequencer>
            <ClipTimeable>
              <ArrangerAutomation>
                <Events>
                  <MidiClip Id="10" Time="4">
                    <CurrentStart Value="4"/>
                    <CurrentEnd Value="12"/>
                    <Name Value="Hook Riff"/>
                    <Notes>
                      <KeyTracks>
                        <KeyTrack Id="0">
                          <MidiKey Value="64"/>
                          <Notes>
                            <MidiNoteEvent Time="0" Duration="0.5" Velocity="112" OffVelocity="64" IsEnabled="true"/>
                            <MidiNoteEvent Time="2" Duration="1.0" Velocity="96" OffVelocity="64" IsEnabled="true"/>
                            <MidiNoteEvent Time="3" Duration="0.5" Velocity="80" OffVelocity="64" IsEnabled="false"/>
                          </Notes>
                        </KeyTrack>
                        <KeyTrack Id="1">
                          <MidiKey Value="67"/>
                          <Notes>
                            <MidiNoteEvent Time="1" Duration="0.75" Velocity="104" OffVelocity="64" IsEnabled="true"/>
                          </Notes>
                        </KeyTrack>
                      </KeyTracks>
                    </Notes>
                  </MidiClip>
                </Events>
              </ArrangerAutomation>
            </ClipTimeable>
          </MainSequencer>
          <Mixer>
            <Volume><Manual Value="0.72"/></Volume>
            <Pan><Manual Value="-0.35"/></Pan>
            <Speaker><Manual Value="false"/></Speaker>
          </Mixer>
          <DeviceChain>
            <Devices>
              <Wavetable Id="100">
                <On><Manual Value="true"/></On>
              </Wavetable>
              <AutoFilter Id="101"/>
              <PluginDevice Id="102">
                <PluginDesc>
                  <VstPluginInfo>
                    <PlugName Value="SerumFX"/>
                  </VstPluginInfo>
                </PluginDesc>
              </PluginDevice>
            </Devices>
          </DeviceChain>
        </DeviceChain>
      </MidiTrack>
      <AudioTrack Id="2">
        <Name>
          <EffectiveName Value="Chorus Vocal"/>
        </Name>
        <DeviceChain>
          <MainSequencer>
            <Sample>
              <ArrangerAutomation>
                <Events>
                  <AudioClip Id="20" Time="0">
                    <CurrentStart Value="0"/>
                    <CurrentEnd Value="16"/>
                    <Name Value="Main Vox Take"/>
                    <SampleRef>
                      <FileRef>
                        <RelativePath Value="Samples/Recorded/main_vox.wav"/>
                      </FileRef>
                    </SampleRef>
                  </AudioClip>
                </Events>
              </ArrangerAutomation>
            </Sample>
          </MainSequencer>
          <Mixer>
            <Volume><Manual Value="0.91"/></Volume>
            <Pan><Manual Value="0.15"/></Pan>
            <Speaker><Manual Value="true"/></Speaker>
          </Mixer>
          <DeviceChain>
            <Devices>
              <Compressor2 Id="200"/>
              <Reverb Id="201"/>
            </Devices>
          </DeviceChain>
        </DeviceChain>
      </AudioTrack>
    </Tracks>
    <MasterTrack>
      <AutomationEnvelopes>
        <Envelopes>
          <AutomationEnvelope Id="0">
            <EnvelopeTarget>
              <PointeeId Value="77"/>
            </EnvelopeTarget>
            <Automation>
              <Events>
                <FloatEvent Time="-63072000" Value="132"/>
                <FloatEvent Time="0" Value="132"/>
                <FloatEvent Time="16" Value="144"/>
              </Events>
            </Automation>
          </AutomationEnvelope>
        </Envelopes>
      </AutomationEnvelopes>
      <DeviceChain>
        <Mixer>
          <Tempo>
            <AutomationTarget Id="77"/>
            <Manual Value="132"/>
          </Tempo>
          <Volume><Manual Value="0.88"/></Volume>
        </Mixer>
        <DeviceChain>
          <Devices>
            <OriginalSimpler Id="300"/>
          </Devices>
        </DeviceChain>
      </DeviceChain>
    </MasterTrack>
  </LiveSet>
</Ableton>"#;

        // Gzip-compress the XML just like a real Ableton Live `.als` archive.
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(als_xml.as_bytes())?;
        let gz_bytes = gz.finish()?;

        let report = import_als_bytes(&gz_bytes, "Club Anthem")?;
        assert_eq!(report.source_format, "als");
        assert!(report.project.validate().is_ok());
        assert_eq!(report.project.name, "Club Anthem");
        assert!((report.project.transport.bpm - 132.0).abs() < 0.01);
        assert_eq!(report.project.transport.tempo_map.len(), 2);
        assert!((report.project.transport.tempo_map[0].bpm - 132.0).abs() < 0.01);
        assert!((report.project.transport.tempo_map[1].beat - 16.0).abs() < 0.01);
        assert!((report.project.transport.tempo_map[1].bpm - 144.0).abs() < 0.01);
        assert_eq!(report.project.transport.tempo_map[1].curve, TempoCurve::Ramp);

        assert_eq!(report.imported_tracks, 2);
        let midi_trk = &report.project.tracks[0];
        assert_eq!(midi_trk.name, "Acid Lead");
        assert_eq!(midi_trk.track_type, "midi");
        assert!((midi_trk.volume - 0.72).abs() < 0.001);
        assert!((midi_trk.pan - (-0.35)).abs() < 0.001);
        assert!(midi_trk.mute, "Speaker=false must map to mute=true");
        assert_eq!(midi_trk.clips.len(), 1);
        assert_eq!(midi_trk.clips[0].name, "Hook Riff");
        assert!((midi_trk.clips[0].start_beat - 4.0).abs() < 0.001);
        assert!((midi_trk.clips[0].duration_beats - 8.0).abs() < 0.001);
        // 3 enabled notes (1 disabled note skipped!)
        assert_eq!(midi_trk.clips[0].notes.len(), 3);
        assert_eq!(midi_trk.clips[0].notes[0].pitch, 64);
        assert_eq!(midi_trk.clips[0].notes[1].pitch, 67);
        assert_eq!(midi_trk.clips[0].notes[2].pitch, 64);

        let audio_trk = &report.project.tracks[1];
        assert_eq!(audio_trk.name, "Chorus Vocal");
        assert_eq!(audio_trk.track_type, "audio");
        assert_eq!(audio_trk.bus, "vocals");
        assert!(!audio_trk.mute);
        assert_eq!(audio_trk.clips.len(), 1);
        assert_eq!(
            audio_trk.clips[0].raw_audio_path.as_deref(),
            Some("Samples/Recorded/main_vox.wav")
        );

        // Verify structured dropped-device warnings across Acid Lead, Chorus Vocal, and Master.
        let device_names: Vec<&str> = report
            .warnings
            .iter()
            .filter_map(|w| w.device_name.as_deref())
            .collect();
        assert!(device_names.contains(&"Wavetable"));
        assert!(device_names.contains(&"AutoFilter"));
        assert!(device_names.contains(&"PluginDevice (SerumFX)"));
        assert!(device_names.contains(&"Compressor2"));
        assert!(device_names.contains(&"Reverb"));
        assert!(device_names.contains(&"OriginalSimpler"));

        Ok(())
    }

    // -----------------------------------------------------------------------
    // 4. REAL BINARY FL STUDIO (.FLP) FIXTURE
    // -----------------------------------------------------------------------

    fn push_flp_varint(out: &mut Vec<u8>, mut len: usize) {
        loop {
            let mut byte = (len & 0x7F) as u8;
            len >>= 7;
            if len != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if len == 0 {
                break;
            }
        }
    }

    fn push_flp_data(out: &mut Vec<u8>, event_id: u8, payload: &[u8]) {
        out.push(event_id);
        push_flp_varint(out, payload.len());
        out.extend_from_slice(payload);
    }

    fn encode_utf16le_nul(s: &str) -> Vec<u8> {
        let mut out = Vec::with_capacity((s.len() + 1) * 2);
        for u in s.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out.extend_from_slice(&0_u16.to_le_bytes());
        out
    }

    fn make_flp_note_24(
        pos: u32,
        flags: u16,
        chan: u16,
        dur: u32,
        key: u16,
        pan: u8,
        vel: u8,
    ) -> [u8; 24] {
        let mut rec = [0_u8; 24];
        rec[0..4].copy_from_slice(&pos.to_le_bytes());
        rec[4..6].copy_from_slice(&flags.to_le_bytes());
        rec[6..8].copy_from_slice(&chan.to_le_bytes());
        rec[8..12].copy_from_slice(&dur.to_le_bytes());
        rec[12..14].copy_from_slice(&key.to_le_bytes());
        rec[19] = pan;
        rec[20] = vel;
        rec
    }

    #[test]
    fn flp_binary_fixture_extracts_bpm_channels_notes_and_dropped_plugin_warnings() -> TestResult {
        let mut events: Vec<u8> = Vec::new();

        // Song title (UTF-16LE, event 194) & genre (ASCII, event 206)
        push_flp_data(&mut events, 194, &encode_utf16le_nul("Hyperdrive Beat"));
        push_flp_data(&mut events, 206, b"Future Bass\0");

        // FLP_FineTempo (event 156): 142.500 BPM = 142_500
        events.push(156);
        events.extend_from_slice(&142_500_u32.to_le_bytes());

        // Channel 0: Sytrus ("Lead Pluck") with FLP_BasicChanParams (vol=9600/12800=0.75, pan=8000 -> +0.25)
        events.push(64);
        events.extend_from_slice(&0_u16.to_le_bytes());
        push_flp_data(&mut events, 201, &encode_utf16le_nul("Sytrus"));
        push_flp_data(&mut events, 203, &encode_utf16le_nul("Lead Pluck"));
        let mut chan0_params = [0_u8; 12];
        chan0_params[0..4].copy_from_slice(&8000_u32.to_le_bytes()); // pan +0.25
        chan0_params[4..8].copy_from_slice(&9600_u32.to_le_bytes()); // vol 0.75
        push_flp_data(&mut events, 215, &chan0_params);

        // Channel 1: Fruity Wrapper ("808 Drums")
        events.push(64);
        events.extend_from_slice(&1_u16.to_le_bytes());
        push_flp_data(&mut events, 201, b"Fruity Wrapper\0");
        push_flp_data(&mut events, 203, b"808 Drums\0");

        // Pattern 1 ("Main Drop") with 3 24-byte FLP_Note records (PPQ = 96)
        events.push(65);
        events.extend_from_slice(&1_u16.to_le_bytes());
        push_flp_data(&mut events, 193, &encode_utf16le_nul("Main Drop"));

        let mut notes_blob = Vec::new();
        notes_blob.extend_from_slice(&make_flp_note_24(0, 0, 0, 96, 60, 64, 110)); // beat 0, dur 1, C4
        notes_blob.extend_from_slice(&make_flp_note_24(192, 0, 0, 48, 67, 64, 98)); // beat 2, dur 0.5, G4
        notes_blob.extend_from_slice(&make_flp_note_24(0, 0, 1, 0, 36, 64, 120)); // beat 0, step hit (0.25), Kick
        push_flp_data(&mut events, 224, &notes_blob);

        // Mixer insert 1 FX ("Gross Beat")
        push_flp_data(&mut events, 212, b"Insert 1\0");
        push_flp_data(&mut events, 201, b"Gross Beat\0");

        // Assemble FLhd + FLdt container (PPQ = 96, 2 channels)
        let mut flp = Vec::new();
        flp.extend_from_slice(b"FLhd");
        flp.extend_from_slice(&6_u32.to_le_bytes());
        flp.extend_from_slice(&0_u16.to_le_bytes()); // format 0
        flp.extend_from_slice(&2_u16.to_le_bytes()); // channel count
        flp.extend_from_slice(&96_u16.to_le_bytes()); // PPQ = 96
        flp.extend_from_slice(b"FLdt");
        flp.extend_from_slice(&(events.len() as u32).to_le_bytes());
        flp.extend_from_slice(&events);

        let report = import_flp_bytes(&flp, "fallback")?;
        assert_eq!(report.source_format, "flp");
        assert!(report.project.validate().is_ok());
        assert_eq!(report.project.name, "Hyperdrive Beat");
        assert_eq!(report.project.genre, "Future Bass");
        assert!((report.project.transport.bpm - 142.5).abs() < 0.001);
        assert_eq!(report.imported_tracks, 2);
        assert_eq!(report.imported_notes, 3);

        let lead = &report.project.tracks[0];
        assert_eq!(lead.name, "Lead Pluck");
        assert!((lead.volume - 0.75).abs() < 0.01);
        assert!((lead.pan - 0.25).abs() < 0.01);
        assert_eq!(lead.clips.len(), 1);
        assert_eq!(lead.clips[0].name, "Main Drop");
        assert_eq!(lead.clips[0].notes.len(), 2);
        assert_eq!(lead.clips[0].notes[0].pitch, 60);
        assert!((lead.clips[0].notes[0].duration_beat - 1.0).abs() < 0.001);
        assert_eq!(lead.clips[0].notes[1].pitch, 67);
        assert!((lead.clips[0].notes[1].start_beat - 2.0).abs() < 0.001);
        assert!((lead.clips[0].notes[1].duration_beat - 0.5).abs() < 0.001);

        let drums = &report.project.tracks[1];
        assert_eq!(drums.name, "808 Drums");
        assert_eq!(drums.track_type, "drums");
        assert_eq!(drums.bus, "drums");
        assert_eq!(drums.clips[0].notes.len(), 1);
        assert_eq!(drums.clips[0].notes[0].pitch, 36);
        assert!((drums.clips[0].notes[0].duration_beat - 0.25).abs() < 0.001);

        // Verify structured dropped-device warnings for Sytrus, Fruity Wrapper, and Gross Beat.
        let warn_devices: Vec<(&str, &str)> = report
            .warnings
            .iter()
            .filter_map(|w| Some((w.source_track.as_deref()?, w.device_name.as_deref()?)))
            .collect();
        assert!(warn_devices.contains(&("Lead Pluck", "Sytrus")));
        assert!(warn_devices.contains(&("808 Drums", "Fruity Wrapper")));
        assert!(warn_devices.contains(&("Insert 1", "Gross Beat")));

        Ok(())
    }

    #[test]
    fn flp_legacy_20byte_notes_and_int_tempo_import() -> TestResult {
        let mut events: Vec<u8> = Vec::new();
        // FLP_IntTempo (event 66): 118 BPM
        events.push(66);
        events.extend_from_slice(&118_u16.to_le_bytes());

        // Channel 0 ("Legacy Synth")
        events.push(64);
        events.extend_from_slice(&0_u16.to_le_bytes());
        push_flp_data(&mut events, 203, b"Legacy Synth\0");

        // Pattern 1 with two 20-byte FLP_Note records (PPQ = 96)
        events.push(65);
        events.extend_from_slice(&1_u16.to_le_bytes());
        let mut rec1 = [0_u8; 20];
        rec1[0..4].copy_from_slice(&0_u32.to_le_bytes()); // beat 0
        rec1[6..8].copy_from_slice(&0_u16.to_le_bytes()); // channel 0
        rec1[8..12].copy_from_slice(&96_u32.to_le_bytes()); // dur 1 beat
        rec1[12..14].copy_from_slice(&62_u16.to_le_bytes()); // D4
        rec1[17] = 64; // pan center
        rec1[18] = 108; // vel

        let mut rec2 = [0_u8; 20];
        rec2[0..4].copy_from_slice(&96_u32.to_le_bytes()); // beat 1
        rec2[6..8].copy_from_slice(&0_u16.to_le_bytes()); // channel 0
        rec2[8..12].copy_from_slice(&48_u32.to_le_bytes()); // dur 0.5 beat
        rec2[12..14].copy_from_slice(&69_u16.to_le_bytes()); // A4
        rec2[17] = 64;
        rec2[18] = 92;

        let mut notes_blob = Vec::with_capacity(40);
        notes_blob.extend_from_slice(&rec1);
        notes_blob.extend_from_slice(&rec2);
        push_flp_data(&mut events, 224, &notes_blob);

        let mut flp = Vec::new();
        flp.extend_from_slice(b"FLhd");
        flp.extend_from_slice(&6_u32.to_le_bytes());
        flp.extend_from_slice(&0_u16.to_le_bytes());
        flp.extend_from_slice(&1_u16.to_le_bytes());
        flp.extend_from_slice(&96_u16.to_le_bytes());
        flp.extend_from_slice(b"FLdt");
        flp.extend_from_slice(&(events.len() as u32).to_le_bytes());
        flp.extend_from_slice(&events);

        let report = import_flp_bytes(&flp, "Legacy Session")?;
        assert!(report.project.validate().is_ok());
        assert!((report.project.transport.bpm - 118.0).abs() < 0.001);
        assert_eq!(report.imported_tracks, 1);
        assert_eq!(report.imported_notes, 2);
        let notes = &report.project.tracks[0].clips[0].notes;
        assert_eq!(notes[0].pitch, 62);
        assert_eq!(notes[0].velocity, 108);
        assert_eq!(notes[1].pitch, 69);
        assert_eq!(notes[1].velocity, 92);

        Ok(())
    }

    // -----------------------------------------------------------------------
    // 5. UNIFIED DISPATCHER AUTO-DETECTION
    // -----------------------------------------------------------------------

    #[test]
    fn unified_import_external_project_auto_detects_all_four_formats() -> TestResult {
        let tmp = tempdir()?;
        let mut proj = ProjectState {
            name: "Dispatch Test".to_string(),
            ..ProjectState::default()
        };
        proj.transport.bpm = 115.0;
        let mut trk = Track {
            name: "Piano".to_string(),
            ..Track::default()
        };
        trk.clips.push(Clip {
            name: "Chords".to_string(),
            duration_beats: 4.0,
            notes: vec![MidiNote {
                id: "n1".to_string(),
                pitch: 60,
                start_beat: 0.0,
                duration_beat: 2.0,
                velocity: 100,
                lyric: None,
            }],
            ..Clip::default()
        });
        proj.tracks.push(trk);

        // .mid
        let mid_path = tmp.path().join("song.mid");
        fs::write(&mid_path, build_mid_bytes(&proj)?)?;
        let mid_rep = import_external_project(&mid_path, None)?;
        assert_eq!(mid_rep.source_format, "midi");
        assert_eq!(mid_rep.imported_notes, 1);

        // .dawproject
        let dp_path = tmp.path().join("song.dawproject");
        fs::write(&dp_path, build_dawproject_bytes(&proj, tmp.path(), false, None)?)?;
        let dp_rep = import_external_project(&dp_path, None)?;
        assert_eq!(dp_rep.source_format, "dawproject");
        assert_eq!(dp_rep.imported_notes, 1);

        // .als (plain XML)
        let als_path = tmp.path().join("song.als");
        fs::write(
            &als_path,
            r#"<Ableton><LiveSet><MasterTrack><DeviceChain><Mixer><Tempo><Manual Value="128"/></Tempo></Mixer></DeviceChain></MasterTrack><Tracks/></LiveSet></Ableton>"#,
        )?;
        let als_rep = import_external_project(&als_path, None)?;
        assert_eq!(als_rep.source_format, "als");
        assert!((als_rep.project.transport.bpm - 128.0).abs() < 0.01);

        // .flp
        let flp_path = tmp.path().join("song.flp");
        let mut minimal_flp = Vec::new();
        minimal_flp.extend_from_slice(b"FLhd");
        minimal_flp.extend_from_slice(&6_u32.to_le_bytes());
        minimal_flp.extend_from_slice(&0_u16.to_le_bytes());
        minimal_flp.extend_from_slice(&0_u16.to_le_bytes());
        minimal_flp.extend_from_slice(&96_u16.to_le_bytes());
        minimal_flp.extend_from_slice(b"FLdt");
        minimal_flp.extend_from_slice(&5_u32.to_le_bytes());
        minimal_flp.push(156);
        minimal_flp.extend_from_slice(&135_000_u32.to_le_bytes());
        fs::write(&flp_path, &minimal_flp)?;
        let flp_rep = import_external_project(&flp_path, None)?;
        assert_eq!(flp_rep.source_format, "flp");
        assert!((flp_rep.project.transport.bpm - 135.0).abs() < 0.01);

        // Unsupported extension -> clean error
        let bad_path = tmp.path().join("song.logicx");
        fs::write(&bad_path, b"noop")?;
        let bad_res = import_external_project(&bad_path, None);
        assert!(matches!(bad_res, Err(InteropError::UnsupportedFormat(_))));

        Ok(())
    }
}
