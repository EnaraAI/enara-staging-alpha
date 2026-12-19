# Handwriting test, round 2 (owner: improve the reading, 19 Dec 2026): three ways of reading, all fixed BEFORE any result is seen,
# measured on fresh pages that round 1 never used:
#   A  round 1's prompt (baseline, reproduced)
#   B  a prompt written for Arabic handwriting: line by line, every letter as written (dots, hamza, taa marbuta, alef maqsura), no
#      fixing of the writer's spelling or grammar, no added diacritics
#   C  B, then a second call that checks B's draft against the image line by line and fixes only reading mistakes
# Spend is counted from usage ($4 / $20 per MTok) and the run stops before CLAUDE_LIMIT_USD. Texts stay on the runner.
# Usage: python -I ocr2.py sample.json ocr2.json
import base64, io, json, os, sys, time
import anthropic
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import cer, norm, raw, wer

MODEL = 'claude-opus-5-5'
IN_USD, OUT_USD = 4 / 1e6, 20 / 1e6
LIMIT = float(os.environ.get('CLAUDE_LIMIT_USD', '3.5'))
A = ('This is a scanned page of Arabic handwriting. Transcribe the handwritten Arabic text exactly as it is written, word for word '
     'and line by line, keeping the writer\'s own spelling mistakes, letters and punctuation; do not correct, complete or rephrase '
     'anything. If a word cannot be read, give your best reading of its letters. Reply with the transcription only.')
B = ('This is a scanned page of handwritten Arabic (naskh/ruq\'a style). Your job is an exact diplomatic transcription, as a careful '
     'human transcriber would make it:\n'
     '- Go line by line, from the top line to the bottom one, right to left, and write one output line per handwritten line.\n'
     '- Write every word exactly as the writer formed it: the dots of each letter, hamza or no hamza (ا أ إ آ ء ؤ ئ), taa marbuta '
     'or haa (ة ه), alef maqsura or yaa (ى ي), and any letter the writer added or left out.\n'
     '- Do NOT correct spelling, grammar or word choice, and do not complete or improve sentences: a student\'s mistakes must stay.\n'
     '- Do not add diacritics (harakat) unless the writer wrote them. Keep the writer\'s punctuation and digits as written.\n'
     '- When a word is hard to read, look at the shapes of its letters and the dots, not at what the sentence "should" say, and give '
     'your best letter-by-letter reading.\n'
     'Reply with the transcription only, nothing else.')
C2 = ('Here is a scanned page of handwritten Arabic and a draft transcription of it. Check the draft against the image line by line '
      'and word by word. Fix only READING mistakes: a word the draft misread, missed, added or split/joined differently from the page. '
      'Keep the writer\'s own spelling and grammar mistakes exactly as written, and do not add diacritics. Reply with the full '
      'corrected transcription only, one line per handwritten line.\n\nDraft:\n')


def jpeg(path):
    im = Image.open(path).convert('L')
    s = 1568 / max(im.size)
    if s < 1: im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    b = io.BytesIO(); im.save(b, 'JPEG', quality=90)
    return base64.standard_b64encode(b.getvalue()).decode()


client = anthropic.Anthropic()
spent = 0.0


def ask(img, text):
    """One call; returns (text or None, error code or None). Adds the call's cost to `spent`."""
    global spent
    try:
        r = client.beta.messages.create(
            model=MODEL, max_tokens=4000, betas=['server-side-fallback-2026-07-01'], fallbacks='default', output_config={'effort': 'low'},
            messages=[{'role': 'user', 'content': [{'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': img}}, {'type': 'text', 'text': text}]}])
    except anthropic.RateLimitError:
        return None, 'rate_limit'
    except anthropic.APIStatusError as e:
        return None, f'status_{e.status_code}'
    except anthropic.APIConnectionError:
        return None, 'connection'
    spent += r.usage.input_tokens * IN_USD + r.usage.output_tokens * OUT_USD
    if r.stop_reason == 'refusal': return None, 'refusal'
    return ''.join(b.text for b in r.content if b.type == 'text').strip(), None


sample = json.load(open(sys.argv[1]))
rows = []
for i, it in enumerate(sample):
    if spent >= LIMIT:
        print(f'OCR2_STOP budget ${spent:.3f} reached at {i}'); break
    img = jpeg(it['image'])
    row = {'id': it['id']}
    a, ea = ask(img, A)
    b, eb = ask(img, B)
    c, ec = ask(img, C2 + b) if b else (None, eb)
    for k, hyp, err in (('A', a, ea), ('B', b, eb), ('C', c, ec)):
        if hyp is None: row[k] = {'error': err}; continue
        row[k] = {'ocr': hyp, 'cer': cer(norm(it['text']), norm(hyp)), 'wer': wer(norm(it['text']), norm(hyp)),
                  'cer_raw': cer(raw(it['text']), raw(hyp)), 'wer_raw': wer(raw(it['text']), raw(hyp))}
    rows.append(row)
    print(f'OCR2 {i + 1}/{len(sample)} spent ${spent:.3f}', flush=True)
json.dump({'spent_usd': round(spent, 4), 'rows': rows}, open(sys.argv[2], 'w'), ensure_ascii=False)
for k in 'ABC':
    ok = [r[k] for r in rows if 'ocr' in r.get(k, {})]
    if ok:
        m = lambda f: sum(x[f] for x in ok) / len(ok)
        print(f'OCR2_DONE {k} n {len(ok)} CER {m("cer"):.3f} WER {m("wer"):.3f} (raw CER {m("cer_raw"):.3f} WER {m("wer_raw"):.3f})')
print(f'OCR2_SPENT ${spent:.3f}')
