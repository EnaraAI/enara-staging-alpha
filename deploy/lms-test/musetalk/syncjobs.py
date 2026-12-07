# SyncNet jobs for the recorded live lesson (lesson.mp4 from finish.py): the whole recording, each stretch where the
# teacher speaks (from the audio: 0.5 s windows above -38 dBFS, joined over gaps under 1.2 s, kept when 3 s or longer),
# and a sanity row with the audio delayed 300 ms (the found offset must move by about 7-8 frames).
# Usage: python syncjobs.py <out dir>  -> <out dir>/sync_jobs.json
import json, os, subprocess, sys

import numpy as np

out = sys.argv[1]
mp4 = os.path.join(out, 'lesson.mp4')
v = json.load(open(os.path.join(out, 'video.json')))
pcm = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', mp4, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
                     check=True, capture_output=True).stdout
a = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
n = len(a) // 8000
db = 20 * np.log10(np.sqrt((a[:n * 8000].reshape(n, 8000) ** 2).mean(1)) + 1e-9)
on = db > -38
segs, s = [], None
for i, x in enumerate(on):
    if x and s is None:
        s = i
    if not x and s is not None:
        segs.append([s * 0.5, i * 0.5]); s = None
if s is not None:
    segs.append([s * 0.5, n * 0.5])
joined = []
for g in segs:
    if joined and g[0] - joined[-1][1] < 1.2:
        joined[-1][1] = g[1]
    else:
        joined.append(g)
speech = [g for g in joined if g[1] - g[0] >= 3.0]
vf = 'crop=558:314:506:28,scale=640:360:flags=bicubic' if v.get('stream_size', v.get('size')) == '1280x720' else ''
jobs = {'sources': {'live': {'video': mp4, 'vf': vf, 'audio': mp4}},
        'evals': [{'label': 'live lesson, whole recording', 'src': 'live'},
                  {'label': 'live lesson, whole, audio +300 ms (sanity)', 'src': 'live', 'shift_ms': 300, 'sanity': 'shift'}]
                 + [{'label': f'teacher speaks {a_:.1f}-{b_:.1f} s', 'src': 'live', 'a': a_, 'b': b_} for a_, b_ in speech]}
json.dump(jobs, open(os.path.join(out, 'sync_jobs.json'), 'w'), indent=1)
print('SYNC_JOBS', len(speech), 'speech stretches,', round(sum(b - a for a, b in speech), 1), 's of', v.get('stream_seconds', v.get('seconds')), 's; crop', vf or 'none')
