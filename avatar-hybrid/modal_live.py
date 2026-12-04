"""Live avatar worker on Modal (deployed app "avatar-live").

Step 2a: transport only. The gateway on the owner's server POSTs a short-lived publish-only LiveKit token; the worker
joins that room and plays a recorded clip as real-time video + audio tracks. No GPU yet. The LiveKit address is fixed
here, so a caller can only make the worker talk to the owner's LiveKit with a token minted by the owner's gateway.
"""
from pathlib import Path

import modal

app = modal.App("avatar-live")
LK_URL = "wss://live.84-13-140-120.sslip.io"
W = H = 576
FPS, SR = 16, 48000
OUT_FRAME, LEAD = 131, 0.5  # speech2.mp4: fade to the idle loop at frame 131; tell the page LEAD seconds before
LAND_S = 110 / 16  # idle loop time that matches that frame

img = (modal.Image.debian_slim(python_version="3.11").apt_install("ffmpeg")
       .pip_install("livekit==1.3.0", "numpy==2.2.6", "fastapi[standard]==0.115.12")
       .add_local_file(str(Path(__file__).parent / "server/site/speech2.mp4"), "/root/clip1.mp4"))


@app.function(image=img, cpu=2, memory=2048, timeout=300, max_containers=2)
async def speak_clip(token: str, clip: str = "1") -> dict:
    import asyncio
    import json
    import subprocess
    import time

    import numpy as np
    from livekit import rtc

    t_in = time.time()
    ff = ["ffmpeg", "-loglevel", "error", "-i", "/root/clip1.mp4"]
    v = subprocess.run(ff + ["-an", "-f", "rawvideo", "-pix_fmt", "rgba", "-"], capture_output=True).stdout
    a = subprocess.run(ff + ["-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"], capture_output=True).stdout
    frames = np.frombuffer(v, np.uint8).reshape(-1, H, W, 4)
    room = rtc.Room()
    await room.connect(LK_URL, token)
    t_conn = time.time()
    vs, asrc = rtc.VideoSource(W, H), rtc.AudioSource(SR, 1)
    vt = rtc.LocalVideoTrack.create_video_track("teacher-video", vs)
    at = rtc.LocalAudioTrack.create_audio_track("teacher-audio", asrc)
    lp = room.local_participant
    await lp.publish_track(vt, rtc.TrackPublishOptions(
        source=rtc.TrackSource.SOURCE_CAMERA, simulcast=False,
        video_encoding=rtc.VideoEncoding(max_framerate=FPS, max_bitrate=1_500_000)))
    await lp.publish_track(at, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
    vs.capture_frame(rtc.VideoFrame(W, H, rtc.VideoBufferType.RGBA, frames[0].tobytes()))
    await asyncio.sleep(0.6)  # let the page subscribe before the first word
    t0 = time.time()

    async def video():
        told = False
        for i, f in enumerate(frames):
            d = t0 + i / FPS - time.time()
            if d > 0:
                await asyncio.sleep(d)
            vs.capture_frame(rtc.VideoFrame(W, H, rtc.VideoBufferType.RGBA, f.tobytes()))
            if not told and i >= OUT_FRAME - int(LEAD * FPS):
                told = True
                await lp.publish_data(json.dumps({"t": "land", "at": LAND_S, "lead": LEAD}).encode(), reliable=True)

    async def audio():
        n = SR // 50  # 20 ms
        pcm = np.frombuffer(a, np.int16)
        for i in range(0, len(pcm) - n + 1, n):
            await asrc.capture_frame(rtc.AudioFrame(pcm[i:i + n].tobytes(), SR, 1, n))
        await asrc.wait_for_playout()

    await asyncio.gather(video(), audio())
    await asyncio.sleep(0.4)
    await room.disconnect()
    return {"frames": len(frames), "connect_s": round(t_conn - t_in, 2), "play_s": round(time.time() - t0, 2)}


@app.function(image=img, cpu=0.25, max_containers=2)
@modal.fastapi_endpoint(method="POST")
def speak(body: dict) -> dict:
    tok = str(body.get("token", ""))
    if not 20 < len(tok) < 2000:
        return {"ok": False}
    speak_clip.spawn(tok, str(body.get("clip", "1"))[:16])
    return {"ok": True}
