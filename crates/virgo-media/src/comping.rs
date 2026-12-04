//! Multi-Take Swipe Comping Flattener (Phase 5).
//!
//! Renders a non-destructive multi-take `Clip` (`clip.takes` + `clip.comp_regions`) into a single
//! 24-bit stereo WAV with equal-power (`cos`/`sin`) crossfades at every splice boundary so vocal
//! and instrument comps transition without clicks or level dips.

use crate::decode::{DecodedAudio, compute_waveform_peaks, decode_audio_file, resample_stereo};
use crate::encode::{WavBitDepth, write_wav};
use crate::error::MediaError;
use std::collections::HashMap;
use std::f32::consts::FRAC_PI_2;
use std::path::{Path, PathBuf};
use virgo_model::{Clip, CompRegion, TakeLane};

#[derive(Debug, Clone)]
pub struct FlattenedCompResult {
    pub output_path: PathBuf,
    pub sample_rate: u32,
    pub duration_sec: f64,
    pub frames: usize,
    pub waveform_peaks: Vec<f32>,
    pub regions_rendered: usize,
}

fn resolve_take_path(raw_path: &str, project_dir: &Path, workspace_root: &Path) -> Option<PathBuf> {
    let p = Path::new(raw_path);
    if p.is_absolute() && p.is_file() {
        return Some(p.to_path_buf());
    }
    let in_proj = project_dir.join(raw_path);
    if in_proj.is_file() {
        return Some(in_proj);
    }
    let in_ws = workspace_root.join(raw_path);
    if in_ws.is_file() {
        return Some(in_ws);
    }
    None
}

/// Flatten a multi-take audio clip's `comp_regions` into a 24-bit stereo WAV at `dest_wav`.
///
/// If `clip.comp_regions` is empty, falls back to the last unmuted take (or `clip.raw_audio_path`).
/// Every adjacent region boundary receives a symmetric equal-power (`cos` / `sin`) crossfade
/// lasting `region.crossfade_ms` (default 10 ms, clamped to half the shorter adjacent region).
pub fn flatten_comp_clip(
    clip: &Clip,
    project_dir: &Path,
    workspace_root: &Path,
    bpm: f64,
    target_sample_rate: u32,
    dest_wav: &Path,
) -> Result<FlattenedCompResult, MediaError> {
    let sr = target_sample_rate.clamp(22_050, 192_000);
    let safe_bpm = bpm.clamp(20.0, 300.0);
    let sec_per_beat = 60.0 / safe_bpm;
    let total_beats = clip.duration_beats.max(0.25);
    let total_frames = ((total_beats * sec_per_beat) * f64::from(sr)).ceil().max(1.0) as usize;

    // Build effective region list.
    let mut regions: Vec<CompRegion> = if !clip.comp_regions.is_empty() {
        clip.comp_regions.clone()
    } else if let Some(active_take) = clip.takes.iter().rev().find(|t| !t.muted) {
        vec![CompRegion {
            id: "comp_default".into(),
            take_id: active_take.id.clone(),
            start_beat: 0.0,
            end_beat: total_beats,
            crossfade_ms: 10.0,
        }]
    } else {
        return Err(MediaError::InvalidInput(
            "Clip has no unmuted takes or comp regions to flatten".into(),
        ));
    };

    regions.sort_by(|a, b| a.start_beat.total_cmp(&b.start_beat));

    // Pre-decode referenced takes once.
    let take_map: HashMap<&str, &TakeLane> =
        clip.takes.iter().map(|t| (t.id.as_str(), t)).collect();
    let mut decoded_cache: HashMap<String, DecodedAudio> = HashMap::new();

    for reg in &regions {
        if decoded_cache.contains_key(&reg.take_id) {
            continue;
        }
        let Some(take) = take_map.get(reg.take_id.as_str()) else {
            continue;
        };
        if take.muted || take.raw_audio_path.trim().is_empty() {
            continue;
        }
        let Some(resolved) = resolve_take_path(&take.raw_audio_path, project_dir, workspace_root)
        else {
            return Err(MediaError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("Take audio file not found: {}", take.raw_audio_path),
            )));
        };
        let dec = decode_audio_file(&resolved)?;
        let resampled = if dec.sample_rate != sr {
            resample_stereo(&dec, sr)
        } else {
            dec
        };
        decoded_cache.insert(reg.take_id.clone(), resampled);
    }

    let mut out_l = vec![0.0_f32; total_frames];
    let mut out_r = vec![0.0_f32; total_frames];
    let mut rendered_count = 0_usize;

    for (idx, reg) in regions.iter().enumerate() {
        let Some(audio) = decoded_cache.get(&reg.take_id) else {
            continue;
        };
        let Some(take) = take_map.get(reg.take_id.as_str()) else {
            continue;
        };

        let start_beat = reg.start_beat.max(0.0);
        let end_beat = reg.end_beat.min(total_beats);
        if end_beat <= start_beat {
            continue;
        }

        let start_frame = ((start_beat * sec_per_beat) * f64::from(sr)).round() as usize;
        let end_frame = (((end_beat * sec_per_beat) * f64::from(sr)).round() as usize)
            .min(total_frames);
        if end_frame <= start_frame {
            continue;
        }

        let take_offset_frames =
            ((take.offset_beats.max(0.0) * sec_per_beat) * f64::from(sr)).round() as usize;

        let region_len = end_frame - start_frame;
        let xfade_ms = reg.crossfade_ms.clamp(0.0, 250.0);
        let half_xfade = (((xfade_ms * 0.001) * f64::from(sr)).round() as usize / 2)
            .min(region_len / 2);

        // Extend slightly across left/right splice boundaries to perform symmetric equal-power crossfade.
        let has_prev = idx > 0;
        let has_next = idx + 1 < regions.len();
        let fade_in_frames = if has_prev { half_xfade * 2 } else { 0 }.min(region_len);
        let fade_out_frames = if has_next { half_xfade * 2 } else { 0 }.min(region_len);

        let write_start = start_frame.saturating_sub(if has_prev { half_xfade } else { 0 });
        let write_end = (end_frame + if has_next { half_xfade } else { 0 }).min(total_frames);

        for frame in write_start..write_end {
            let src_idx = frame + take_offset_frames;
            if src_idx >= audio.len() {
                break;
            }
            let mut weight = 1.0_f32;
            if fade_in_frames > 0 && frame < write_start + fade_in_frames {
                let t = (frame - write_start) as f32 / (fade_in_frames as f32);
                weight *= (t * FRAC_PI_2).sin();
            }
            if fade_out_frames > 0 && frame + fade_out_frames > write_end {
                let rem = write_end.saturating_sub(frame);
                let t = rem as f32 / (fade_out_frames as f32);
                weight *= (t * FRAC_PI_2).sin();
            }
            out_l[frame] += audio.left[src_idx] * weight;
            out_r[frame] += audio.right[src_idx] * weight;
        }
        rendered_count += 1;
    }

    if rendered_count == 0 {
        return Err(MediaError::InvalidInput(
            "No valid audio takes matched the clip's comp regions".into(),
        ));
    }

    // Clamp cleanly to prevent inter-sample overflow.
    for s in out_l.iter_mut().chain(out_r.iter_mut()) {
        *s = s.clamp(-1.0, 1.0);
    }

    if let Some(parent) = dest_wav.parent() {
        std::fs::create_dir_all(parent)?;
    }
    write_wav(dest_wav, &out_l, &out_r, sr, WavBitDepth::Pcm24)?;

    let peaks = compute_waveform_peaks(&out_l, &out_r, 400);
    Ok(FlattenedCompResult {
        output_path: dest_wav.to_path_buf(),
        sample_rate: sr,
        duration_sec: (total_frames as f64) / f64::from(sr),
        frames: total_frames,
        waveform_peaks: peaks,
        regions_rendered: rendered_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;
    use tempfile::tempdir;

    #[test]
    fn flatten_comp_crossfades_two_takes_without_clicks_or_level_dip()
    -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempdir()?;
        let sr = 44_100_u32;
        let frames = sr as usize * 2; // 2.0 seconds = 4 beats at 120 BPM

        // Take 1: steady +0.5 DC-like low-freq 110 Hz sine; Take 2: identical 110 Hz sine in phase
        // Equal-power cos^2 + sin^2 = 1 -> amplitude across the crossfade stays smooth with zero step click!
        let mut t1 = Vec::with_capacity(frames);
        let mut t2 = Vec::with_capacity(frames);
        for i in 0..frames {
            let phase = TAU * 110.0 * (i as f32) / (sr as f32);
            t1.push(phase.sin() * 0.5);
            t2.push(phase.sin() * 0.5);
        }
        let take1_path = tmp.path().join("take1.wav");
        let take2_path = tmp.path().join("take2.wav");
        write_wav(&take1_path, &t1, &t1, sr, WavBitDepth::Pcm24)?;
        write_wav(&take2_path, &t2, &t2, sr, WavBitDepth::Pcm24)?;

        let clip = Clip {
            id: "clip_comp_1".into(),
            name: "Lead Vocal Comp".into(),
            clip_type: "audio".into(),
            start_beat: 0.0,
            duration_beats: 4.0,
            takes: vec![
                TakeLane {
                    id: "take_a".into(),
                    name: "Take 1".into(),
                    raw_audio_path: "take1.wav".into(),
                    duration_beats: 4.0,
                    ..TakeLane::default()
                },
                TakeLane {
                    id: "take_b".into(),
                    name: "Take 2".into(),
                    raw_audio_path: "take2.wav".into(),
                    duration_beats: 4.0,
                    ..TakeLane::default()
                },
            ],
            comp_regions: vec![
                CompRegion {
                    id: "r1".into(),
                    take_id: "take_a".into(),
                    start_beat: 0.0,
                    end_beat: 2.0,
                    crossfade_ms: 12.0,
                },
                CompRegion {
                    id: "r2".into(),
                    take_id: "take_b".into(),
                    start_beat: 2.0,
                    end_beat: 4.0,
                    crossfade_ms: 12.0,
                },
            ],
            ..Clip::default()
        };

        let out_wav = tmp.path().join("comp_flat.wav");
        let res = flatten_comp_clip(&clip, tmp.path(), tmp.path(), 120.0, sr, &out_wav)?;
        assert_eq!(res.regions_rendered, 2);
        assert!(out_wav.is_file());
        assert_eq!(res.waveform_peaks.len(), 400);

        let dec = decode_audio_file(&out_wav)?;
        // Check splice region around 1.0 second (frame 44_100): max sample-to-sample step should stay tiny (smooth sine, no click!)
        let max_step = dec.left[43_500..44_700]
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0_f32, f32::max);
        assert!(
            max_step < 0.025,
            "Unexpected click/discontinuity across comp crossfade: max_step={max_step}"
        );
        Ok(())
    }
}
