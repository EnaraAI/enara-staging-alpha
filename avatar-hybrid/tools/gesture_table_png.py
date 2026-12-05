"""Render the gesture planner table (out/gestures/planner.json) as a PNG. Local CPU, Pillow with raqm (Arabic shaping).
python avatar-hybrid/tools/gesture_table_png.py <planner.json> <out.png>"""
import json
import re
import sys

from PIL import Image, ImageDraw, ImageFont

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONTB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
AR = re.compile(r"[؀-ۿ]")
COLS = [("#", 50), ("sentence", 900), ("LLM label", 150), ("final label", 160), ("rule used", 330), ("start", 90)]
COLOR = {"listen": (120, 120, 120), "explain": (60, 90, 160), "emphasis": (170, 60, 30), "count": (20, 130, 90),
         "point": (150, 40, 150), "ask": (200, 120, 0), "praise": (30, 150, 40), "encourage": (0, 140, 170)}


def wrap(d, text, font, width, rtl):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        kw = {"direction": "rtl", "language": "ar"} if rtl else {}
        if d.textlength(t, font=font, **kw) > width and cur:
            lines.append(cur)
            cur = w
        else:
            cur = t
    if cur:
        lines.append(cur)
    return lines


def main(src, out):
    data = json.load(open(src, encoding="utf-8"))
    groups = [(g["title"], g["rows"]) for g in data["groups"]] + [("Demo text (fusha, used for the new video)",
                                                                   data["demo"])]
    f, fb, fs = ImageFont.truetype(FONT, 20), ImageFont.truetype(FONTB, 20), ImageFont.truetype(FONT, 17)
    W = sum(w for _, w in COLS) + 40
    probe = ImageDraw.Draw(Image.new("RGB", (10, 10)))
    blocks = []
    for title, rows in groups:
        rr = []
        for r in rows:
            rtl = bool(AR.search(r["sentence"]))
            lines = wrap(probe, r["sentence"], f, COLS[1][1] - 20, rtl)
            rr.append((r, rtl, lines, max(1, len(lines)) * 28 + 12))
        blocks.append((title, rr))
    H = 120 + sum(46 + 36 + 20 + sum(h for *_, h in rr) for _, rr in blocks) + 30
    im = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(im)
    n = sum(len(rows) for _, rows in groups[:-1])
    d.text((20, 18), f"Gesture planner: {n} real tutor sentences (LLM label, then code rules, start = first word in "
                     f"the TTS audio)", font=ImageFont.truetype(FONTB, 26), fill=(0, 0, 0))
    d.text((20, 84), f"LLM = {data.get('llm_source', '?')}", font=fs, fill=(0, 0, 150))
    d.text((20, 60), "red row = the code changed the LLM's label.  rules: ? -> ask | enumeration -> count | board "
                     "reference -> point | praise words -> praise | point needs board | no count/point twice | < 1.2 s -> explain",
           font=fs, fill=(90, 90, 90))
    y = 120
    for title, rr in blocks:
        d.text((20, y + 10), title, font=fb, fill=(0, 0, 0))
        y += 46
        x = 20
        d.rectangle((20, y, W - 20, y + 36), fill=(235, 238, 245))
        for name, w in COLS:
            d.text((x + 8, y + 8), name, font=fb, fill=(40, 40, 40))
            x += w
        y += 36
        for r, rtl, lines, h in rr:
            changed = r["llm"] != r["final"]
            if changed:
                d.rectangle((20, y, W - 20, y + h), fill=(255, 236, 236))
            d.line((20, y + h, W - 20, y + h), fill=(220, 220, 220))
            x = 20
            d.text((x + 8, y + 8), str(r["i"]), font=f, fill=(0, 0, 0))
            x += COLS[0][1]
            for k, ln in enumerate(lines):
                if rtl:
                    tw = d.textlength(ln, font=f, direction="rtl", language="ar")
                    d.text((x + COLS[1][1] - 12 - tw, y + 6 + 28 * k), ln, font=f, fill=(0, 0, 0), direction="rtl",
                           language="ar")
                else:
                    d.text((x + 8, y + 6 + 28 * k), ln, font=f, fill=(0, 0, 0))
            x += COLS[1][1]
            d.text((x + 8, y + 8), r["llm"], font=f, fill=(80, 80, 80))
            x += COLS[2][1]
            d.text((x + 8, y + 8), r["final"], font=fb, fill=COLOR.get(r["final"], (0, 0, 0)))
            x += COLS[3][1]
            d.text((x + 8, y + 9), r["rule"], font=fs, fill=(170, 0, 0) if changed else (60, 60, 60))
            x += COLS[4][1]
            d.text((x + 8, y + 8), f"{r['start']:.2f}", font=f, fill=(0, 0, 0))
            y += h
        y += 20
    im.crop((0, 0, W, y + 10)).save(out)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
