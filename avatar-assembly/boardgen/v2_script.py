"""Board script from the motion agent's v2 json (items with boxes on the full plate whiteboard, times, reveal types):
the items in the live tutor's visual forms, fitted to their boxes.
    python3 boardgen/v2_script.py motion_<t>_v2.json out.json [font_dir]"""
import json
import sys

d = json.load(open(sys.argv[1]))
bd = d["meta"]["board"]
items = {i["id"]: i for i in d["items"]}
B, INK = "#0056D2", "#0f172a"


def pretty(m):
    return m.replace("^2", "²").replace("+", " + ").replace("=", " = ").replace("-", " − ").replace("  ", " ").strip()


def graph_svg(c):
    """Axes + curve + root marks for content {fn_py, x, y, marks}: viewBox 420x300, 24px margin, <= 8 labels of 18px."""
    (x0, x1), (y0, y1) = c["x"], c["y"]
    X = lambda x: 40 + (x - x0) / (x1 - x0) * 340  # noqa: E731
    Y = lambda y: 24 + (y1 - y) / (y1 - y0) * 252  # noqa: E731
    f = eval("lambda x: " + c["fn_py"], {"__builtins__": {}})  # our own motion json, a polynomial
    pts, x = [], x0 + 0.05
    while x <= x1 - 0.05:
        y = f(x)
        if y0 <= y <= y1:
            pts.append(f"{X(x):.1f} {Y(y):.1f}")
        x += 0.1
    s = (f'<svg viewBox="0 0 420 300" width="100%" xmlns="http://www.w3.org/2000/svg"><rect width="420" height="300" fill="#ffffff"/>'
         f'<line x1="30" y1="{Y(0):.1f}" x2="390" y2="{Y(0):.1f}" stroke="{INK}" stroke-width="2"/>'
         f'<line x1="{X(0):.1f}" y1="24" x2="{X(0):.1f}" y2="276" stroke="{INK}" stroke-width="2"/>'
         f'<path d="M{" L".join(pts)}" fill="none" stroke="{B}" stroke-width="3"/>')
    for mx, my in c.get("marks", []):
        s += f'<circle cx="{X(mx):.1f}" cy="{Y(my):.1f}" r="5" fill="{B}"/>'
    # labels: axis letters, the marks below the axis on the outer side of the curve, the function in clear space
    s += f'<text x="390" y="{Y(0) - 20:.0f}" font-size="18" fill="{INK}" text-anchor="end">x</text>'
    s += f'<text x="{X(0) + 15:.0f}" y="40" font-size="18" fill="{INK}" text-anchor="start">y</text>'
    for mx, _ in c.get("marks", []):
        dx = -18 if mx < (x0 + x1) / 2 else 18
        s += (f'<text x="{X(mx) + dx:.0f}" y="{Y(0) + 30:.0f}" font-size="18" fill="{B}" text-anchor="middle">'
              f'<tspan direction="ltr" unicode-bidi="embed">{str(mx).replace("-", "−")}</tspan></text>')
    s += (f'<text x="85" y="60" font-size="18" fill="{B}" text-anchor="start"><tspan direction="ltr" unicode-bidi="embed">'
          f'y = {pretty(c["fn"])}</tspan></text></svg>')
    return s


out = {"font_dir": sys.argv[3] if len(sys.argv) > 3 else None, "aspect": bd["width"] / bd["height"],
       "items": [], "highlights": [], "zones": []}
for i in d["items"]:
    k = i["kind"]
    if k == "text":
        out["items"].append({"id": i["id"], "box": i["box"], "align": "right" if i.get("dir") == "rtl" else "left",
                             "spec": {"kind": "heading", "text": i["content"], "rtl": i.get("dir") == "rtl"},
                             "t0": i["t_start"], "t1": i["t_end"], "css_width": 400})
    elif k == "math":
        out["items"].append({"id": i["id"], "box": i["box"], "align": "left",
                             "spec": {"kind": "line", "text": pretty(i["content"]), "rtl": True},
                             "t0": i["t_start"], "t1": i["t_end"], "css_width": 400, "anchors": {"x2": "x²"}})
    elif k == "graph":
        out["items"].append({"id": i["id"], "box": i["box"], "align": "center",
                             "spec": {"kind": "svg", "svg": graph_svg(i["content"]), "rtl": True},
                             "t0": i["t_start"], "t1": i["t_end"], "css_width": 460})
    elif k == "highlight":
        c = i["content"]
        out["highlights"].append({"id": i["id"], "anchor": f'{c["target"]}.x2' if c.get("part") == "x^2" else None,
                                  "at": i["center"], "t0": i["t_start"], "t1": 1e9,
                                  "motion_part_box": items.get(f'{c["target"]}.x2', {}).get("box")})
    elif k == "zone":
        x, y, w, h = i["box"]
        out["zones"].append({"id": i["id"], "rect": [x, y, x + w, y + h], "t0": i["t_start"]})
json.dump(out, open(sys.argv[2], "w"), ensure_ascii=False, indent=1)
