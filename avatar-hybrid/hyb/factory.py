"""Character factory: step definitions, messages, voices, registry helpers (no Modal, no GPU)."""
import json
import os
import time
from pathlib import Path

ROOT = Path("/work/chars")
INDEX = ROOT / "index.json"
CAP_USD = float(os.environ.get("FACTORY_CAP_USD", "4.0"))
CAP_MAX_USD = float(os.environ.get("FACTORY_CAP_MAX_USD", "8.0"))  # ceiling for an explicit cap raise on /retry
REAL_X = 1.2  # Modal's real bill has been ~1.2x the list-price meter

STEPS = [
    ("photo_check", "فحص الصورة", "Photo check"),
    ("start_frame", "صورة البداية (من الوسط لفوق)", "Start frame (waist up)"),
    ("face_live", "وش المدرّس اللايف", "Live face"),
    ("gestures", "مكتبة الـ8 حركات", "8-gesture library"),
    ("logo", "اللوجو", "Logo"),
    ("preview", "فيديو التجربة 10 ثواني", "10-second preview"),
]
KEYS = [k for k, _, _ in STEPS]

MSG = {  # reason -> (ar, en)
    "ok": ("تمام", "OK"),
    "not_image": ("الملف ده مش صورة", "The file is not an image"),
    "image_small": ("الصورة صغيرة، ارفع صورة أكبر", "The image is too small; upload a larger one"),
    "no_face": ("مفيش وش في الصورة", "No face found in the photo"),
    "many_faces": ("فيه أكتر من وش في الصورة", "More than one face in the photo"),
    "face_small": ("الوش صغير قوي في الصورة", "The face is too small in the photo"),
    "not_frontal": ("الوش مش من قدّام", "The face is not frontal"),
    "blurry": ("الصورة مش واضحة", "The photo is not sharp"),
    "likeness": ("صورة البداية مش شبه الصورة الأصلية كفاية", "The start frame does not look enough like the photo"),
    "seam": ("فيه خط أو فرق في الإضاءة عند الكتاف", "A visible seam or halo at the shoulders"),
    "sharpness": ("الوش والجسم مش بنفس الحدّة", "Face and body sharpness do not match"),
    "live_face": ("الوش اللايف مش بيتحرك صح مع الصوت", "The live face does not follow the voice"),
    "gestures": ("فيه حركات فيها مشكلة في الإيدين", "Some gestures have broken hands"),
    "logo": ("اللوجو ما اتحطش", "The logo was not applied"),
    "preview": ("فيديو التجربة فيه مشكلة", "The preview video failed its checks"),
    "cost cap": ("وصلنا للحد الأقصى للتكلفة", "cost cap"),
    "cancelled": ("الشخصية دي اتلغت", "Cancelled"),
    "error": ("حصل خطأ في الخطوة دي", "This step failed with an error"),
}

# The logo, the same in the live stream (modal_live.py AV_LOGO_*), the factory's logo step and its preview videos.
# Owner's final choice (5 Dec): top-right, 75 px tall at 1080p, opacity 0.55; the margins keep the first demo's
# ratio (48 px side / 40 px top for a 110 px logo).
def logo_spec():
    def num(k, d, lo, hi):
        try:
            return min(hi, max(lo, float(os.environ.get(k, d))))
        except ValueError:
            return float(d)
    h = num("AV_LOGO_HEIGHT_1080", "75", 30, 200)
    pos = os.environ.get("AV_LOGO_POS", "top-right")
    return {"png": "/root/inputs/brand/enara-logo.png", "pos": pos if pos in ("top-left", "top-right") else "top-right",
            "h_1080": h, "side_1080": 48 * h / 110, "top_1080": 40 * h / 110,
            "opacity": num("AV_LOGO_ALPHA", "0.55", 0.05, 1.0)}


# Voices: the teacher voice references that already exist (no upload, no new cloning source).
VOICES = [
    {"voice_id": "teacher_m_adult", "label_ar": "مدرّس (راجل)", "label_en": "Teacher (man)", "gender": "male",
     "age": "adult", "langs": ["ar", "en"], "ref": "/root/inputs/demo_m2_v2.wav", "ref_t": [0.5, 10.0]},
    {"voice_id": "teacher_f_adult", "label_ar": "مدرّسة (ست)", "label_en": "Teacher (woman)", "gender": "female",
     "age": "adult", "langs": ["ar", "en"], "ref": "/root/inputs/voices/teacher_f.wav", "ref_t": [0.5, 6.0]},
]
VOICE = {v["voice_id"]: v for v in VOICES}

PREVIEW_TEXT = {
    "ar": ["أهلًا بك! اليوم سنتعلم معًا شيئًا جديدًا.", "انظر إلى هذه المعادلة على السبورة.", "أحسنت! هذا رائع."],
    "en": ["Hello! Today we will learn something new together.", "Look at this equation on the board.",
           "Well done! That is great."],
}
# AVTR-1 expression presets (the live teacher's AV_EXPR)
PRESETS = {"enc": {"smile": 0.5}, "praise": {"mead": {"happy/level_3": 0.7, "surprised/level_3": 0.3}},
           "curious": {"mead": {"surprised/level_3": 0.6}}, "focus": {"mead": {"angry/level_1": 0.9}},
           "empathy": {"mead": {"sad/level_1": 1.0}}}
CLIPS = {"g_listen": 48, "g_explain": 43, "g_emphasis": 44, "g_count": 42, "g_point": 41, "g_ask": 45,
         "g_praise": 46, "g_encourage": 47}  # name -> seed (the seeds of the first library)
CLIP_OF = {g: f"g_{g}" for g in ("listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage")}
# 6 Dec (owner, Salma): a per-character gesture alias, e.g. {"encourage": "praise"}: that gesture plays another
# gesture's clip and its own clip is not built. Kept in meta["gesture_alias"] and meta["live"]["gesture_alias"].
# Characters without one need all 8 clips (the hand check is the same for every clip that is built).


def gesture_alias(meta):
    al = (meta or {}).get("gesture_alias") or {}
    return {g: t for g, t in al.items() if g in CLIP_OF and t in CLIP_OF and g != t and t not in al}


def built_clips(meta):
    """The clips this character's library has (all 8 unless an alias stands in for one)."""
    al = gesture_alias(meta)
    return [n for n in CLIPS if n[2:] not in al]


def clip_of(meta, g):
    return CLIP_OF[gesture_alias(meta).get(g, g)]


FRAMES16 = {"g_point": 65, "_default": 49}
FRAMES25 = {"g_point": 101, "_default": 76}
HEAD_CLAMP = 12
KEEP_MODE = "neck"  # start frame: which photo pixels stay ("neck" = head + neck, "face" = inner face only)


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def new_steps():
    return [{"key": k, "label_ar": a, "label_en": e, "state": "pending", "message_ar": "", "message_en": "",
             "image": None, "started_at": None, "ended_at": None} for k, a, e in STEPS]


def cdir(cid):
    return ROOT / cid


def read_meta(cid):
    p = cdir(cid) / "meta.json"
    return json.loads(p.read_text()) if p.exists() else None


def write_json(p, obj):
    p = Path(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1))
    os.replace(tmp, p)


def summary(meta):
    return {k: meta.get(k) for k in ("id", "name", "lang", "voice_id", "state", "published", "created_at",
                                     "cost_usd")}


def rebuild_index():
    """index.json: every character's summary + what the live avatar needs (only published ones are usable)."""
    rows = []
    if ROOT.exists():
        for d in sorted(ROOT.iterdir()):
            m = read_meta(d.name) if d.is_dir() else None
            if m:
                rows.append({**summary(m), "gender": m.get("gender"), "live": m.get("live")})
    write_json(INDEX, {"updated_at": now(), "characters": rows})
    return rows


def public(meta):
    """The record as the API returns it (no internal paths)."""
    out = summary(meta)
    out["steps"] = [{k: s.get(k) for k in ("key", "label_ar", "label_en", "state", "message_ar", "message_en",
                                           "image", "started_at", "ended_at")} for s in meta["steps"]]
    if meta.get("preview"):
        out["preview"] = meta["preview"]
    return out


def served_names(meta):
    names = {s["image"] for s in meta["steps"] if s.get("image")}
    if meta.get("preview"):
        names.add(meta["preview"])
    return names
