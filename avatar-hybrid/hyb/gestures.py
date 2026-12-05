"""Gesture planner (6 Dec): one body gesture per sentence of the tutor's reply.

The LLM picks the meaning (one label per sentence, from the 8 only); plain code then applies the rules that have a clear
answer and fixes the timing. Each gesture starts at its sentence's first word (TTS segment start).

Rules, in this order (the first that matches wins; the LLM label is used when none does):
  ask        the sentence ends with a question mark (? or ؟)
  count      enumeration: أولاً / ثانياً / ثالثاً ..., first / second / third / firstly ..., or a 1-2-3 list
  point      a reference to the board / what is shown: السبورة, المعادلة, الشكل, الرسم, انظر, look at, on the board ...
  praise     praise words: أحسنت, ممتاز, رائع, إجابة صحيحة, well done, great job, excellent, exactly right ...
then
  point needs board   the LLM's "point" stays only if the sentence or the student's turn before it refers to the
             board, a picture, a figure or an equation; otherwise explain (the LLM gives no runner-up label)
  no-repeat  count or point right after the same gesture -> explain
  short      sentence shorter than 1.2 s of speech -> explain
  invalid    the LLM gave no label or one outside the 8 -> explain
"""
import json
import re

GESTURES = ["listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"]
MEANING = {
    "listen": "silent / listening: the student is talking, or the teacher invites the student to speak",
    "explain": "calm explanation, the normal case",
    "emphasis": "an important rule, a warning, a key point to remember",
    "count": "an enumeration: first / second / third, steps 1-2-3",
    "point": "refers to something on the board or panel: an equation, a picture, a diagram, 'look here'",
    "ask": "asks the student a question",
    "praise": "the student's answer was right: praise",
    "encourage": "the answer was wrong or the student hesitates: encourage, 'try again', 'no problem'",
}
# AVTR-1 expression preset per gesture (keys of run.json avtr.presets)
PRESET = {"listen": "empathy", "explain": "focus", "emphasis": "focus", "count": "focus", "point": "focus",
          "ask": "curious", "praise": "praise", "encourage": "enc"}
SHORT_S = 1.2

_AR_DIAC = re.compile(r"[ً-ْٰـ]")  # harakat, dagger alif, tatweel
_Q = re.compile(r"[?؟]\s*$")
_COUNT = re.compile(
    r"(^|\s|،|,)(أولا|ثانيا|ثالثا|رابعا|أخيرا|first|firstly|second|secondly|third|thirdly)(\s|،|,|:|$)"
    r"|الخطوة الأولى|الخطوة الثانية|الخطوة الثالثة|\bstep (one|two|three|1|2|3)\b"
    r"|\b1\s*[-،,]\s*2\s*[-،,]\s*3\b|\bone,\s*two,\s*three\b|واحد،?\s*اثنان،?\s*ثلاثة", re.I)
_POINT = re.compile(
    r"السبورة|المعادلة|الشكل|الرسم|الصورة|المخطط|انظر|أنظر|لاحظ هنا|هنا على|"
    r"\blook at\b|\bon the board\b|\bthe board\b|\bthe picture\b|\bthe diagram\b|\bthe drawing\b|\bsee here\b|"
    r"\blook here\b|\bon the screen\b", re.I)
# what "point" may point at (owner, 6 Dec): the board, a picture, a figure, an equation, in the sentence or in the
# student's turn just before it
_REF = re.compile(
    r"السبورة|سبورة|اللوحة|لوحة|المعادلة|معادلة|الشكل|شكل|الرسم|رسم|الصورة|صورة|المخطط|مخطط|انظر|أنظر|"
    r"\b(board|whiteboard|picture|image|figure|diagram|drawing|draw|equation|chart|graph|screen|look at|look here|"
    r"see here)\b", re.I)
_PRAISE = re.compile(
    r"أحسنت|ممتاز|رائع|برافو|إجابة صحيحة|إجابتك صحيحة|صحيحة تماما|صحيح تماما|عمل جيد|"
    r"\bwell done\b|\bgreat job\b|\bgood job\b|\bexcellent\b|\bexactly right\b|\bthat'?s right\b|\bperfect\b|"
    r"\bbrilliant\b|^yes\b[,!]|\bis (right|correct)\b", re.I)
_NOT_PRAISE = re.compile(r"\btry\b|حاول|محاولة|not right|ليست صحيحة|غير صحيح|خطأ|wrong", re.I)


def norm(s):
    s = _AR_DIAC.sub("", s)
    return s.replace("ً", "").replace("أولاً", "أولا")


def split_sentences(text):
    """Split a reply into spoken sentences: . ! ? ؟ and new lines (keeps the end mark). Drops the hidden
    [[assess ...]] line and empty bits."""
    text = re.sub(r"\[\[[^\]]*\]\]", " ", text)
    parts = re.split(r"(?<=[.!?؟])\s+|\n+", text)
    out = []
    for p in parts:
        p = p.strip()
        if re.search(r"\w", p):
            out.append(p)
    return out


def rule_label(sentence):
    s = norm(sentence)
    if _Q.search(s):
        return "ask", "question mark"
    if _COUNT.search(s):
        return "count", "enumeration"
    if _POINT.search(s):
        return "point", "board reference"
    if _PRAISE.search(s) and not _NOT_PRAISE.search(s):
        return "praise", "praise words"
    return None, None


# The instruction is worded so the tutor's own system prompt can carry it in production (the tutor then tags the
# sentences of the reply it is writing); offline the same model gets the finished reply and returns only the tags.
GESTURE_INSTRUCTION = (
    "Body gestures for the video avatar: your reply is spoken by a teacher avatar whose hands move. Tag every "
    "sentence of your spoken reply with exactly ONE gesture from this list, and nothing else:\n" +
    "\n".join(f"- {g}: {MEANING[g]}" for g in GESTURES) +
    "\nPick by what the sentence does for the student. Give the tags as JSON only: "
    "{\"items\": [{\"n\": 1, \"sentence\": \"...\", \"gesture\": \"...\"}, ...]}, one item per sentence, in order, "
    "sentence text copied unchanged.")


def llm_messages(sentences, context=""):
    lines = "\n".join(f"{i + 1}. {s}" for i, s in enumerate(sentences))
    user = (f"Context: {context}\n" if context else "") + f"Your spoken reply, one sentence per line:\n{lines}\n\n" \
        "Now give only the gesture tags as JSON."
    return [{"role": "system", "content": GESTURE_INSTRUCTION}, {"role": "user", "content": user}]


def parse_llm(text, n):
    """-> list of n labels (None where missing)."""
    labels = [None] * n
    try:
        m = re.search(r"\{.*\}", text, re.S)
        items = json.loads(m.group(0))["items"] if m else []
    except Exception:  # noqa: BLE001
        items = []
    for k, it in enumerate(items):
        if not isinstance(it, dict):
            continue
        i = it.get("n")
        i = int(i) - 1 if isinstance(i, (int, float)) or (isinstance(i, str) and i.isdigit()) else k
        if 0 <= i < n:
            g = str(it.get("gesture", "")).strip().lower()
            labels[i] = g
    return labels


def plan(sentences, llm_labels, timeline, student=""):
    """sentences: [str]; llm_labels: [str|None]; timeline: [[start_s, end_s]] per sentence (TTS); student: the
    student's turn before this reply. -> rows {i, sentence, llm, final, rule, start, end, dur}."""
    rows, prev = [], None
    student_ref = bool(_REF.search(norm(student or "")))
    for i, s in enumerate(sentences):
        llm = llm_labels[i] if i < len(llm_labels) else None
        t0, t1 = timeline[i]
        dur = round(t1 - t0, 2)
        g, rule = rule_label(s)
        if g is None:
            if llm in GESTURES:
                g, rule = llm, "LLM"
            else:
                g, rule = "explain", "invalid / missing LLM label"
        if g == "point" and not (_REF.search(norm(s)) or student_ref):
            g, rule = "explain", "point needs board"
        if g in ("count", "point") and prev == g:
            g, rule = "explain", f"no-repeat ({g} right after {g})"
        if dur < SHORT_S and g != "explain":
            g, rule = "explain", f"short ({dur:.1f} s < {SHORT_S} s)"
        rows.append({"i": i + 1, "sentence": s, "llm": llm or "-", "final": g, "rule": rule, "start": round(t0, 2),
                     "end": round(t1, 2), "dur": dur})
        prev = g
    return rows


def table_md(groups):
    """groups: [(title, rows)] -> markdown."""
    out = []
    for title, rows in groups:
        out.append(f"### {title}\n")
        out.append("| # | sentence | LLM label | final label | rule used | start (s) |")
        out.append("|---|---|---|---|---|---|")
        for r in rows:
            out.append(f"| {r['i']} | {r['sentence']} | {r['llm']} | **{r['final']}** | {r['rule']} | {r['start']:.2f} |")
        out.append("")
    return "\n".join(out)
