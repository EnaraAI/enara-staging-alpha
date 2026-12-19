# Handwriting test, step 2: Claude (claude-opus-5-5) reads each sampled page. The key comes from the ANTHROPIC_API_KEY secret
# and is never printed. Spend is counted from each reply's usage ($4 / $20 per MTok) and the run stops before CLAUDE_LIMIT_USD.
# Usage: python -I ocr.py sample.json ocr.json   (texts stay on the runner; the artifact gets numbers only)
import base64, io, json, os, sys, time
import anthropic
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import cer, norm, raw, wer

MODEL = 'claude-opus-5-5'
IN_USD, OUT_USD = 4 / 1e6, 20 / 1e6
LIMIT = float(os.environ.get('CLAUDE_LIMIT_USD', '3.0'))
PROMPT = ('This is a scanned page of Arabic handwriting. Transcribe the handwritten Arabic text exactly as it is written, word for word '
          'and line by line, keeping the writer\'s own spelling mistakes, letters and punctuation; do not correct, complete or rephrase '
          'anything. If a word cannot be read, give your best reading of its letters. Reply with the transcription only.')


def jpeg(path):
    im = Image.open(path).convert('L')
    s = 1568 / max(im.size)
    if s < 1: im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    b = io.BytesIO(); im.save(b, 'JPEG', quality=90)
    return base64.standard_b64encode(b.getvalue()).decode()


client = anthropic.Anthropic()
sample = json.load(open(sys.argv[1]))
rows, spent = [], 0.0
for i, it in enumerate(sample):
    if spent >= LIMIT:
        print(f'OCR_STOP budget ${spent:.3f} reached at {i}'); break
    t0 = time.time()
    try:
        r = client.beta.messages.create(
            model=MODEL, max_tokens=4000, betas=['server-side-fallback-2026-07-01'], fallbacks='default',
            output_config={'effort': 'low'},
            messages=[{'role': 'user', 'content': [
                {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': jpeg(it['image'])}},
                {'type': 'text', 'text': PROMPT}]}])
    except anthropic.RateLimitError:
        rows.append({'id': it['id'], 'error': 'rate_limit'}); continue
    except anthropic.APIStatusError as e:
        rows.append({'id': it['id'], 'error': f'status_{e.status_code}'}); continue
    except anthropic.APIConnectionError:
        rows.append({'id': it['id'], 'error': 'connection'}); continue
    cost = r.usage.input_tokens * IN_USD + r.usage.output_tokens * OUT_USD
    spent += cost
    if r.stop_reason == 'refusal':
        rows.append({'id': it['id'], 'error': 'refusal', 'cost': cost}); continue
    hyp = ''.join(b.text for b in r.content if b.type == 'text').strip()
    rows.append({'id': it['id'], 'ocr': hyp, 'served_by': r.model, 'stop': r.stop_reason, 'in_tok': r.usage.input_tokens, 'out_tok': r.usage.output_tokens,
                 'cost': round(cost, 5), 'sec': round(time.time() - t0, 1),
                 'cer_raw': cer(raw(it['text']), raw(hyp)), 'wer_raw': wer(raw(it['text']), raw(hyp)),
                 'cer': cer(norm(it['text']), norm(hyp)), 'wer': wer(norm(it['text']), norm(hyp))})
    print(f'OCR {i + 1}/{len(sample)} cer {rows[-1]["cer"]:.3f} spent ${spent:.3f}', flush=True)
json.dump({'spent_usd': round(spent, 4), 'rows': rows}, open(sys.argv[2], 'w'), ensure_ascii=False)
ok = [x for x in rows if 'ocr' in x]
if ok:
    mean = lambda k: sum(x[k] for x in ok) / len(ok)
    print(f'OCR_DONE n {len(ok)} errors {len(rows) - len(ok)} CER {mean("cer"):.3f} WER {mean("wer"):.3f} (raw CER {mean("cer_raw"):.3f} WER {mean("wer_raw"):.3f}) spent ${spent:.3f}')
