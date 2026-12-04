//! Shared-memory planar stereo + sidechain f32 audio transport (`memmap2::MmapMut`).
//!
//! Layout (all header integers little-endian, 32-byte aligned header):
//! - `0..4`:   magic (`b"VGSH"`)
//! - `4..8`:   version (`1u32`)
//! - `8..12`:  `max_frames` (`u32`, default 4096)
//! - `12..16`: `num_frames` (`u32`, `<= max_frames`)
//! - `16..20`: `has_sidechain` (`u32`, 0 or 1)
//! - `20..32`: reserved padding (`[0u8; 12]`)
//! - `32..`:   6 planar `f32` channels (`in_l`, `in_r`, `sc_l`, `sc_r`, `out_l`, `out_r`),
//!   each `max_frames * 4` bytes.

use memmap2::MmapMut;
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use thiserror::Error;
use uuid::Uuid;

pub const SHM_MAGIC: [u8; 4] = *b"VGSH";
pub const SHM_VERSION: u32 = 1;
pub const SHM_HEADER_BYTES: usize = 32;
pub const SHM_CHANNEL_COUNT: usize = 6;
pub const DEFAULT_MAX_FRAMES: usize = 4096;
pub const MAX_ALLOWED_FRAMES: usize = 16_384;

#[derive(Debug, Error)]
pub enum ShmError {
    #[error("SHM I/O error at {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("Invalid max_frames {requested}: must be in 1..={max}")]
    InvalidMaxFrames { requested: usize, max: usize },
    #[error("Invalid frame count {requested}: exceeds max_frames {max_frames}")]
    FrameCountExceedsMax {
        requested: usize,
        max_frames: usize,
    },
    #[error("Channel length mismatch: left={left}, right={right}")]
    ChannelLengthMismatch { left: usize, right: usize },
    #[error("Output buffer too small: provided={provided}, required={required}")]
    OutputBufferTooSmall { provided: usize, required: usize },
    #[error("Corrupted or invalid SHM file header: {0}")]
    InvalidHeader(String),
    #[error("SHM file size {actual} is smaller than required {expected}")]
    TruncatedMapping { actual: usize, expected: usize },
    #[error("SHM mapping is not aligned for f32 access")]
    UnalignedMapping,
    #[error("SHM mapping has already been closed")]
    Closed,
}

/// Disjoint mutable planar f32 slices exposed to the isolated plugin worker.
pub struct ShmHostSlices<'a> {
    pub in_l: &'a mut [f32],
    pub in_r: &'a mut [f32],
    pub sc_l: &'a mut [f32],
    pub sc_r: &'a mut [f32],
    pub out_l: &'a mut [f32],
    pub out_r: &'a mut [f32],
    pub num_frames: usize,
    pub has_sidechain: bool,
}

/// Memory-mapped planar stereo (+ sidechain) audio buffer shared between DAW and plugin host.
pub struct ShmAudioBuffer {
    path: PathBuf,
    owns_file: bool,
    max_frames: usize,
    mmap: Option<MmapMut>,
    file: Option<File>,
}

impl std::fmt::Debug for ShmAudioBuffer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ShmAudioBuffer")
            .field("path", &self.path)
            .field("owns_file", &self.owns_file)
            .field("max_frames", &self.max_frames)
            .finish()
    }
}

impl ShmAudioBuffer {
    /// Required total byte size for a buffer holding `max_frames` per planar channel.
    #[must_use]
    pub const fn required_bytes(max_frames: usize) -> usize {
        SHM_HEADER_BYTES + SHM_CHANNEL_COUNT * max_frames * size_of::<f32>()
    }

    /// Create and initialize a new shared-memory audio buffer at `path`.
    /// The creator owns the file and removes it on drop.
    pub fn create(path: impl Into<PathBuf>, max_frames: usize) -> Result<Self, ShmError> {
        if max_frames == 0 || max_frames > MAX_ALLOWED_FRAMES {
            return Err(ShmError::InvalidMaxFrames {
                requested: max_frames,
                max: MAX_ALLOWED_FRAMES,
            });
        }
        let path = path.into();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).map_err(|source| ShmError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
        let total_bytes = Self::required_bytes(max_frames);
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&path)
            .map_err(|source| ShmError::Io {
                path: path.clone(),
                source,
            })?;
        file.set_len(total_bytes as u64)
            .map_err(|source| ShmError::Io {
                path: path.clone(),
                source,
            })?;

        #[allow(unsafe_code)]
        // SAFETY: We just created and sized this private IPC temp file exclusively for
        // request/response lockstep SHM audio transfer (DAW writes inputs before sending
        // ProcessBlock over the named pipe and only reads outputs after receiving Processed).
        let mut mmap = unsafe { MmapMut::map_mut(&file) }.map_err(|source| ShmError::Io {
            path: path.clone(),
            source,
        })?;

        if mmap.len() < total_bytes {
            return Err(ShmError::TruncatedMapping {
                actual: mmap.len(),
                expected: total_bytes,
            });
        }
        mmap[..total_bytes].fill(0);
        write_header(&mut mmap, max_frames as u32, 0, false);

        Ok(Self {
            path,
            owns_file: true,
            max_frames,
            mmap: Some(mmap),
            file: Some(file),
        })
    }

    /// Create a uniquely named shared-memory audio buffer in the OS temp directory.
    pub fn create_temp(prefix: &str, max_frames: usize) -> Result<Self, ShmError> {
        let safe_prefix: String = prefix
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let file_name = format!("{safe_prefix}-{}.virgo-shm", Uuid::new_v4().simple());
        let path = std::env::temp_dir().join("virgo-shm").join(file_name);
        Self::create(path, max_frames)
    }

    /// Open an existing shared-memory audio buffer created by the DAW supervisor.
    /// Does not delete the backing file on drop.
    pub fn open(path: impl Into<PathBuf>) -> Result<Self, ShmError> {
        let path = path.into();
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|source| ShmError::Io {
                path: path.clone(),
                source,
            })?;

        #[allow(unsafe_code)]
        // SAFETY: The backing file was created and sized by the DAW supervisor and is accessed
        // strictly in lockstep with named-pipe ProcessBlock / Processed framing.
        let mmap = unsafe { MmapMut::map_mut(&file) }.map_err(|source| ShmError::Io {
            path: path.clone(),
            source,
        })?;

        if mmap.len() < SHM_HEADER_BYTES {
            return Err(ShmError::TruncatedMapping {
                actual: mmap.len(),
                expected: SHM_HEADER_BYTES,
            });
        }

        let (magic, version, max_frames_u32, num_frames_u32, _has_sc) = read_header(&mmap);
        if magic != SHM_MAGIC {
            return Err(ShmError::InvalidHeader(format!(
                "unexpected magic {magic:?}"
            )));
        }
        if version != SHM_VERSION {
            return Err(ShmError::InvalidHeader(format!(
                "unsupported version {version}"
            )));
        }
        let max_frames = max_frames_u32 as usize;
        if max_frames == 0 || max_frames > MAX_ALLOWED_FRAMES {
            return Err(ShmError::InvalidMaxFrames {
                requested: max_frames,
                max: MAX_ALLOWED_FRAMES,
            });
        }
        if (num_frames_u32 as usize) > max_frames {
            return Err(ShmError::InvalidHeader(format!(
                "num_frames {num_frames_u32} exceeds max_frames {max_frames}"
            )));
        }
        let required = Self::required_bytes(max_frames);
        if mmap.len() < required {
            return Err(ShmError::TruncatedMapping {
                actual: mmap.len(),
                expected: required,
            });
        }

        Ok(Self {
            path,
            owns_file: false,
            max_frames,
            mmap: Some(mmap),
            file: Some(file),
        })
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    #[must_use]
    pub const fn max_frames(&self) -> usize {
        self.max_frames
    }

    #[must_use]
    pub fn num_frames(&self) -> usize {
        let Some(mmap) = self.mmap.as_ref() else {
            return 0;
        };
        let (_, _, _, num_frames, _) = read_header(mmap);
        (num_frames as usize).min(self.max_frames)
    }

    #[must_use]
    pub fn has_sidechain(&self) -> bool {
        let Some(mmap) = self.mmap.as_ref() else {
            return false;
        };
        let (_, _, _, _, has_sc) = read_header(mmap);
        has_sc
    }

    /// Update active frame count in header.
    pub fn set_num_frames(&mut self, frames: usize) -> Result<(), ShmError> {
        if frames > self.max_frames {
            return Err(ShmError::FrameCountExceedsMax {
                requested: frames,
                max_frames: self.max_frames,
            });
        }
        let mmap = self.mmap.as_mut().ok_or(ShmError::Closed)?;
        mmap[12..16].copy_from_slice(&(frames as u32).to_le_bytes());
        Ok(())
    }

    /// Update sidechain presence flag in header.
    pub fn set_has_sidechain(&mut self, has_sidechain: bool) -> Result<(), ShmError> {
        let mmap = self.mmap.as_mut().ok_or(ShmError::Closed)?;
        let flag: u32 = if has_sidechain { 1 } else { 0 };
        mmap[16..20].copy_from_slice(&flag.to_le_bytes());
        Ok(())
    }

    /// Copy stereo input slices into SHM (`in_l`, `in_r`), update `num_frames`, and clear outputs.
    pub fn write_inputs(&mut self, left: &[f32], right: &[f32]) -> Result<(), ShmError> {
        if left.len() != right.len() {
            return Err(ShmError::ChannelLengthMismatch {
                left: left.len(),
                right: right.len(),
            });
        }
        let frames = left.len();
        if frames > self.max_frames {
            return Err(ShmError::FrameCountExceedsMax {
                requested: frames,
                max_frames: self.max_frames,
            });
        }

        let max_frames = self.max_frames;
        let mmap = self.mmap.as_mut().ok_or(ShmError::Closed)?;
        mmap[12..16].copy_from_slice(&(frames as u32).to_le_bytes());

        let data = &mut mmap[SHM_HEADER_BYTES..Self::required_bytes(max_frames)];
        let ch_bytes = max_frames * size_of::<f32>();
        let (in_l_bytes, rest) = data.split_at_mut(ch_bytes);
        let (in_r_bytes, rest) = rest.split_at_mut(ch_bytes);
        let (_sc_l_bytes, rest) = rest.split_at_mut(ch_bytes);
        let (_sc_r_bytes, rest) = rest.split_at_mut(ch_bytes);
        let (out_l_bytes, out_r_bytes) = rest.split_at_mut(ch_bytes);

        let in_l = bytes_as_f32_slice_mut(in_l_bytes)?;
        let in_r = bytes_as_f32_slice_mut(in_r_bytes)?;
        let out_l = bytes_as_f32_slice_mut(out_l_bytes)?;
        let out_r = bytes_as_f32_slice_mut(out_r_bytes)?;

        in_l[..frames].copy_from_slice(left);
        in_r[..frames].copy_from_slice(right);
        out_l[..frames].fill(0.0);
        out_r[..frames].fill(0.0);
        Ok(())
    }

    /// Copy optional stereo sidechain slices into SHM (`sc_l`, `sc_r`).
    pub fn write_sidechain(&mut self, sidechain: Option<(&[f32], &[f32])>) -> Result<(), ShmError> {
        let max_frames = self.max_frames;
        let mmap = self.mmap.as_mut().ok_or(ShmError::Closed)?;

        match sidechain {
            None => {
                mmap[16..20].copy_from_slice(&0u32.to_le_bytes());
                Ok(())
            }
            Some((sc_l_in, sc_r_in)) => {
                if sc_l_in.len() != sc_r_in.len() {
                    return Err(ShmError::ChannelLengthMismatch {
                        left: sc_l_in.len(),
                        right: sc_r_in.len(),
                    });
                }
                let frames = sc_l_in.len();
                if frames > max_frames {
                    return Err(ShmError::FrameCountExceedsMax {
                        requested: frames,
                        max_frames,
                    });
                }
                mmap[16..20].copy_from_slice(&1u32.to_le_bytes());
                let ch_bytes = max_frames * size_of::<f32>();
                let sc_l_start = SHM_HEADER_BYTES + 2 * ch_bytes;
                let sc_r_start = SHM_HEADER_BYTES + 3 * ch_bytes;
                let sc_l_dst = bytes_as_f32_slice_mut(&mut mmap[sc_l_start..sc_l_start + ch_bytes])?;
                sc_l_dst[..frames].copy_from_slice(sc_l_in);
                let sc_r_dst = bytes_as_f32_slice_mut(&mut mmap[sc_r_start..sc_r_start + ch_bytes])?;
                sc_r_dst[..frames].copy_from_slice(sc_r_in);
                Ok(())
            }
        }
    }

    /// Read stereo output samples (`out_l`, `out_r`) for the active `num_frames` block.
    pub fn read_outputs(&self, out_l: &mut [f32], out_r: &mut [f32]) -> Result<usize, ShmError> {
        let mmap = self.mmap.as_ref().ok_or(ShmError::Closed)?;
        let (_, _, _, num_frames_u32, _) = read_header(mmap);
        let frames = num_frames_u32 as usize;
        if frames > self.max_frames {
            return Err(ShmError::FrameCountExceedsMax {
                requested: frames,
                max_frames: self.max_frames,
            });
        }
        if out_l.len() < frames {
            return Err(ShmError::OutputBufferTooSmall {
                provided: out_l.len(),
                required: frames,
            });
        }
        if out_r.len() < frames {
            return Err(ShmError::OutputBufferTooSmall {
                provided: out_r.len(),
                required: frames,
            });
        }

        let ch_bytes = self.max_frames * size_of::<f32>();
        let out_l_start = SHM_HEADER_BYTES + 4 * ch_bytes;
        let out_r_start = SHM_HEADER_BYTES + 5 * ch_bytes;
        let src_l = bytes_as_f32_slice(&mmap[out_l_start..out_l_start + ch_bytes])?;
        let src_r = bytes_as_f32_slice(&mmap[out_r_start..out_r_start + ch_bytes])?;
        out_l[..frames].copy_from_slice(&src_l[..frames]);
        out_r[..frames].copy_from_slice(&src_r[..frames]);
        Ok(frames)
    }

    /// Borrow all 6 disjoint planar channels truncated to `num_frames` for in-worker plugin DSP.
    pub fn host_slices_mut(&mut self) -> Result<ShmHostSlices<'_>, ShmError> {
        let max_frames = self.max_frames;
        let mmap = self.mmap.as_mut().ok_or(ShmError::Closed)?;
        let (_, _, _, num_frames_u32, has_sidechain) = read_header(mmap);
        let num_frames = num_frames_u32 as usize;
        if num_frames > max_frames {
            return Err(ShmError::FrameCountExceedsMax {
                requested: num_frames,
                max_frames,
            });
        }

        let ch_bytes = max_frames * size_of::<f32>();
        let data = &mut mmap[SHM_HEADER_BYTES..Self::required_bytes(max_frames)];
        let (in_l_b, rest) = data.split_at_mut(ch_bytes);
        let (in_r_b, rest) = rest.split_at_mut(ch_bytes);
        let (sc_l_b, rest) = rest.split_at_mut(ch_bytes);
        let (sc_r_b, rest) = rest.split_at_mut(ch_bytes);
        let (out_l_b, out_r_b) = rest.split_at_mut(ch_bytes);

        let in_l = &mut bytes_as_f32_slice_mut(in_l_b)?[..num_frames];
        let in_r = &mut bytes_as_f32_slice_mut(in_r_b)?[..num_frames];
        let sc_l = &mut bytes_as_f32_slice_mut(sc_l_b)?[..num_frames];
        let sc_r = &mut bytes_as_f32_slice_mut(sc_r_b)?[..num_frames];
        let out_l = &mut bytes_as_f32_slice_mut(out_l_b)?[..num_frames];
        let out_r = &mut bytes_as_f32_slice_mut(out_r_b)?[..num_frames];

        Ok(ShmHostSlices {
            in_l,
            in_r,
            sc_l,
            sc_r,
            out_l,
            out_r,
            num_frames,
            has_sidechain,
        })
    }
}

impl Drop for ShmAudioBuffer {
    fn drop(&mut self) {
        // Release mapping and file handle first so Windows permits file removal.
        self.mmap = None;
        self.file = None;
        if self.owns_file {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

fn write_header(mmap: &mut [u8], max_frames: u32, num_frames: u32, has_sidechain: bool) {
    mmap[0..4].copy_from_slice(&SHM_MAGIC);
    mmap[4..8].copy_from_slice(&SHM_VERSION.to_le_bytes());
    mmap[8..12].copy_from_slice(&max_frames.to_le_bytes());
    mmap[12..16].copy_from_slice(&num_frames.to_le_bytes());
    let sc_flag: u32 = if has_sidechain { 1 } else { 0 };
    mmap[16..20].copy_from_slice(&sc_flag.to_le_bytes());
    mmap[20..SHM_HEADER_BYTES].fill(0);
}

fn read_header(mmap: &[u8]) -> ([u8; 4], u32, u32, u32, bool) {
    let magic = [mmap[0], mmap[1], mmap[2], mmap[3]];
    let version = u32::from_le_bytes([mmap[4], mmap[5], mmap[6], mmap[7]]);
    let max_frames = u32::from_le_bytes([mmap[8], mmap[9], mmap[10], mmap[11]]);
    let num_frames = u32::from_le_bytes([mmap[12], mmap[13], mmap[14], mmap[15]]);
    let sc_flag = u32::from_le_bytes([mmap[16], mmap[17], mmap[18], mmap[19]]);
    (magic, version, max_frames, num_frames, sc_flag != 0)
}

fn bytes_as_f32_slice(bytes: &[u8]) -> Result<&[f32], ShmError> {
    if bytes.as_ptr().align_offset(align_of::<f32>()) != 0 || !bytes.len().is_multiple_of(4) {
        return Err(ShmError::UnalignedMapping);
    }
    let len = bytes.len() / size_of::<f32>();
    #[allow(unsafe_code)]
    // SAFETY: Pointer alignment to `f32` and exact byte multiple of 4 were verified above,
    // and every bit pattern is valid for `f32`.
    Ok(unsafe { std::slice::from_raw_parts(bytes.as_ptr().cast::<f32>(), len) })
}

fn bytes_as_f32_slice_mut(bytes: &mut [u8]) -> Result<&mut [f32], ShmError> {
    if bytes.as_mut_ptr().align_offset(align_of::<f32>()) != 0 || !bytes.len().is_multiple_of(4) {
        return Err(ShmError::UnalignedMapping);
    }
    let len = bytes.len() / size_of::<f32>();
    #[allow(unsafe_code)]
    // SAFETY: Pointer alignment to `f32` and exact byte multiple of 4 were verified above,
    // the caller holds exclusive `&mut [u8]`, and every bit pattern is valid for `f32`.
    Ok(unsafe { std::slice::from_raw_parts_mut(bytes.as_mut_ptr().cast::<f32>(), len) })
}
