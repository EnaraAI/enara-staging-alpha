import React, { useState } from 'react';
import { Lightbulb, ListChecks, Feather } from 'lucide-react';
import { firstStrongDir } from '../../services/tutorMarkdown';
import './tutorMotion.css';

// Calm tutor chat (owner pick "A · Calm", 18 Dec 2026): the small moving parts shared by the
// course tutor (CoursePage) and the floating tutor (AIAssistant). Styles in tutorMotion.css;
// every animation stops with the device's reduce-motion setting.

export type TutorLang = 'en' | 'ar';

/** Arabic when the text's first letter is Arabic, otherwise English. */
export const langOf = (text: string | undefined): TutorLang => (firstStrongDir(text || '') === 'rtl' ? 'ar' : 'en');

const SparkIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M12 2.5c.5 4.6 2.9 7 7.5 7.5v4c-4.6.5-7 2.9-7.5 7.5h-0c-.5-4.6-2.9-7-7.5-7.5v-4c4.6-.5 7-2.9 7.5-7.5z" opacity="0.9" />
  </svg>
);

const THINKING_LABEL = {
  thinking: { en: 'Thinking…', ar: 'يفكّر…' },
  drawing: { en: 'Drawing a picture…', ar: 'يرسم صورة…' },
} as const;

/** The tutor is working: a turning spark and a soft shimmer on the words. "drawing" adds a picture placeholder. */
export const TutorThinking: React.FC<{ kind?: 'thinking' | 'drawing'; lang?: TutorLang; label?: string; className?: string }> = ({ kind = 'thinking', lang = 'en', label, className = '' }) => {
  const text = label ?? THINKING_LABEL[kind][lang];
  return (
    <div className={`tm-root ${className}`.trim()} role="status" aria-live="polite" data-testid="tutor-thinking" dir={lang === 'ar' ? 'rtl' : undefined}>
      <span className="tm-thinking">
        <SparkIcon className="tm-spark" />
        <span className="tm-shimmer">{text}</span>
      </span>
      {kind === 'drawing' && <span className="tm-draft tm-skeleton" aria-hidden="true" />}
    </div>
  );
};

/** A picture from the tutor: a soft placeholder until it loads, then it sharpens into view. */
export const TutorImage: React.FC<{ src: string; alt: string; className?: string }> = ({ src, alt, className = '' }) => {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`tm-media ${className}`.trim()} data-loaded={loaded ? 'true' : 'false'}>
      {!loaded && <span className="tm-skeleton" aria-hidden="true" />}
      <img src={src} alt={alt} className="w-full h-auto object-cover" referrerPolicy="no-referrer" onLoad={() => setLoaded(true)} onError={() => setLoaded(true)} />
    </div>
  );
};

/** A lesson diagram (sandboxed HTML): the same placeholder and reveal as a picture. */
export const TutorVisualFrame: React.FC<{ html: string; className?: string }> = ({ html, className = '' }) => {
  const [loaded, setLoaded] = useState(false);
  return (
    <div className={`tm-media ${className}`.trim()} data-loaded={loaded ? 'true' : 'false'}>
      {!loaded && <span className="tm-skeleton" aria-hidden="true" />}
      <iframe srcDoc={html} sandbox="" title="Lesson visual" className="w-full h-[420px] border-0 block" onLoad={() => setLoaded(true)} />
    </div>
  );
};

const SUGGESTIONS: Record<TutorLang, { id: string; label: string; prompt: string; icon: React.ReactNode }[]> = {
  en: [
    { id: 'hint', label: 'Give me a hint', prompt: 'Give me a hint, not the answer.', icon: <Lightbulb size={13} aria-hidden="true" /> },
    { id: 'quiz', label: 'Quiz me on this', prompt: 'Quiz me on this with one short question.', icon: <ListChecks size={13} aria-hidden="true" /> },
    { id: 'simpler', label: 'Explain it simpler', prompt: 'Can you explain that in a simpler way?', icon: <Feather size={13} aria-hidden="true" /> },
  ],
  ar: [
    { id: 'hint', label: 'أعطني تلميحًا', prompt: 'أعطني تلميحًا، وليس الإجابة.', icon: <Lightbulb size={13} aria-hidden="true" /> },
    { id: 'quiz', label: 'اختبرني في هذا', prompt: 'اختبرني في هذا بسؤال قصير واحد.', icon: <ListChecks size={13} aria-hidden="true" /> },
    { id: 'simpler', label: 'اشرحه بطريقة أبسط', prompt: 'هل يمكنك شرح ذلك بطريقة أبسط؟', icon: <Feather size={13} aria-hidden="true" /> },
  ],
};

/** Next-step chips under the tutor's latest reply; a tap sends the prompt as the learner's message. */
export const TutorSuggestions: React.FC<{ lang: TutorLang; onPick: (prompt: string) => void; className?: string }> = ({ lang, onPick, className = '' }) => (
  <div className={`tm-root tm-chips ${className}`.trim()} dir={lang === 'ar' ? 'rtl' : 'ltr'} data-testid="tutor-suggestions" role="group" aria-label={lang === 'ar' ? 'اقتراحات' : 'Suggestions'}>
    {SUGGESTIONS[lang].map((s, i) => (
      <button key={s.id} type="button" className="tm-chip" style={{ ['--i' as string]: i } as React.CSSProperties} onClick={() => onPick(s.prompt)} data-testid={`tutor-suggestion-${s.id}`}>
        {s.icon}
        {s.label}
      </button>
    ))}
  </div>
);

// ---- tutor reactions (owner go, 18 Dec 2026) ----
export type TutorReaction = 'celebrate' | 'good_try' | 'idea' | 'think_again';
const REACTIONS: Record<TutorReaction, { emoji: string; en: string; ar: string }> = {
  celebrate: { emoji: '🎉', en: 'Tutor reacted: correct', ar: 'تفاعل المعلّم: إجابة صحيحة' },
  good_try: { emoji: '👍', en: 'Tutor reacted: good try', ar: 'تفاعل المعلّم: محاولة جيدة' },
  idea: { emoji: '💡', en: 'Tutor reacted: good question', ar: 'تفاعل المعلّم: سؤال جيد' },
  think_again: { emoji: '🤔', en: "Tutor reacted: let's look again", ar: 'تفاعل المعلّم: لننظر مرة أخرى' },
};

/** Only the four known reactions are shown; anything else from the server is ignored. */
export const asTutorReaction = (v: unknown): TutorReaction | undefined => (typeof v === 'string' && v in REACTIONS ? (v as TutorReaction) : undefined);

/** The emoji the tutor put on the learner's message, popped onto the bubble's corner. */
export const TutorReactionBadge: React.FC<{ reaction?: TutorReaction; lang?: TutorLang }> = ({ reaction, lang = 'en' }) => {
  if (!reaction) return null;
  const r = REACTIONS[reaction];
  const label = lang === 'ar' ? r.ar : r.en;
  return (
    <span className="tm-root tm-rx" role="img" aria-label={label} title={label} data-testid="tutor-reaction" data-reaction={reaction}>
      {r.emoji}
    </span>
  );
};

/** For react-markdown (rehype): while a reply streams, each word is its own span so a new word fades in.
 *  Words already on screen keep their element, so only the newest ones animate. Code is left alone. */
type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };
export function rehypeWordFade(options: { stagger?: boolean } = {}) {
  return (tree: HastNode) => {
    // stagger: a reply that arrived whole is revealed as a quick cascade of words (delay per word, capped in CSS).
    let n = 0;
    const walk = (node: HastNode) => {
      if (!node.children || node.tagName === 'code' || node.tagName === 'pre') return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value) { walk(child); return [child]; }
        return child.value.split(/(\s+)/).filter(Boolean).map((part) => (/^\s+$/.test(part)
          ? { type: 'text', value: part }
          : { type: 'element', tagName: 'span', properties: { className: ['tm-word'], ...(options.stagger ? { style: `--w:${n++}` } : {}) }, children: [{ type: 'text', value: part }] }));
      });
    };
    walk(tree);
  };
}
