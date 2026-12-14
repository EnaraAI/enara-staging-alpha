import { createHash } from 'crypto';
import type { BrowserContext } from '@playwright/test';

// Safe Exam Browser helpers for scenario 74 (locked exams). A SEPARATE implementation from ENARA's server code
// (backend/src/services/lockedExam.ts), written from SEB's own description of the Config Key
// (https://safeexambrowser.org/developer/seb-config-key.html), so the scenario checks the server against it, and checks
// it against the key Moodle computes for its own SEB quiz settings.
//   Config Key = SHA256( SEB-JSON of the .seb settings ), SEB-JSON: originatorVersion removed, dictionary keys sorted
//   case-insensitively (allowWlan before allowWLAN), empty dictionaries removed, no whitespace, backslashes not escaped,
//   <data> as Base64, <date> as ISO 8601.
//   Header / JavaScript API value = SHA256( absolute URL + key ).

type V = string | number | boolean | V[] | { [k: string]: V };

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** A small parser for unencrypted plist XML (what SEB, ENARA and Moodle write). */
export function parsePlist(xml: string): { [k: string]: V } {
  const tokens = xml.replace(/<\?xml[\s\S]*?\?>/, '').replace(/<!DOCTYPE[\s\S]*?>/, '').replace(/<!--[\s\S]*?-->/g, '').match(/<[^>]+>|[^<]+/g) ?? [];
  let i = 0;
  const next = () => { while (i < tokens.length && !tokens[i].startsWith('<')) i++; return tokens[i++]; };
  const textUntil = (name: string) => { let t = ''; while (i < tokens.length && tokens[i] !== `</${name}>`) t += tokens[i++]; i++; return unxml(t); };
  const value = (tag: string): V => {
    const self = /\/>$/.test(tag);
    const name = tag.replace(/^<\/?|\/?>$/g, '').trim().split(/\s+/)[0];
    switch (name) {
      case 'string': return self ? '' : textUntil('string');
      case 'integer': return parseInt(textUntil('integer'), 10);
      case 'real': return parseFloat(textUntil('real'));
      case 'true': return true;
      case 'false': return false;
      case 'data': return self ? '' : Buffer.from(textUntil('data').replace(/\s+/g, ''), 'base64').toString('base64');
      case 'date': return new Date(textUntil('date').trim()).toISOString().replace(/\.\d{3}Z$/, '+00:00');
      case 'array': { const out: V[] = []; if (self) return out; for (let t = next(); t !== '</array>'; t = next()) out.push(value(t)); return out; }
      case 'dict': {
        const out: { [k: string]: V } = {};
        if (self) return out;
        for (let t = next(); t !== '</dict>'; t = next()) { const key = textUntil('key'); out[key] = value(next()); }
        return out;
      }
      default: throw new Error(`plist: unexpected <${name}>`);
    }
  };
  if (!/^<plist/.test(next())) throw new Error('plist: no <plist>');
  return value(next()) as { [k: string]: V };
}

const ci = new Intl.Collator('und');
// Backslashes are swapped for a private-use character JSON leaves alone, then put back unescaped.
const str = (s: string) => JSON.stringify(s.replace(/\\/g, '\uF8FF')).replace(/\uF8FF/g, '\\');
function json(v: V): string | null {
  if (typeof v === 'string') return str(v);
  if (typeof v === 'number' || typeof v === 'boolean') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(json).filter((x) => x !== null).join(',')}]`;
  const body = Object.keys(v).sort(ci.compare).map((k) => { const j = json(v[k]); return j === null ? null : `${str(k)}:${j}`; }).filter((x) => x !== null);
  return body.length ? `{${body.join(',')}}` : null;
}

/** The Config Key SEB computes for a .seb file (unencrypted plist XML). */
export function configKeyOf(sebXml: string): string {
  const settings = parsePlist(sebXml);
  delete settings.originatorVersion;
  return sha256(json(settings) ?? '{}');
}

/**
 * Makes a browser context look like Safe Exam Browser to ENARA's exam page: window.SafeExamBrowser.security with
 * updateKeys(), whose configKey / browserExamKey are SHA256(page URL + key), as SEB's JavaScript API gives them.
 * No user agent change and no headers: the page must forward the JavaScript API values itself.
 */
export async function actAsSeb(context: BrowserContext, configKey: string, browserExamKey = 'e2e0'.repeat(16)): Promise<void> {
  await context.exposeFunction('__e2eSebHash', (href: string) => ({ ck: sha256(href + configKey), bek: sha256(href + browserExamKey) }));
  await context.addInitScript(() => {
    const sec: { configKey: string; browserExamKey: string; updateKeys: (cb: () => void) => void } = {
      configKey: ':',
      browserExamKey: ':',
      updateKeys(cb: () => void) {
        (window as any).__e2eSebHash(window.location.href).then((h: { ck: string; bek: string }) => { sec.configKey = h.ck; sec.browserExamKey = h.bek; cb(); });
      },
    };
    (window as any).SafeExamBrowser = { version: 'e2e-stand-in', security: sec };
  });
}
