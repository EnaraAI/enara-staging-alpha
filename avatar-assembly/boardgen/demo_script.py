"""Board script for the 30 s demo (until the motion agent's v2 event json lands): items in the tutor's visual forms,
laid out on the display board (the full plate whiteboard, run.json render.board.display).
    python3 boardgen/demo_script.py motion_<t>.json out.json [font_dir]"""
import json
import sys
from pathlib import Path

side = json.load(open(sys.argv[1]))
disp = json.loads((Path(__file__).parent.parent / "run.json").read_text())["render"]["board"]["display"]
mb = side["meta"]["board"]


def to_disp(rect):
    """motion-board uv rect -> display-board uv rect (through world coordinates)."""
    u0, v0, u1, v1 = rect
    X = lambda b, u: b["center"][0] - b["width"] / 2 + u * b["width"]  # noqa: E731
    Yw = lambda b, v: b["center"][1] + b["height"] / 2 - v * b["height"]  # noqa: E731
    U = lambda x: (x - (disp["center"][0] - disp["width"] / 2)) / disp["width"]  # noqa: E731
    V = lambda y: (disp["center"][1] + disp["height"] / 2 - y) / disp["height"]  # noqa: E731
    r = [U(X(mb, u0)), V(Yw(mb, v0)), U(X(mb, u1)), V(Yw(mb, v1))]
    return [round(min(max(x, 0.03), 0.97), 4) for x in r]


ev = {}
for e in side["events"]:
    ev.setdefault(e["type"], []).append(e)
w = ev.get("write", [])
pt = ev["point"][0]
ho = ev["handover"][0]

# the parabola y = x^2 + 3x - 10 (roots -5 and 2): viewBox 420x300, 24px margin, 5 labels of 18px, checked by
# svgProblems / fixSvgLayout in make_board.mjs
X = lambda x: 40 + (x + 6) / 9 * 340  # noqa: E731
Y = lambda y: 24 + (8 - y) / 21 * 252  # noqa: E731
pts = []
x = -5.95
while x <= 2.9:
    y = x * x + 3 * x - 10
    if -13 <= y <= 8:
        pts.append(f"{X(x):.1f} {Y(y):.1f}")
    x += 0.1
B = "#0056D2"
INK = "#0f172a"
svg = (f'<svg viewBox="0 0 420 300" width="100%" xmlns="http://www.w3.org/2000/svg"><rect width="420" height="300" fill="#ffffff"/>'
       f'<line x1="30" y1="{Y(0):.1f}" x2="390" y2="{Y(0):.1f}" stroke="{INK}" stroke-width="2"/>'
       f'<line x1="{X(0):.1f}" y1="24" x2="{X(0):.1f}" y2="276" stroke="{INK}" stroke-width="2"/>'
       f'<path d="M{" L".join(pts)}" fill="none" stroke="{B}" stroke-width="3"/>'
       f'<circle cx="{X(-5):.1f}" cy="{Y(0):.1f}" r="5" fill="{B}"/><circle cx="{X(2):.1f}" cy="{Y(0):.1f}" r="5" fill="{B}"/>'
       f'<text x="390" y="100" font-size="18" fill="{INK}" text-anchor="end">x</text>'
       f'<text x="{X(0) + 15:.0f}" y="40" font-size="18" fill="{INK}" text-anchor="start">y</text>'
       f'<text x="60" y="150" font-size="18" fill="{B}" text-anchor="middle"><tspan direction="ltr" unicode-bidi="embed">−5</tspan></text>'
       f'<text x="362" y="150" font-size="18" fill="{B}" text-anchor="middle"><tspan direction="ltr" unicode-bidi="embed">2</tspan></text>'
       f'<text x="85" y="60" font-size="18" fill="{B}" text-anchor="start"><tspan direction="ltr" unicode-bidi="embed">y = x² + 3x − 10</tspan></text>'
       '</svg>')
g0 = pt["t_end"] + 0.3
script = {
    "font_dir": sys.argv[3] if len(sys.argv) > 3 else None,
    "aspect": disp["width"] / disp["height"],
    "items": [
        {"id": "eq", "rect": [0.46, 0.05, 0.78, 0.60], "css_width": 220,
         "spec": {"kind": "text", "title": "المعادلة", "text": "x² + 3x = 10", "rtl": True},
         "t0": w[0]["t_start"], "t1": w[-1]["t_end"],
         "part_times": [[w[0]["t_start"], w[0]["t_start"] + 1.6], [w[-1]["t_start"], w[-1]["t_start"] + 2.4]],
         "anchors": {"x2": "x²"}},
        {"id": "graph", "rect": [0.02, 0.04, 0.47, 0.96], "css_width": 460,
         "spec": {"kind": "svg", "title": "التمثيل البياني", "svg": svg, "rtl": True},
         "t0": g0, "t1": g0 + 3.4},
    ],
    "highlights": [{"id": "x2", "anchor": "eq.x2", "t0": pt["t_start"] + 0.4, "t1": pt["t_end"] + 1.5}],
    "zones": [{"id": "zone", "rect": to_disp(ho["zone"]), "t0": ho["t_start"]}],
}
json.dump(script, open(sys.argv[2], "w"), ensure_ascii=False, indent=1)
