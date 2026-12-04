from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
import websockets
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parent.parent
_VENV_PY = ROOT / ".venv" / "Scripts" / "python.exe"
PYTHON_EXE = str(_VENV_PY) if _VENV_PY.exists() else sys.executable
TEST_PORT = 8779
TEST_URL = f"http://127.0.0.1:{TEST_PORT}"
TEST_WS = f"ws://127.0.0.1:{TEST_PORT}/ws"


@pytest.mark.asyncio
async def test_mcp_client_composes_demo_and_syncs_live_over_websocket(tmp_path: Path):
    """
    Full integration test:
    1. Starts real FastAPI + WebSocket state_server on TEST_PORT.
    2. Connects a real WebSocket UI listener.
    3. Connects an official MCP stdio client to python/mcp_server.py.
    4. Composes a multi-track Folk/Synthpop demo via MCP tools, renders & analyzes mix,
       checks Parthenos Brain search privacy, and verifies live WebSocket broadcasts!
    """
    env = dict(os.environ)
    env["AETHER_PORT"] = str(TEST_PORT)
    env["AETHER_HOST"] = "127.0.0.1"
    env["VIRGO_PROJECTS_DIR"] = str(tmp_path / "test_projects")

    server_proc = subprocess.Popen(
        [PYTHON_EXE, str(ROOT / "python" / "state_server.py")],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    try:
        # Wait for state_server health
        healthy = False
        for _ in range(40):
            try:
                r = httpx.get(f"{TEST_URL}/api/health", timeout=1.0)
                if r.status_code == 200:
                    healthy = True
                    break
            except Exception:
                await asyncio.sleep(0.25)
        assert healthy, "State server failed to boot"

        ws_events: list[dict] = []

        async def ws_listener(stop_evt: asyncio.Event):
            async with websockets.connect(TEST_WS) as ws:
                while not stop_evt.is_set():
                    try:
                        msg = await asyncio.wait_for(ws.recv(), timeout=0.4)
                        ws_events.append(json.loads(msg))
                    except asyncio.TimeoutError:
                        continue

        stop_evt = asyncio.Event()
        ws_task = asyncio.create_task(ws_listener(stop_evt))
        await asyncio.sleep(0.4)

        # Connect real MCP Client over stdio to mcp_server.py
        server_params = StdioServerParameters(
            command=PYTHON_EXE,
            args=[str(ROOT / "python" / "mcp_server.py")],
            env=env,
        )

        async with stdio_client(server_params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                tools_res = await session.list_tools()
                tool_names = {t.name for t in tools_res.tools}
                assert len(tool_names) >= 32
                assert "export_daw_project" in tool_names
                assert "auto_fix_mix" in tool_names
                assert {"create_project", "generate_chord_progression", "set_step_pattern", "apply_autotune", "create_vocaloid_line", "render_preview", "export_song", "vault_search_music_memory"} <= tool_names

                async def call(name: str, args: dict):
                    res = await session.call_tool(name, args)
                    txt = res.content[0].text
                    return json.loads(txt)

                # 1. Create a brand new Folk-Synthpop crossover demo
                proj_res = await call(
                    "create_project",
                    {
                        "name": "MCP Live Folk-Synthpop Demo",
                        "genre": "Folk",
                        "bpm": 112.0,
                        "key": "G",
                        "scale": "major",
                        "with_starter_tracks": False,
                    },
                )
                assert proj_res.get("_live_synced") is True

                # 2. Add Drums, SF2 Steel Guitar Chords, Synthpop Bass, and Vocaloid Lead
                t_drums = (await call("add_track", {"name": "Folk Drums", "track_type": "drums", "drum_kit": "folk_acoustic"}))["track"]
                t_chords = (await call("add_track", {"name": "Steel Guitar", "track_type": "sf2", "sf2_program": 25}))["track"]
                t_bass = (await call("add_track", {"name": "Juno Bass", "track_type": "midi", "preset_name": "Neon Juno Bass"}))["track"]
                t_vox = (await call("add_track", {"name": "Lead Vocaloid", "track_type": "audio"}))["track"]

                # 3. Compose pattern, chords, bassline, automation, FX, and Vocaloid line
                await call("set_step_pattern", {"track_id": t_drums["id"], "lanes": {"kick": [0, 6, 8, 10], "snare": [4, 12], "chh": [0, 2, 4, 6, 8, 10, 12, 14]}})
                await call("generate_chord_progression", {"track_id": t_chords["id"], "progression": ["I", "V", "vi", "IV"], "voicing": "strum", "octave": 4})
                await call("humanize_midi", {"track_id": t_chords["id"]})
                await call("write_midi_notes", {
                    "track_id": t_bass["id"],
                    "notes": [
                        {"pitch": 43, "start_beat": 0.0, "duration_beat": 3.5, "velocity": 105},
                        {"pitch": 38, "start_beat": 4.0, "duration_beat": 3.5, "velocity": 105},
                    ],
                    "replace": True,
                })
                await call("add_or_update_fx", {"track_id": t_chords["id"], "fx_type": "reverb", "params": {"style": "hall", "mix": 0.28}})
                await call("set_automation_curve", {
                    "track_id": t_bass["id"],
                    "target": "filter_cutoff",
                    "points": [{"beat": 0.0, "value": 0.25}, {"beat": 8.0, "value": 0.72}],
                })
                await call("create_vocaloid_line", {
                    "track_id": t_vox["id"],
                    "lyrics": "Golden skies over neon roads",
                    "notes": [
                        {"pitch": 67, "start_beat": 0.0, "duration_beat": 1.0},
                        {"pitch": 71, "start_beat": 1.0, "duration_beat": 1.0},
                        {"pitch": 74, "start_beat": 2.0, "duration_beat": 1.0},
                        {"pitch": 72, "start_beat": 3.0, "duration_beat": 1.0},
                        {"pitch": 71, "start_beat": 4.0, "duration_beat": 1.5},
                    ],
                    "backend": "formant_synth",
                })
                await call("apply_autotune", {"track_id": t_vox["id"], "mode": "folk_gentle", "retune_speed_ms": 45.0, "humanize": 0.45})

                # 4. Render & analyze mix via MCP
                preview = await call("render_preview", {"start_beat": 0.0, "end_beat": 8.0})
                assert Path(preview["preview_path"]).exists()
                assert not preview["analysis"]["is_silent"]
                assert preview["analysis"]["clipping_events"] == 0
                assert "integrated_lufs" in preview["analysis"]
                assert len(preview["analysis"]["bands"]) == 6

                # 5. Export master WAV + bus stems via MCP
                exp = await call("export_song", {"format": "wav", "target_lufs": -14.0, "export_stems": "buses", "output_dir": str(tmp_path / "mcp_exports"), "start_beat": 0.0, "end_beat": 8.0})
                assert Path(exp["master_path"]).exists()
                assert len(exp["stems"]) >= 3

                # 6. Verify Parthenos Brain memory search is safely optional & strictly excludes private notes
                vault_res = await call("vault_search_music_memory", {"query": "workflow", "limit": 5})
                if os.environ.get("PARTHENOS_VAULT", "").strip():
                    assert vault_res.get("ok") is True
                else:
                    assert vault_res.get("ok") is False
                    assert vault_res.get("results") == []
                for item in vault_res.get("results", []):
                    assert item.get("visibility", "public") != "private"

                # 7. Verify warm batch vocal synthesis + built-in sanity checks + single-turn preview render
                v_trk = await call("add_track", {"name": "Batch Vocal", "track_type": "audio", "bus": "vocals"})
                v_tid = v_trk["track"]["id"]
                batch_res = await call(
                    "create_vocaloid_batch",
                    {
                        "items": [
                            {
                                "track_id": v_tid,
                                "lyrics": "Star light",
                                "notes": [
                                    {"pitch": 64, "start_beat": 0.0, "duration_beat": 1.0, "lyric": "Star"},
                                    {"pitch": 67, "start_beat": 1.0, "duration_beat": 1.0, "lyric": "light"},
                                ],
                                "backend": "formant_synth",
                                "start_beat": 0.0,
                                "clip_name": "Hook A",
                            },
                            {
                                "track_id": v_tid,
                                "lyrics": "Glow bright",
                                "notes": [
                                    {"pitch": 67, "start_beat": 0.0, "duration_beat": 1.0, "lyric": "Glow"},
                                    {"pitch": 72, "start_beat": 1.0, "duration_beat": 1.0, "lyric": "bright"},
                                ],
                                "backend": "formant_synth",
                                "start_beat": 4.0,
                                "clip_name": "Hook B",
                            },
                        ],
                        "clear_tracks": True,
                        "render_preview": True,
                        "preview_start_beat": 0.0,
                        "preview_end_beat": 8.0,
                    },
                )
                assert batch_res["count"] == 2
                assert all(c["sanity_ok"] for c in batch_res["clips"])
                assert Path(batch_res["preview_path"]).exists()
                assert "integrated_lufs" in batch_res["analysis"]

        await asyncio.sleep(0.3)
        stop_evt.set()
        await ws_task

        # Confirm WebSocket Desktop UI received live MCP updates in real time!
        mcp_broadcasts = [e for e in ws_events if e.get("source") == "mcp"]
        assert len(mcp_broadcasts) >= 8, f"Expected live MCP broadcasts over WebSocket, got {len(mcp_broadcasts)}"
        final_proj = mcp_broadcasts[-1]["project"]
        assert final_proj["name"] == "MCP Live Folk-Synthpop Demo"
        assert len(final_proj["tracks"]) == 5

    finally:
        server_proc.terminate()
        try:
            server_proc.wait(timeout=5)
        except Exception:
            server_proc.kill()
