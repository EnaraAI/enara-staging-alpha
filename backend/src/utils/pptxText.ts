import { decode, DocxError, zipEntries, type DocxSection } from './docxText';

// Text from a .pptx (Office Open XML) file using only Node built-ins (T8): the
// text of each slide in order, with its speaker notes, labelled "Slide N". Like
// the Word reader, nothing embedded is read or run; the content is data only.

const MAX_SLIDES = 500;

function paragraphs(xml: string): string[] {
  const out: string[] = [];
  for (const para of xml.split(/<\/a:p>/)) {
    let text = '';
    for (const m of para.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:(br)\b[^>]*\/>/g)) text += m[1] !== undefined ? decode(m[1]) : '\n';
    text = text.replace(/[ \t]+/g, ' ').trim();
    if (text) out.push(text);
  }
  return out;
}

export function pptxSlides(body: Buffer): DocxSection[] {
  const parts = zipEntries(body, (name) => /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/.test(name));
  const slideNo = (name: string) => Number(/(\d+)\.xml$/.exec(name)![1]);
  const slides = [...parts.keys()].filter((n) => n.startsWith('ppt/slides/')).sort((a, b) => slideNo(a) - slideNo(b));
  if (!slides.length) throw new DocxError('Not a PowerPoint file (no slides found)');
  const notes = new Map([...parts.keys()].filter((n) => n.startsWith('ppt/notesSlides/')).map((n) => [slideNo(n), n]));
  return slides.slice(0, MAX_SLIDES).map((name) => {
    const n = slideNo(name);
    const lines = paragraphs(parts.get(name)!.toString('utf8'));
    // Notes slides repeat the slide number as a placeholder: keep only real sentences.
    const note = notes.has(n) ? paragraphs(parts.get(notes.get(n)!)!.toString('utf8')).filter((l) => !/^\d+$/.test(l)) : [];
    const title = lines[0];
    return { label: title ? `Slide ${n}: ${title.slice(0, 80)}` : `Slide ${n}`, text: [...lines, ...(note.length ? [`Notes: ${note.join(' ')}`] : [])].join('\n\n') };
  }).filter((s) => s.text.trim());
}
