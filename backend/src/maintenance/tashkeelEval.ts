// fushaTashkeel eval, run on the server (owner, 6 Dec 2026): how well the tutor model writes the tashkeel it is asked for, with the
// server's own tutor-model settings (the CI key is not the one our served model takes). One learner question per request
// (maintenance/stagingSeed.ts, POST /tashkeel-eval, the KSA lms-test server only): the question goes through the live call's own
// request (buildTutorRequest, voice mode, the fusha language line, the tashkeel line, gesture tags on, as on lms-test) to our served
// tutor model, streamed as in a call, and the first full sentence of the reply is kept with its voiced form (fushaNumbers).
// Never Anthropic: refused unless the tutor model is our served one (TUTOR_LLM_PROVIDER own/deepseek). Metered and budgeted like a
// live call of the Saudi demo school (feature tutor_voice): the site's AI pause and that school's own exemption and daily cap
// (AI_UNPAUSED_SCHOOLS) apply as they do to its calls, and every attempt is in ai_calls.
// The workflow (.github/workflows/tashkeel-eval.yml) collects 50 sentences and scores them (scripts/tashkeel_eval_score.py).
import { registerName } from '../services/arabicRegister';
import { buildTutorRequest } from '../services/directTutorModel';
import { speakFushaNumbers } from '../services/fushaNumbers';
import { meteredStream } from '../services/aiGateway';
import { deepseekClient, deepseekReady, fallbackReady, tutorModel } from '../services/llmProvider';
import { lowTashkeel, tashkeelCoverage, TASHKEEL_LINE } from '../services/tashkeel';
import { SAUDI_SCHOOL_ID } from './fullSeed/saudiPlan';

// Learner questions in formal Arabic, the subjects the Saudi and Egyptian demo schools teach (grades 4-11).
export const TASHKEEL_EVAL_QUESTIONS: readonly (readonly [string, string])[] = [
  ['Science', 'ما هي الدورة المائية؟ أريد أن أفهم كيف تتبخر المياه من البحار.'],
  ['Science', 'لماذا تحتاج النباتات إلى ضوء الشمس؟'],
  ['Science', 'ما الفرق بين الخلية النباتية والخلية الحيوانية؟'],
  ['Science', 'كيف يعمل الجهاز الهضمي في جسم الإنسان؟'],
  ['Science', 'ما هي حالات المادة الثلاث؟'],
  ['Science', 'لماذا يسقط الجسم إلى الأرض عندما نتركه؟'],
  ['Science', 'ما وظيفة القلب في الجسم؟'],
  ['Science', 'كيف تتكون الأمطار في السحب؟'],
  ['Science', 'ما هو التمثيل الضوئي؟ لم أفهم الدرس جيدًا.'],
  ['Science', 'لماذا نرى البرق قبل أن نسمع الرعد؟'],
  ['Science', 'ما هي السلسلة الغذائية؟ أعطني مثالًا من فضلك.'],
  ['Science', 'كيف ينتقل الصوت في الهواء؟'],
  ['Science', 'ما الفرق بين الفلز واللافلز؟'],
  ['Science', 'لماذا يطفو الخشب على الماء ويغرق الحجر؟'],
  ['Maths', 'كيف أجمع كسرين مقاماهما مختلفان؟'],
  ['Maths', 'ما هو العدد الأولي؟ وهل الواحد عدد أولي؟'],
  ['Maths', 'كيف أحسب مساحة المثلث؟'],
  ['Maths', 'ما معنى النسبة المئوية؟'],
  ['Maths', 'كيف أحل المعادلة ثلاثة س زائد خمسة يساوي أربعة عشر؟'],
  ['Maths', 'لماذا يكون مجموع زوايا المثلث مئة وثمانين درجة؟'],
  ['Maths', 'ما الفرق بين المحيط والمساحة؟'],
  ['Maths', 'كيف أقرب العدد إلى أقرب عشرة؟'],
  ['Maths', 'ما هو المتوسط الحسابي وكيف أحسبه؟'],
  ['Maths', 'كيف أضرب عددين عشريين؟'],
  ['Maths', 'ما هي الدالة الخطية؟'],
  ['Maths', 'كيف أعرف أن العدد يقبل القسمة على ثلاثة؟'],
  ['Arabic', 'ما الفرق بين الفاعل والمفعول به؟'],
  ['Arabic', 'متى نكتب التاء المربوطة ومتى نكتب التاء المفتوحة؟'],
  ['Arabic', 'ما هو المبتدأ والخبر؟'],
  ['Arabic', 'كيف أعرف أن الفعل ماض أو مضارع؟'],
  ['Arabic', 'ما هي كان وأخواتها؟'],
  ['Arabic', 'ما معنى التشبيه في البلاغة؟'],
  ['Arabic', 'كيف أكتب فقرة جيدة عن فصل الربيع؟'],
  ['Arabic', 'ما الفرق بين الهمزة المتوسطة والهمزة المتطرفة؟'],
  ['Arabic', 'ما هو جمع المذكر السالم؟'],
  ['Arabic', 'لماذا نقول إن الفاعل مرفوع دائمًا؟'],
  ['Social Studies', 'لماذا تعد الزراعة مهمة لاقتصاد الدول؟'],
  ['Social Studies', 'ما هي القارات السبع؟'],
  ['Social Studies', 'كيف أثر نهر النيل في حياة المصريين القدماء؟'],
  ['Social Studies', 'ما الفرق بين الطقس والمناخ؟'],
  ['Social Studies', 'لماذا تقع الصحاري في أماكن معينة من العالم؟'],
  ['Social Studies', 'ما هي خطوط الطول ودوائر العرض؟'],
  ['Social Studies', 'كيف تتعاون الدول في التجارة؟'],
  ['Social Studies', 'ما أهمية الموارد الطبيعية للمملكة؟'],
  ['Social Studies', 'لماذا بنى الناس المدن قرب الأنهار؟'],
  ['Science', 'ما هي الطاقة المتجددة؟ أعطني أمثلة.'],
  ['Science', 'كيف تتنفس الأسماك تحت الماء؟'],
  ['Maths', 'ما هو الجذر التربيعي للعدد تسعة وأربعين؟'],
  ['Arabic', 'ما هي علامات الإعراب الأصلية؟'],
  ['Social Studies', 'ما هي الحضارة؟ وما أشهر الحضارات القديمة؟'],
  // spares, used only if a reply above has no full Arabic sentence
  ['Science', 'لماذا تتغير فصول السنة؟'],
  ['Maths', 'كيف أحول الكسر العادي إلى كسر عشري؟'],
  ['Arabic', 'ما هو الفعل المبني للمجهول؟'],
  ['Science', 'ما هي الجاذبية؟'],
  ['Social Studies', 'ما هي العاصمة وما دورها؟'],
  ['Science', 'كيف يحمي الجلد جسم الإنسان؟'],
];

export const TASHKEEL_EVAL_WANT = 50;
const TAGS = /\[(?:g|b):[^\]]*\]/g;
const ARABIC_WORD = /[ء-ي]/;

/** The first sentence of the reply with at least 5 Arabic words (the tags removed, as before speech). */
export function firstSentence(reply: string): string | null {
  const parts = reply.replace(TAGS, '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?؟])\s+/);
  for (const p of parts) if (p.split(' ').filter((w) => ARABIC_WORD.test(w)).length >= 5) return p.trim();
  return null;
}

export class TashkeelEvalRefused extends Error {}

export interface TashkeelEvalRow {
  index: number; subject: string; question: string;
  /** The model that answered, and whether it was the main one (not the configured fallback endpoint). */
  model: string | null; mainModel: boolean;
  ms: number; reply: string; sentence: string | null; voiced: string | null; coverage: number | null; low: boolean | null;
}

/** One question of the eval through our served tutor model. Refused (nothing sent) when that model is not the tutor model; the budget
 *  refuses it (AiBudgetError) where it would refuse the Saudi demo school's own call. */
export async function tashkeelEvalOne(index: number, timeoutMs = 120_000): Promise<TashkeelEvalRow> {
  const q = TASHKEEL_EVAL_QUESTIONS[index];
  if (!q) throw new TashkeelEvalRefused(`index must be 0-${TASHKEEL_EVAL_QUESTIONS.length - 1}`);
  if (!deepseekReady()) throw new TashkeelEvalRefused('the tutor model on this server is not our served model; nothing was sent');
  const [subject, question] = q;
  const query = [`Subject: ${subject}`, `(Reply only in ${registerName('fusha')}, whatever language earlier turns used.)`, TASHKEEL_LINE, question].join('\n');
  const { body, bound } = await buildTutorRequest({ query, history: [], teachingMethod: 'socratic', mode: 'voice', gestureTags: true });
  (body as { model: string }).model = tutorModel()!;
  const t0 = Date.now();
  const client = deepseekClient(timeoutMs);
  const out: { final?: { model?: string } } = {};
  let reply = '';
  for await (const event of meteredStream({ feature: 'tutor_voice', modelName: body.model, maxAttempts: 1, bound, institutionId: SAUDI_SCHOOL_ID }, () => client.beta.messages.stream(body), out)) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') reply += event.delta.text;
  }
  const msg = { model: out.final?.model };
  const sentence = firstSentence(reply);
  const fallbackModel = process.env.TUTOR_LLM_FALLBACK_MODEL?.trim();
  const model = msg.model ?? null;
  return {
    index, subject, question, model, mainModel: !(fallbackReady() && model === fallbackModel && model !== tutorModel()),
    ms: Date.now() - t0, reply, sentence,
    voiced: sentence ? speakFushaNumbers(sentence) : null,
    coverage: sentence ? Math.round(tashkeelCoverage(sentence).coverage * 1000) / 1000 : null,
    low: sentence ? lowTashkeel(sentence).low : null,
  };
}
