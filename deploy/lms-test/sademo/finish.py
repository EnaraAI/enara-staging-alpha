# The Saudi demo recording (record.mjs) -> demo_lesson.mp4: the whole page (1440x900, H.264, 30 fps) from the moment the
# teacher is on screen, with the teacher's own audio and the synthetic learner's lines mixed in at the times they were spoken
# (AAC). Silences longer than GAP_S (waits for an answer) are shortened to KEEP_S at each end; nothing else is cut.
# Also teacher.mp4 (the teacher stream alone) and 3 stills taken while the teacher speaks.
# Usage: python finish.py <out dir>
import json, os, subprocess, sys

import numpy as np

out = sys.argv[1]
GAP_S, KEEP_S = 3.0, 0.9
takes = json.load(open(os.path.join(out, 'takes.json')))
n = takes['best']
d = os.path.join(out, f'take{n}')
t = json.load(open(os.path.join(d, 'take.json')))
frames = json.load(open(os.path.join(d, 'frames.json')))
run = lambda *a: subprocess.run(a, check=True, capture_output=True)

t0 = t['roomAt'] / 1000 - 0.3                  # the call is up: the teacher's video is playing
t1 = t['endAt'] / 1000 - 1.0
fr = [(f, ts) for f, ts in frames if ts <= t1]
first = max([i for i, (_, ts) in enumerate(fr) if ts <= t0] or [0])
fr = fr[first:]
lines = []
for i, (f, ts) in enumerate(fr):
    start = max(ts, t0)
    end = fr[i + 1][1] if i + 1 < len(fr) else t1
    if end <= start:
        continue
    lines += [f"file '{os.path.join(d, 'frames', f)}'", f'duration {end - start:.4f}']
lines.append(f"file '{os.path.join(d, 'frames', fr[-1][0])}'")
open(os.path.join(d, 'frames.txt'), 'w').write('\n'.join(lines) + '\n')
dur = t1 - t0
run('ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', os.path.join(d, 'frames.txt'),
    '-vf', 'fps=30,scale=1440:900:force_original_aspect_ratio=decrease,pad=1440:900:(ow-iw)/2:(oh-ih)/2,format=yuv420p',
    '-t', f'{dur:.3f}', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', os.path.join(d, 'page.mp4'))

# audio: the teacher (from its recorder start) + each learner line at its own time
ins, flt = [], []
k = 0
if t.get('rec', {}).get('audio'):
    ins += ['-i', os.path.join(d, 'teacher.webm')]
    flt.append(f"[{k}:a]aresample=48000,adelay={max(0, int((t['rec']['t0'] / 1000 - t0) * 1000))}:all=1[a{k}]"); k += 1
for u in t['turns']:
    ins += ['-i', os.path.join(d, 'debug', u['wav'])]
    flt.append(f"[{k}:a]aresample=48000,volume=0.9,adelay={max(0, int((u['start'] / 1000 - t0) * 1000))}:all=1[a{k}]"); k += 1
flt.append(''.join(f'[a{i}]' for i in range(k)) + f'amix=inputs={k}:normalize=0:duration=longest,apad,atrim=0:{dur:.3f}[mix]')
run('ffmpeg', '-y', '-loglevel', 'error', *ins, '-filter_complex', ';'.join(flt), '-map', '[mix]', '-ac', '2', '-ar', '48000',
    '-c:a', 'pcm_s16le', os.path.join(d, 'mix.wav'))

# dead waits: silent stretches longer than GAP_S keep KEEP_S at each end
pcm = run('ffmpeg', '-loglevel', 'error', '-i', os.path.join(d, 'mix.wav'), '-ac', '1', '-ar', '16000', '-f', 's16le', '-').stdout
a = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
W = 4000  # 0.25 s
m = len(a) // W
rms = np.sqrt((a[:m * W].reshape(m, W) ** 2).mean(1) + 1e-12)
loud = rms > 0.006
keep, cut, i = [], [], 0
while i < m:
    j = i
    while j < m and loud[j] == loud[i]:
        j += 1
    s, e = i * 0.25, j * 0.25
    if not loud[i] and e - s > GAP_S:
        keep += [(s, s + KEEP_S), (e - KEEP_S, e)]
        cut.append(round(e - s - 2 * KEEP_S, 1))
    else:
        keep.append((s, e))
    i = j
keep[-1] = (keep[-1][0], dur)
expr = '+'.join(f'between(t,{s:.3f},{e:.3f})' for s, e in keep)
mp4 = os.path.join(out, 'demo_lesson.mp4')
run('ffmpeg', '-y', '-loglevel', 'error', '-i', os.path.join(d, 'page.mp4'), '-i', os.path.join(d, 'mix.wav'),
    '-vf', f"select='{expr}',setpts=N/30/TB", '-af', f"aselect='{expr}',asetpts=N/SR/TB",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
    '-t', '120', '-movflags', '+faststart', mp4)
run('ffmpeg', '-y', '-loglevel', 'error', '-fflags', '+genpts', '-i', os.path.join(d, 'teacher.webm'), '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', os.path.join(out, 'teacher.mp4'))

probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4], check=True, capture_output=True, text=True).stdout)
fdur = float(probe['format']['duration'])
v = next(s for s in probe['streams'] if s['codec_type'] == 'video')
# 3 stills while the teacher speaks, spread out (loudest 0.5 s windows of the final audio, at least 25 s apart)
pcm = run('ffmpeg', '-loglevel', 'error', '-i', mp4, '-ac', '1', '-ar', '16000', '-f', 's16le', '-').stdout
b = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
m = len(b) // 8000
r2 = np.sqrt((b[:m * 8000].reshape(m, 8000) ** 2).mean(1) + 1e-12)
times = []
for idx in np.argsort(-r2):
    tt = idx * 0.5 + 0.25
    if 2 < tt < fdur - 2 and all(abs(tt - u) >= min(25, fdur / 4) for u in times):
        times.append(tt)
    if len(times) == 3:
        break
while len(times) < 3:
    times.append(fdur * (len(times) + 1) / 4)
for kk, tt in enumerate(sorted(times), 1):
    run('ffmpeg', '-y', '-loglevel', 'error', '-ss', f'{tt:.2f}', '-i', mp4, '-frames:v', '1', os.path.join(out, f'still_{kk}.png'))
stats = {'take': n, 'seconds': round(fdur, 1), 'raw_seconds': round(dur, 1), 'size': f"{v['width']}x{v['height']}", 'fps': v.get('r_frame_rate'),
         'codec': v.get('codec_name'), 'audio': [s['codec_name'] for s in probe['streams'] if s['codec_type'] == 'audio'],
         'waits_shortened_s': cut, 'stills_s': [round(x, 1) for x in sorted(times)], 'frames_in': len(fr)}
json.dump(stats, open(os.path.join(out, 'video.json'), 'w'))
print('VIDEO', json.dumps(stats))
