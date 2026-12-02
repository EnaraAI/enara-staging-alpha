import { expect, type Page } from '@playwright/test';
import { enaraFrameAt } from './enara';
import { MOODLE } from './env';
import { moodleCli } from './moodle';
import { shot } from './state';

export interface Pick { title: string; due?: string; /** e.g. 'Assignments' when an assessment has the same title */ type?: string }

/**
 * Teacher: Add an ENARA activity › Select content › pick items in the ENARA
 * picker (inside Moodle's dialog) › Add › Save and return to course.
 * Returns the picker frame's view of each item (badges) before adding.
 */
export async function addThroughPicker(page: Page, opts: { course: number; courseShort: string; typeid: number; picks: Pick[]; shotName?: string }): Promise<{ badges: Record<string, string> }> {
  const before = new Set(moodleCli('activities', { course: opts.courseShort }).activities.map((a: any) => a.id));
  await page.goto(`${MOODLE}/course/modedit.php?add=lti&typeid=${opts.typeid}&course=${opts.course}&section=0&return=0`);
  // Moodle's content-item return (mod_lti/contentitem processContentItemReturnData) fills the form in one synchronous loop: name,
  // then the description editor, then the rest, the custom parameters with ENARA's binding among them. For the editor it calls
  // tinyMCE.get('id_introeditor').setContent(...): if TinyMCE has loaded but this editor is not initialised yet, that throws, the
  // loop stops after the name, and the activity is saved without its binding (its launch opens ENARA's home instead of the work:
  // 07-mic failed this way on 2 Dec 2026, and 08-onboarding's School C course link lost its enara_target the same way). So the
  // description editor must be ready before the picker can return: TinyMCE's instance for it initialised, or Atto's editable div.
  // (Not the textarea's data-fieldtype="editor": Moodle adds it only while setting the editor up, so it is absent, not "no editor",
  // on a form still loading; School C's onboarding form showed exactly that.)
  await page.waitForFunction(() => {
    if (document.getElementById('id_introeditoreditable')) return true;
    const tiny = (window as unknown as { tinyMCE?: { get?: (id: string) => { initialized?: boolean } | null } }).tinyMCE;
    return !!tiny?.get?.('id_introeditor')?.initialized;
  }, undefined, { timeout: 60_000 }).catch(() => { throw new Error('the activity form\'s description editor (TinyMCE or Atto) never became ready'); });
  await page.locator('#id_selectcontent').click();
  const picker = await enaraFrameAt(page, /^\/lms\/picker/);
  await expect(picker.getByRole('heading', { name: 'Add ENARA activities' })).toBeVisible({ timeout: 60_000 });
  const badges: Record<string, string> = {};
  for (const p of opts.picks) {
    let row = picker.locator('li').filter({ has: picker.getByText(p.title, { exact: true }) });
    if (p.type) row = row.filter({ hasText: `${p.type} ·` });
    row = row.first();
    await expect(row).toBeVisible();
    badges[p.title] = (await row.innerText()).replace(/\s+/g, ' ');
    await row.locator('input[name="enara-pick"]').check();
    if (p.due) await row.locator('input[type="datetime-local"]').fill(p.due);
  }
  if (opts.shotName) await shot(page, opts.shotName);
  const n = opts.picks.length;
  await picker.getByRole('button', { name: n === 1 ? 'Add 1 activity' : `Add ${n} activities` }).click();
  if (n > 1) {
    // Moodle lists the items and offers only "Save and return to course".
    await expect(page.locator('#id_submitbutton2')).toBeVisible({ timeout: 60_000 });
    await page.locator('#id_submitbutton2').click();
  } else {
    // One item: Moodle fills the form from it and closes its dialog. Every ENARA item carries a binding (enara_assessment,
    // enara_assignment, or enara_target for page links such as the course link): wait for it in the form, not just the name.
    await expect(page.locator('#id_name')).toHaveValue(opts.picks[0].title, { timeout: 60_000 });
    await expect(page.locator('#id_instructorcustomparameters')).toHaveValue(/(^|\n)enara_(assessment|assignment|target)=\S/, { timeout: 60_000 });
    await page.locator('#id_submitbutton2').click();
  }
  await page.waitForURL(/course\/view\.php/, { timeout: 60_000 });
  await expect.poll(() => moodleCli('activities', { course: opts.courseShort }).activities.filter((a: any) => !before.has(a.id)).length, { timeout: 30_000 }).toBe(n);
  // Every activity the picker made must be stored with its ENARA binding; otherwise fail here, at the step that lost it, not later
  // in whatever launches it.
  const added = moodleCli('activities', { course: opts.courseShort }).activities.filter((a: any) => !before.has(a.id));
  for (const a of added) expect(String(a.instructorcustomparameters ?? ''), `activity "${a.name}" was saved without its ENARA binding`).toMatch(/(^|\n)enara_(assessment|assignment|target)=\S/);
  return { badges };
}

/** The Moodle activity (course module) made for a picked item, by its title. */
export function activityByName(courseShort: string, name: string): { id: number; cmid: number; name: string; intro: string; instructorcustomparameters: string; grademax: number | null; gradetype: number | null } {
  const list = moodleCli('activities', { course: courseShort }).activities as any[];
  const a = [...list].reverse().find((x) => x.name === name);
  if (!a) throw new Error(`no activity "${name}" in ${courseShort}: ${list.map((x) => x.name).join(', ')}`);
  return a;
}
export const activityUrl = (cmid: number) => `${MOODLE}/mod/lti/view.php?id=${cmid}`;
