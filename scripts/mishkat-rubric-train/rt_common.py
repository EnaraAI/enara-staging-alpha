# Rubric training round (4 common criteria; PLAN_RUBRIC_TRAIN.md, committed before training). The common rubric and the FIXED mappings
# into and out of it. Shared by the row builder (runner), the evaluation request builder (runner) and the report (local).
import json, os, sys
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, '..', 'mishkat-rubric'), os.path.join(HERE, '..', 'mishkat-longessay')]
import rc_common as RC   # loaders (QAES 50 only, LAILA, Egypt without the test questions, AR-ASAG), qwk, bootstrap, LMS rubrics

CODES = ['content', 'organisation', 'language', 'mechanics']
C4 = {
    'content': ('المحتوى والأفكار', ['لا يتناول المطلوب، أو أفكاره خاطئة أو منسوخة، أو لا يذكر عناصر الإجابة النموذجية',
                                     'يتناول جزءًا من المطلوب أو يذكر بعض عناصر الإجابة النموذجية، بأفكار قليلة أو غير مطورة',
                                     'يتناول المطلوب كاملًا ويذكر عناصر الإجابة النموذجية أو معظمها، بأفكار صحيحة واضحة']),
    'organisation': ('التنظيم والترابط', ['لا ترتيب واضح للأفكار ولا ترابط بينها', 'بعض الترتيب، مع ضعف في الترابط أو غياب المقدمة أو الخاتمة',
                                          'مقدمة وعرض وخاتمة، وأفكار مرتبة مترابطة بأدوات ربط متنوعة']),
    'language': ('السلامة اللغوية (النحو والمفردات والأسلوب)', ['أخطاء نحوية ومعجمية كثيرة تحجب المعنى، ومفردات محدودة مكررة',
                                                               'أخطاء ملحوظة لا تحجب المعنى غالبًا، ومفردات كافية',
                                                               'تراكيب صحيحة متنوعة ومفردات مناسبة، مع أخطاء قليلة عرضية']),
    'mechanics': ('الإملاء وعلامات الترقيم', ['أخطاء إملائية وترقيم في معظم الجمل تصعّب القراءة', 'أخطاء إملائية أو ترقيم متكررة في عدة جمل',
                                              'إملاء وترقيم صحيحان مع زلات قليلة']),
}
rhu = lambda v: int(np.floor(float(v) + 0.5))
binq = RC.binq


def c4_rubric(codes=CODES):
    return [{'id': c, 'title': C4[c][0], 'levels': [{'points': i, 'descriptor': d} for i, d in enumerate(C4[c][1])]} for c in codes]


def c4_reply(labels, codes):
    return json.dumps({'criteria': {c: {'level': int(labels[c]), 'reason': C4[c][1][int(labels[c])]} for c in codes}}, ensure_ascii=False)


def essay_req(task, answer, codes=CODES):
    return {'lang': 'ar', 'type': 'essay', 'subject': 'arabic', 'grade_level': 12, 'question': task, 'rubric': c4_rubric(codes), 'answer': answer}


def short_req(stem, model, answer, subject='general'):
    return {'lang': 'ar', 'type': 'short_answer', 'subject': subject, 'grade_level': 12, 'question': stem, 'model_answer': model, 'rubric': c4_rubric(['content']), 'answer': answer}


# ---- fixed mappings INTO the 4 (human labels) ----
def cast_to_c4(rel, org, gram, voc, sty, mec):
    return {'content': int(np.clip(rhu(rel), 0, 2)), 'organisation': binq(float(org)), 'language': binq(rhu((float(gram) + float(voc) + float(sty)) / 3)), 'mechanics': binq(float(mec))}


key_to_content = lambda mark: 0 if mark <= 1.5 else (1 if mark <= 3.5 else 2)        # answer-key mark 0-5
araes_to_content = lambda m: 0 if m <= 4 / 3 else (1 if m <= 8 / 3 else 2)            # r3's AR-AES edges (0-4)
ell = lambda v: 0 if v <= 2.5 else (1 if v <= 3.5 else 2)                              # r3's ELLIPSE edges (1-5)

# ---- fixed mappings OUT of the 4 ----
def c4_to_lms5(c):
    return {'task_completion': c['content'], 'grammar_accuracy': c['language'], 'vocabulary_range': c['language'], 'organisation': c['organisation'], 'mechanics': c['mechanics']}


def lms5_to_c4(t):   # r3 (LMS rubric) and DeepSeek v3b outputs onto the 4
    return {'content': t['task_completion'], 'organisation': t['organisation'], 'language': rhu((t['grammar_accuracy'] + t['vocabulary_range']) / 2), 'mechanics': t['mechanics']}


content_to_mark = lambda lv: 2.5 * lv
