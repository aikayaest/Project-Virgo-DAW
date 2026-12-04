//! Shared-memory audio transport and binary-framed named-pipe IPC for isolated plugin hosts.

pub mod protocol;
pub mod shm;
pub mod transport;

pub use protocol::{
    HostRequest, HostResponse, ParamChangeEvent, PluginFormat, PluginMidiEvent, PluginParamInfo,
    ScannedPluginInfo,
};
pub use shm::{
    DEFAULT_MAX_FRAMES, MAX_ALLOWED_FRAMES, SHM_HEADER_BYTES, SHM_MAGIC, SHM_VERSION,
    ShmAudioBuffer, ShmError, ShmHostSlices,
};
pub use transport::{
    IpcError, Listener, MAX_IPC_FRAME_BYTES, Stream, accept_host_pipe, bind_host_pipe,
    connect_host_pipe, exchange_request, host_pipe_name, read_frame, write_frame,
};

#[cfg(test)]
mod tests {
    use super::*;
    use interprocess::local_socket::traits::Listener as _;
    use std::thread;
    use tempfile::tempdir;
    use uuid::Uuid;

    #[test]
    fn shm_audio_buffer_roundtrip_and_sidechain() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempdir()?;
        let shm_path = dir.path().join("block.virgo-shm");

        let mut daw = ShmAudioBuffer::create(&shm_path, 512)?;
        let mut host = ShmAudioBuffer::open(&shm_path)?;

        let in_l = [0.25_f32, -0.5, 0.75, 0.125];
        let in_r = [-0.25_f32, 0.5, -0.75, 0.5];
        let sc_l = [0.5_f32; 4];
        let sc_r = [0.5_f32; 4];

        daw.write_inputs(&in_l, &in_r)?;
        daw.write_sidechain(Some((&sc_l, &sc_r)))?;

        {
            let slices = host.host_slices_mut()?;
            assert_eq!(slices.num_frames, 4);
            assert!(slices.has_sidechain);
            for i in 0..slices.num_frames {
                slices.out_l[i] = slices.in_l[i] * 2.0 * slices.sc_l[i];
                slices.out_r[i] = slices.in_r[i] * 2.0 * slices.sc_r[i];
            }
        }

        let mut out_l = [0.0_f32; 4];
        let mut out_r = [0.0_f32; 4];
        let n = daw.read_outputs(&mut out_l, &mut out_r)?;
        assert_eq!(n, 4);
        for i in 0..4 {
            assert!((out_l[i] - in_l[i]).abs() < 1e-6);
            assert!((out_r[i] - in_r[i]).abs() < 1e-6);
        }

        // Bounds check rejects oversized writes cleanly without panicking.
        let too_long = vec![0.0_f32; 513];
        assert!(daw.write_inputs(&too_long, &too_long).is_err());
        Ok(())
    }

    #[test]
    fn postcard_named_pipe_roundtrip() -> Result<(), Box<dyn std::error::Error>> {
        let pipe = host_pipe_name(&format!("test-{}", Uuid::new_v4().simple()));
        let listener = bind_host_pipe(&pipe)?;

        let server = thread::spawn(move || -> Result<(), IpcError> {
            let mut conn = listener.accept()?;
            let req: HostRequest = read_frame(&mut conn)?;
            assert_eq!(req, HostRequest::Ping);
            write_frame(&mut conn, &HostResponse::Pong { pid: 4242 })?;

            let req2: HostRequest = read_frame(&mut conn)?;
            if let HostRequest::ProcessBlock {
                instance_id,
                num_frames,
                midi_events,
                ..
            } = req2
            {
                assert_eq!(instance_id, "slot_1");
                assert_eq!(num_frames, 128);
                assert_eq!(midi_events.len(), 1);
                write_frame(
                    &mut conn,
                    &HostResponse::Processed {
                        latency_samples: 64,
                    },
                )?;
            } else {
                write_frame(&mut conn, &HostResponse::Error("unexpected".to_string()))?;
            }
            Ok(())
        });

        let mut client = connect_host_pipe(&pipe)?;
        let pong = exchange_request(&mut client, &HostRequest::Ping)?;
        assert_eq!(pong, HostResponse::Pong { pid: 4242 });

        let proc_resp = exchange_request(
            &mut client,
            &HostRequest::ProcessBlock {
                instance_id: "slot_1".to_string(),
                num_frames: 128,
                sample_pos: 1024,
                bpm: 128.0,
                is_playing: true,
                midi_events: vec![PluginMidiEvent {
                    sample_offset: 0,
                    status: 0x90,
                    data1: 60,
                    data2: 100,
                }],
                param_changes: vec![ParamChangeEvent {
                    param_id: 0,
                    value: 1.5,
                }],
            },
        )?;
        assert_eq!(
            proc_resp,
            HostResponse::Processed {
                latency_samples: 64
            }
        );

        let join_res = server
            .join()
            .map_err(|_| std::io::Error::other("server thread panicked"))?;
        join_res?;
        Ok(())
    }
}
