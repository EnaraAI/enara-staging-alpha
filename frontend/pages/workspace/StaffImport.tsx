import React, { useRef, useState } from 'react';
import { Download, FileUp, Loader2 } from 'lucide-react';
import { importWorkspaceUsers, type StaffImportRow } from '../../services/apiService';
import { credentialsCsv, parseStaffCsv, STAFF_CSV_MAX_ROWS, STAFF_CSV_TEMPLATE, type StaffCsvRow } from '../../services/staffCsv';
import { toast } from '../../services/toastService';

// People → "Upload a CSV file": many teachers and academic managers at once.
// 1) choose the file, 2) see each row checked (nothing is created yet),
// 3) create the ready rows and download their sign-in details. The
// temporary passwords are in that download only; everyone chooses their own
// password the first time they sign in.

const ROLE_LABEL: Record<string, string> = { teacher: 'Teacher', academic_manager: 'Academic Manager' };

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const StaffImport: React.FC<{ spark: boolean; onCreated: () => void }> = ({ spark, onCreated }) => {
  const input = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<StaffCsvRow[]>([]);
  const [problem, setProblem] = useState('');
  const [checked, setChecked] = useState<StaffImportRow[] | null>(null);
  const [created, setCreated] = useState<StaffImportRow[] | null>(null);
  const [busy, setBusy] = useState(false);

  const btn = (kind: 'primary' | 'ghost') => (spark ? `sp-btn ${kind}` : kind === 'primary'
    ? 'inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-700 text-white text-sm font-semibold disabled:opacity-50'
    : 'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700');

  const reset = () => {
    setFileName(''); setRows([]); setProblem(''); setChecked(null);
    if (input.current) input.current.value = '';
  };

  const choose = async (file: File | undefined) => {
    setCreated(null); setChecked(null); setProblem('');
    if (!file) return;
    setFileName(file.name);
    if (file.size > 512 * 1024) { setProblem('This file is too big for a list of staff. Save it as CSV with only the name, email and role columns.'); return; }
    const parsed = parseStaffCsv(await file.text());
    setRows(parsed.rows);
    if (parsed.problem) { setProblem(parsed.problem); return; }
    setBusy(true);
    try {
      setChecked((await importWorkspaceUsers(parsed.rows, true)).rows);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const ready = checked?.filter((r) => r.status === 'ready').length ?? 0;

  const create = async () => {
    setBusy(true);
    try {
      const r = await importWorkspaceUsers(rows, false);
      const made = r.rows.filter((x) => x.status === 'created');
      setCreated(made);
      setChecked(r.rows);
      if (made.length) {
        download(`enara-sign-in-details-${new Date().toISOString().slice(0, 10)}.csv`, credentialsCsv(made.map((m) => ({ name: m.name, email: m.email, role: m.role || '', password: m.password || '' })), window.location.origin));
        toast.success(`${made.length} account${made.length === 1 ? '' : 's'} created`, 'The sign-in details file is downloading.');
      } else {
        toast.error('No accounts created', 'Look at the reason on each row.');
      }
      onCreated();
    } catch (err) {
      toast.error('Not created', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const again = () => created && download(`enara-sign-in-details-${new Date().toISOString().slice(0, 10)}.csv`,
    credentialsCsv(created.map((m) => ({ name: m.name, email: m.email, role: m.role || '', password: m.password || '' })), window.location.origin));

  const statusText = (r: StaffImportRow) => (r.status === 'created' ? 'Created' : r.status === 'ready' ? 'Ready' : r.reason || 'Skipped');
  const statusClass = (r: StaffImportRow) => (r.status === 'skipped' ? 'text-red-700' : 'text-emerald-700');

  return (
    <div className={spark ? 'sp-stack' : 'bg-white border border-slate-200 rounded-xl p-4 space-y-3'} aria-label="Upload a CSV file" role="region">
      <p className="text-sm" style={spark ? { color: 'var(--muted-foreground)' } : undefined}>
        One person per row, with the columns <b>name</b>, <b>email</b> and <b>role</b> (Teacher or Academic Manager). Up to {STAFF_CSV_MAX_ROWS} people per file.
        Save your spreadsheet as CSV first.
      </p>
      <div className={spark ? 'sp-row' : 'flex flex-wrap gap-2'}>
        <button type="button" className={btn('ghost')} onClick={() => download('enara-staff-template.csv', STAFF_CSV_TEMPLATE)}><Download size={14} /> Download the template</button>
        <label className={btn('primary')} style={{ cursor: 'pointer' }}>
          <FileUp size={14} /> Choose a CSV file
          <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" data-testid="staff-csv-input" onChange={(e) => choose(e.target.files?.[0])} />
        </label>
        {fileName && <span className="text-sm self-center">{fileName}</span>}
      </div>
      {busy && <Loader2 className="animate-spin text-slate-500" aria-label="Checking" />}
      {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
      {checked && (
        <>
          {created ? (
            <div className={spark ? 'sp-quote' : 'text-sm bg-amber-50 border border-amber-200 rounded-xl p-4'} role="status" data-testid="staff-import-done">
              <p className="font-semibold text-slate-800">{created.length} account{created.length === 1 ? '' : 's'} created. The sign-in details file has downloaded.</p>
              <p className="mt-1 text-slate-600">It holds each person's temporary password, shown only now. Give each person their own row, then delete the file. Everyone chooses their own password the first time they sign in. ENARA does not email these passwords.</p>
              <div className="mt-3 flex gap-2">
                {created.length > 0 && <button type="button" className={btn('primary')} onClick={again}><Download size={14} /> Download again</button>}
                <button type="button" className={btn('ghost')} onClick={() => { setCreated(null); reset(); }}>Done</button>
              </div>
            </div>
          ) : (
            <p className="text-sm font-semibold" data-testid="staff-import-summary">
              {ready} of {checked.length} ready to create.{checked.length - ready ? ` ${checked.length - ready} will be skipped (see the reason on the row).` : ''} Nothing has been created yet.
            </p>
          )}
          <div className={spark ? undefined : 'overflow-x-auto border border-slate-200 rounded-lg'}>
            <table className={spark ? 'sp-table stack' : 'w-full text-sm'}>
              <caption className="sr-only">People in the file</caption>
              <thead className={spark ? undefined : 'bg-slate-50 text-left'}><tr>
                <th scope="col" className={spark ? undefined : 'p-2'}>Row</th><th scope="col" className={spark ? undefined : 'p-2'}>Name</th>
                <th scope="col" className={spark ? undefined : 'p-2'}>Email</th><th scope="col" className={spark ? undefined : 'p-2'}>Role</th><th scope="col" className={spark ? undefined : 'p-2'}>Result</th>
              </tr></thead>
              <tbody>
                {checked.map((r) => (
                  <tr key={r.line} className={spark ? undefined : 'border-t border-slate-100'}>
                    <td className={spark ? undefined : 'p-2'}>{r.line}</td>
                    <td className={spark ? undefined : 'p-2'}>{r.name || '—'}</td>
                    <td className={spark ? undefined : 'p-2'}>{r.email || '—'}</td>
                    <td className={spark ? undefined : 'p-2'}>{r.role ? ROLE_LABEL[r.role] : rows.find((x) => x.line === r.line)?.role || '—'}</td>
                    <td className={`${spark ? '' : 'p-2 '}font-semibold ${statusClass(r)}`}>{statusText(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!created && (
            <div className={spark ? 'sp-row' : 'flex gap-2'}>
              <button type="button" className={btn('primary')} disabled={busy || !ready} onClick={create}>Create {ready} account{ready === 1 ? '' : 's'}</button>
              <button type="button" className={btn('ghost')} onClick={reset}>Cancel</button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
