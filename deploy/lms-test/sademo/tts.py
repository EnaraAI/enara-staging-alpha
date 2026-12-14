# Synthetic learner speech for the Saudi demo recording (Piper neural TTS, SYNTHETIC voices): "en" en_US-ryan-medium,
# "ar" ar_JO-kareem-medium. Protocol: one JSON object per stdin line {"text", "voice", "out"}; writes a 48 kHz mono 16-bit WAV
# and prints "ok <out>". Usage: python tts.py voices_dir
import json, os, subprocess, sys, wave

from piper import PiperVoice

voices_dir = sys.argv[1]
VOICES = {'en': 'en_US-ryan-medium', 'ar': 'ar_JO-kareem-medium'}
loaded = {}
for line in sys.stdin:
    if not line.strip():
        continue
    req = json.loads(line)
    name, out = req['voice'], req['out']
    if name not in loaded:
        loaded[name] = PiperVoice.load(os.path.join(voices_dir, VOICES[name] + '.onnx'))
    raw = out + '.raw.wav'
    with wave.open(raw, 'wb') as wf:
        loaded[name].synthesize_wav(req['text'], wf)
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-af', 'aresample=48000,adelay=250:all=1,apad=pad_dur=0.4',
                    '-ac', '1', '-ar', '48000', '-sample_fmt', 's16', out], check=True)
    os.remove(raw)
    print(f'ok {out}', flush=True)
