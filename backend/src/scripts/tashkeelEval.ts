// fushaTashkeel eval (owner, 6 Dec 2026): how well the tutor model writes the tashkeel it is asked for. 50 real tutor fusha
// sentences: each learner question below goes through the live call's own request (buildTutorRequest, voice mode, the fusha
// language line, the tashkeel line, gesture tags on, as on lms-test), to the MAIN model only (no fallback is configured here, so
// a reply from anything but the main model is impossible), and the first full sentence of each reply is kept. The sentences are
// scored by scripts/tashkeel_eval_score.py against open reference diacritisers. Each kept sentence is also read for the voice
// (fushaNumbers: digits and maths symbols as words). The key must be the one the Gemma endpoint accepts (the CI secret).
// Usage (CI only, .github/workflows/tashkeel-eval.yml): TUTOR_LLM_* set from deploy/lms-test.flags.json and the secret key.
//   npx tsx src/scripts/tashkeelEval.ts --out tashkeel-sentences.json
import { writeFileSync } from 'fs';
import { buildTutorRequest } from '../services/directTutorModel';
import { deepseekClient, tutorModel } from '../services/llmProvider';
import { registerName } from '../services/arabicRegister';
import { lowTashkeel, stripTashkeel, tashkeelCoverage, TASHKEEL_LINE } from '../services/tashkeel';
import { speakFushaNumbers } from '../services/fushaNumbers';

// Learner questions in formal Arabic, the subjects the Saudi and Egyptian demo schools teach (grades 4-11).
const QUESTIONS: [string, string][] = [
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
const WANT = 50;
const TAGS = /\[(?:g|b):[^\]]*\]/g;
const ARABIC_WORD = /[ء-ي]/;

/** The first sentence of the reply with at least 5 Arabic words (the tags removed, as before speech). */
function firstSentence(reply: string): string | null {
  const parts = reply.replace(TAGS, '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?؟])\s+/);
  for (const p of parts) if (p.split(' ').filter((w) => ARABIC_WORD.test(w)).length >= 5) return p.trim();
  return null;
}

async function main() {
  const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'tashkeel-sentences.json';
  const model = tutorModel();
  if (!model || process.env.TUTOR_LLM_FALLBACK_ENDPOINT) throw new Error('main model only: set TUTOR_LLM_* and no fallback');
  const client = deepseekClient(300_000);
  const rows: { n: number; subject: string; question: string; model: string | null; ms: number; reply: string; sentence: string; voiced: string; coverage: number; low: boolean }[] = [];
  for (const [subject, question] of QUESTIONS) {
    if (rows.length >= WANT) break;
    const query = [`Subject: ${subject}`, `(Reply only in ${registerName('fusha')}, whatever language earlier turns used.)`, TASHKEEL_LINE, question].join('\n');
    const { body } = await buildTutorRequest({ query, history: [], teachingMethod: 'socratic', mode: 'voice', gestureTags: true });
    (body as { model: string }).model = model;
    const t0 = Date.now();
    type Msg = { model?: string; content: { type: string; text?: string }[] };
    // The served model scales to zero: the first request may wait for it to load (up to 3 tries).
    let msg: Msg | undefined;
    for (let attempt = 1; !msg; attempt++) {
      try { msg = (await client.messages.create(body as never)) as unknown as Msg; } catch (error) {
        if (attempt >= 3) throw error;
        console.log(`try ${attempt} failed (${error instanceof Error ? error.message : 'error'}), again`);
      }
    }
    const reply = msg.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
    const sentence = firstSentence(reply);
    console.log(`${rows.length + 1}. ${subject}: ${sentence ? 'ok' : 'no full Arabic sentence'} (${Date.now() - t0} ms, model ${msg.model ?? '?'})`);
    if (!sentence) continue;
    const c = lowTashkeel(sentence);
    rows.push({ n: rows.length + 1, subject, question, model: msg.model ?? null, ms: Date.now() - t0, reply, sentence, voiced: speakFushaNumbers(sentence), coverage: Math.round(tashkeelCoverage(sentence).coverage * 1000) / 1000, low: c.low });
  }
  const words = rows.reduce((s, r) => s + r.sentence.split(' ').filter((w) => ARABIC_WORD.test(stripTashkeel(w))).length, 0);
  const withNumbers = rows.filter((r) => /\d|[+×÷=−%]/.test(r.sentence));
  const summary = { model, sentences: rows.length, arabicWords: words, withNumbers: withNumbers.length, numbersReadForVoice: withNumbers.filter((r) => !/\d|[+×÷=−%]/.test(r.voiced)).length, lowSentences: rows.filter((r) => r.low).length, meanCoverage: rows.length ? Math.round((rows.reduce((s, r) => s + r.coverage, 0) / rows.length) * 1000) / 1000 : null };
  writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify(summary));
  if (rows.length < WANT) process.exitCode = 1;
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
