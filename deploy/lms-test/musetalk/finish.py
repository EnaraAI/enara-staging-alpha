# The recorded lesson (lesson.webm from lesson.mjs) -> lesson.mp4 (H.264 + AAC) and 4 stills taken while the teacher
# speaks (the loudest 0.5 s windows of the teacher's own audio, at least 8 s apart), plus a stats line.
# Usage: python finish.py <out dir>
import json, os, subprocess, sys

import numpy as np

out = sys.argv[1]
src, mp4 = os.path.join(out, 'lesson.webm'), os.path.join(out, 'lesson.mp4')
run = lambda *a: subprocess.run(a, check=True, capture_output=True)
run('ffmpeg', '-y', '-loglevel', 'error', '-fflags', '+genpts', '-i', src, '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '20', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', mp4)
probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4],
                                  check=True, capture_output=True, text=True).stdout)
dur = float(probe['format']['duration'])
v = next(s for s in probe['streams'] if s['codec_type'] == 'video')
has_audio = any(s['codec_type'] == 'audio' for s in probe['streams'])

times = []
if has_audio:
    pcm = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', mp4, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
                         check=True, capture_output=True).stdout
    a = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
    win = 8000
    n = len(a) // win
    rms = np.sqrt((a[:n * win].reshape(n, win) ** 2).mean(1) + 1e-12)
    for i in np.argsort(-rms):
        t = i * 0.5 + 0.25
        if rms[i] < 0.01 or t < 1 or t > dur - 1:
            continue
        if all(abs(t - u) >= 8 for u in times):
            times.append(t)
        if len(times) == 4:
            break
while len(times) < 4:  # silent or short recording: spread evenly
    times.append(dur * (len(times) + 1) / 5)
times.sort()
for k, t in enumerate(times, 1):
    run('ffmpeg', '-y', '-loglevel', 'error', '-ss', f'{t:.2f}', '-i', mp4, '-frames:v', '1', os.path.join(out, f'still_{k}_{t:.0f}s.png'))
stats = {'seconds': round(dur, 1), 'size': f"{v['width']}x{v['height']}", 'frames': int(v.get('nb_frames') or 0),
         'audio': has_audio, 'stills_s': [round(t, 1) for t in times]}
json.dump(stats, open(os.path.join(out, 'video.json'), 'w'))
print('VIDEO', json.dumps(stats))
