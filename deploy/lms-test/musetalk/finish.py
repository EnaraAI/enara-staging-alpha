# One recorded lesson (a lesson dir from lesson.mjs) -> lesson.mp4 (the teacher's room stream + voice, H.264 + AAC; for the
# lip-sync check), page.mp4 (the whole page, board + tutor, with the teacher's voice laid in at the right time) and 4 stills
# of the page taken while the teacher speaks (the loudest 0.5 s windows of the teacher's own audio, at least 8 s apart).
# Usage: python finish.py <lesson dir>
import json, os, subprocess, sys

import numpy as np

d = sys.argv[1]
run = lambda *a: subprocess.run(a, check=True, capture_output=True)


def probe(p):
    j = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', p],
                                  check=True, capture_output=True, text=True).stdout)
    v = next(s for s in j['streams'] if s['codec_type'] == 'video')
    return float(j['format']['duration']), v, any(s['codec_type'] == 'audio' for s in j['streams'])


src, mp4 = os.path.join(d, 'lesson.webm'), os.path.join(d, 'lesson.mp4')
run('ffmpeg', '-y', '-loglevel', 'error', '-fflags', '+genpts', '-i', src, '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '20', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', mp4)
dur, v, has_audio = probe(mp4)
stats = {'stream_seconds': round(dur, 1), 'stream_size': f"{v['width']}x{v['height']}", 'audio': has_audio}

# the whole page: Playwright's page video (from the page's creation) + the teacher's voice (from the recorder's start)
meta = json.load(open(os.path.join(d, 'lesson.json'))) if os.path.exists(os.path.join(d, 'lesson.json')) else {}
pw, page = os.path.join(d, 'page.webm'), os.path.join(d, 'page.mp4')
if os.path.exists(os.path.join(d, 'page_x11.mkv')):  # the 30 fps screen recording, when there is one
    pw = os.path.join(d, 'page_x11.mkv')
shot_src, off = mp4, 0.0
if os.path.exists(pw) and has_audio and meta.get('rec') and meta.get('page_epoch'):
    off = max(0.0, (meta['rec']['epoch'] - meta['page_epoch']) / 1000)
    run('ffmpeg', '-y', '-loglevel', 'error', '-i', pw, '-itsoffset', f'{off:.3f}', '-i', src, '-map', '0:v', '-map', '1:a',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-r', '30' if pw.endswith('.mkv') else '25', '-c:a', 'aac', '-b:a', '128k',
        '-movflags', '+faststart', page)
    pdur, pv, _ = probe(page)
    stats.update(page_seconds=round(pdur, 1), page_size=f"{pv['width']}x{pv['height']}", voice_offset_s=round(off, 2), page_source=os.path.basename(pw))
    # smoothness: the share of page frames that repeat the one before (mpdecimate drops near-identical frames)
    try:
        n_in = int(subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', page], check=True, capture_output=True, text=True).stdout.strip())
        dec = subprocess.run(['ffmpeg', '-v', 'error', '-i', page, '-vf', 'mpdecimate=hi=64*4:lo=64:frac=0.1', '-an', '-f', 'framemd5', '-'], check=True, capture_output=True, text=True).stdout
        n_out = sum(1 for ln in dec.splitlines() if ln and not ln.startswith('#'))
        stats.update(page_fps=30 if pw.endswith('.mkv') else 25, page_repeat_pct=round(100 * (1 - n_out / max(1, n_in)), 1))
    except Exception as e:  # noqa: BLE001
        stats['page_repeat_pct'] = f'not measured ({type(e).__name__})'
    shot_src = page

# 4 stills while the teacher speaks (times on the stream's clock, shifted onto the page video's clock)
pcm = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', mp4, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
                     check=True, capture_output=True).stdout if has_audio else b''
times = []
if pcm:
    a = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768
    n = len(a) // 8000
    rms = np.sqrt((a[:n * 8000].reshape(n, 8000) ** 2).mean(1) + 1e-12)
    for i in np.argsort(-rms):
        t = i * 0.5 + 0.25
        if rms[i] < 0.01 or t < 1 or t > dur - 1:
            continue
        if all(abs(t - u) >= 8 for u in times):
            times.append(t)
        if len(times) == 4:
            break
while len(times) < 4:
    times.append(dur * (len(times) + 1) / 5)
times.sort()
for k, t in enumerate(times, 1):
    run('ffmpeg', '-y', '-loglevel', 'error', '-ss', f'{t + off:.2f}', '-i', shot_src, '-frames:v', '1',
        os.path.join(d, f'still_{k}_{t:.0f}s.png'))
stats['stills_s'] = [round(t, 1) for t in times]
stats['stills_from'] = os.path.basename(shot_src)
json.dump(stats, open(os.path.join(d, 'video.json'), 'w'))
print('VIDEO', os.path.basename(d.rstrip('/')), json.dumps(stats))
