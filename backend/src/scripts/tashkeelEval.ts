// fushaTashkeel eval (owner, 6 Dec 2026): how well the tutor model writes the tashkeel it is asked for. 50 real tutor fusha
// sentences: each learner question below goes to lms-test's maintenance route POST /api/maintenance/tutor-eval, which runs ONE
// fake turn through the server's real prompt builder (voice mode) and the server's tutor model (our served Gemma; DeepSeek only
// if Gemma does not start answering within 8 s), with the fusha language line and the tashkeel line in the query, as in a live
// call. The model is woken first (GET /api/maintenance/llm-check, straight to Gemma) and checked again at the end; a turn whose
// first words took over 8 s is flagged (it may have gone to the fallback) and left out. The first full sentence of each reply is
// kept, then read for the voice (fushaNumbers). Scored by scripts/tashkeel_eval_score.py. The maintenance token is the CI secret;
// it is never printed. lms-test.enara.app only.
//   LMSTEST_MAINTENANCE_TOKEN=... npx tsx src/scripts/tashkeelEval.ts --out tashkeel-sentences.json
import { writeFileSync } from 'fs';
import { registerName } from '../services/arabicRegister';
import { speakFushaNumbers } from '../services/fushaNumbers';
import { lowTashkeel, stripTashkeel, tashkeelCoverage, TASHKEEL_LINE } from '../services/tashkeel';

const SITE = 'https://lms-test.enara.app';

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

async function maint(path: string, body?: unknown): Promise<Record<string, unknown>> {
  const url = new URL(path, SITE);
  if (url.host !== 'lms-test.enara.app' || url.protocol !== 'https:') throw new Error('lms-test.enara.app only');
  const r = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${process.env.LMSTEST_MAINTENANCE_TOKEN}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(300_000),
  });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return j;
}
const checkSummary = (c: Record<string, unknown>) => ({ ok: c.ok, model: c.model, probes: (c.probes as { status: number; ms: number }[] | undefined)?.map((p) => [p.status, p.ms]), firstMs: (c.first as { ms?: number } | undefined)?.ms ?? null, warmMs: c.warmMs });

async function main() {
  const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'tashkeel-sentences.json';
  if (!process.env.LMSTEST_MAINTENANCE_TOKEN) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  // Wake the main model (a served model that scaled to zero needs minutes): up to 3 checks.
  let before: Record<string, unknown> = {};
  for (let i = 0; i < 3 && before.ok !== true; i++) before = await maint('/api/maintenance/llm-check').catch((e) => ({ ok: false, error: String(e instanceof Error ? e.message : e) }));
  console.log('before', JSON.stringify(checkSummary(before)));
  const rows: { n: number; subject: string; question: string; firstMs: number | null; ms: number; reply: string; sentence: string; voiced: string; coverage: number; low: boolean }[] = [];
  const flagged: { subject: string; question: string; firstMs: number | null; reason: string }[] = [];
  for (const [subject, question] of QUESTIONS) {
    if (rows.length >= WANT) break;
    const query = [`Subject: ${subject}`, `(Reply only in ${registerName('fusha')}, whatever language earlier turns used.)`, TASHKEEL_LINE, question].join('\n');
    let r: Record<string, unknown> | null = null;
    for (let attempt = 1; !r && attempt <= 2; attempt++) r = await maint('/api/maintenance/tutor-eval', { stream: true, turn: { query, history: [], mode: 'voice' } }).catch((e) => { console.log(`try ${attempt}: ${e instanceof Error ? e.message : e}`); return null; });
    const firstMs = (r?.firstVisibleMs as number | null | undefined) ?? null;
    const reply = String(r?.text ?? '');
    const sentence = r?.ok ? firstSentence(reply) : null;
    if (!r?.ok || firstMs === null || firstMs > 8000 || !sentence) {
      flagged.push({ subject, question, firstMs, reason: !r?.ok ? 'no answer' : firstMs === null || firstMs > 8000 ? 'slow first words (may be the fallback)' : 'no full Arabic sentence' });
      console.log(`- ${subject}: left out (${flagged[flagged.length - 1].reason})`);
      continue;
    }
    rows.push({ n: rows.length + 1, subject, question, firstMs, ms: Number(r.ms ?? 0), reply, sentence, voiced: speakFushaNumbers(sentence), coverage: Math.round(tashkeelCoverage(sentence).coverage * 1000) / 1000, low: lowTashkeel(sentence).low });
    console.log(`${rows.length}. ${subject}: first words ${firstMs} ms`);
  }
  const after = await maint('/api/maintenance/llm-check').catch((e) => ({ ok: false, error: String(e instanceof Error ? e.message : e) }));
  console.log('after', JSON.stringify(checkSummary(after)));
  const words = rows.reduce((s, r) => s + r.sentence.split(' ').filter((w) => ARABIC_WORD.test(stripTashkeel(w))).length, 0);
  const withNumbers = rows.filter((r) => /\d|[+×÷=−%]/.test(r.sentence));
  const summary = {
    model: checkSummary(before).model ?? null, check: { before: checkSummary(before), after: checkSummary(after) }, sentences: rows.length, arabicWords: words,
    lowSentences: rows.filter((r) => r.low).length, meanCoverage: rows.length ? Math.round((rows.reduce((s, r) => s + r.coverage, 0) / rows.length) * 1000) / 1000 : null,
    withNumbers: withNumbers.length, numbersReadForVoice: withNumbers.filter((r) => !/\d|[+×÷=−%]/.test(r.voiced)).length, flagged,
  };
  writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify({ ...summary, flagged: flagged.length }));
  if (rows.length < WANT) process.exitCode = 1;
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
