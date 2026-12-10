import React, { useEffect, useState } from 'react';
import { Copy, Loader2, MailPlus, UserCheck, UserX, Users } from 'lucide-react';
import { KpiCard, SparkBadge, SparkCard, SparkChips, SparkPageHeader } from '../../components/spark/Cards';
import { useUiDesign } from '../../services/useUiDesign';
import {
  createWorkspaceInvitation, fetchWorkspaceInvitations, fetchWorkspaceUsers, getSessionUser, revokeWorkspaceInvitation, setWorkspaceUserStatus,
  type WorkspaceInvitation, type WorkspaceUser,
} from '../../services/apiService';
import { toast } from '../../services/toastService';

// People (Workspace Admin, P22): the school's accounts and invitations.
// Invite by email (the link is shown once, to copy if email is not set up),
// revoke open invitations, and disable or re-enable accounts. A disabled
// account cannot sign in and is signed out everywhere at once.

const ROLES: Record<string, string> = { teacher: 'Teacher', academic_manager: 'Academic Manager', student: 'Student', admin: 'School admin' };
const field = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

export const People: React.FC = () => {
  const [users, setUsers] = useState<WorkspaceUser[] | null>(null);
  const [invites, setInvites] = useState<WorkspaceInvitation[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('teacher');
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const me = getSessionUser();
  const spark = useUiDesign() === 'spark';
  const [roleFilter, setRoleFilter] = useState('all');

  const load = () => {
    fetchWorkspaceUsers().then((r) => setUsers(r.users)).catch(() => setUsers([]));
    fetchWorkspaceInvitations().then((r) => setInvites(r.invitations)).catch(() => setInvites([]));
  };
  useEffect(load, []);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await createWorkspaceInvitation(email.trim(), role);
      setLink(r.inviteLink);
      setEmail('');
      toast.success('Invitation created', 'Send the link to the person if they do not receive an email.');
      load();
    } catch (err) {
      toast.error('Not invited', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = async (u: WorkspaceUser) => {
    const next = u.status === 'active' ? 'disabled' : 'active';
    if (next === 'disabled' && !window.confirm(`Disable ${u.email}? They will be signed out and cannot sign in until you enable the account again.`)) return;
    try {
      await setWorkspaceUserStatus(u.id, next);
      toast.success(next === 'disabled' ? 'Account disabled' : 'Account enabled', u.email);
      load();
    } catch (err) {
      toast.error('Not changed', (err as Error).message);
    }
  };

  const revoke = async (i: WorkspaceInvitation) => {
    try {
      await revokeWorkspaceInvitation(i.id);
      load();
    } catch (err) {
      toast.error('Not revoked', (err as Error).message);
    }
  };

  const open = invites.filter((i) => i.status === 'pending' && !i.expired);
  const linkBox = link && (
    <div className={spark ? 'sp-quote' : 'sm:col-span-3 text-sm bg-slate-50 border border-slate-200 rounded-lg p-3'}>
      <p className="font-semibold text-slate-800">Invitation link (shown once, works once, expires in 7 days)</p>
      <div className="mt-1 flex gap-2 items-center">
        <code className="flex-1 truncate text-xs">{link}</code>
        <button type="button" onClick={() => navigator.clipboard?.writeText(link).then(() => toast.success('Copied', ''))} className="p-1.5 rounded-md hover:bg-slate-200" aria-label="Copy the invitation link"><Copy size={16} /></button>
      </div>
    </div>
  );
  const lockedFor = (u: WorkspaceUser) => u.email === me?.email || (u.role === 'admin' && me?.role !== 'enara-admin');

  if (spark) {
    const all = users ?? [];
    const roleIds = ['teacher', 'academic_manager', 'student', 'admin'].filter((r) => all.some((u) => u.role === r));
    const shown = roleFilter === 'all' ? all : all.filter((u) => u.role === roleFilter);
    return (
      <div className="sp-page p-4 sm:p-8 sp-stack">
        <SparkPageHeader eyebrow="People" title="Accounts" help="Invite teachers, academic managers and students, and disable accounts that should no longer have access." />
        <div className="sp-grid k4">
          <KpiCard label="Accounts" value={users ? all.length : '…'} icon={Users} />
          <KpiCard label="Active" value={users ? all.filter((u) => u.status === 'active').length : '…'} icon={UserCheck} />
          <KpiCard label="Disabled" value={users ? all.filter((u) => u.status !== 'active').length : '…'} icon={UserX} />
          <KpiCard label="Open invitations" value={open.length} icon={MailPlus} />
        </div>
        <SparkCard title="Invite someone">
          <form onSubmit={invite} className="sp-stack">
            <div className="sp-fields">
              <label>Email<input type="email" required className="sp-in" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@school.edu" /></label>
              <label>Role<select className="sp-in" value={role} onChange={(e) => setRole(e.target.value)}>
                {['teacher', 'academic_manager', 'student'].map((r) => <option key={r} value={r}>{ROLES[r]}</option>)}
              </select></label>
            </div>
            <div className="sp-row"><button type="submit" disabled={busy || !email.trim()} className="sp-btn primary">Send invitation</button></div>
            {linkBox}
          </form>
        </SparkCard>
        {open.length > 0 && (
          <SparkCard title="Open invitations" aside={<SparkBadge tone="info">{open.length}</SparkBadge>}>
            <ul className="sp-list">
              {open.map((i) => (
                <li key={i.id}>
                  <div className="grow"><div className="t">{i.email}</div><div className="s">{ROLES[i.role] ?? i.role} · expires {new Date(i.expiresAt).toLocaleDateString()}</div></div>
                  <button onClick={() => revoke(i)} className="sp-btn ghost sm" style={{ color: 'var(--danger-text)' }}>Revoke</button>
                </li>
              ))}
            </ul>
          </SparkCard>
        )}
        <SparkCard title="Everyone in your school">
          {!users ? <Loader2 className="animate-spin text-slate-500" aria-label="Loading" /> : (
            <div className="sp-stack">
              {roleIds.length > 1 && (
                <SparkChips label="Filter by role" value={roleFilter} onChange={setRoleFilter}
                  options={[{ id: 'all', label: 'Everyone', count: all.length }, ...roleIds.map((r) => ({ id: r, label: ROLES[r] ?? r, count: all.filter((u) => u.role === r).length }))]} />
              )}
              {!shown.length ? <p className="sp-empty">No accounts yet.</p> : (
                <table className="sp-table stack">
                  <caption className="sr-only">Accounts in your school</caption>
                  <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {shown.map((u) => (
                      <tr key={u.id}>
                        <td><div className="t">{u.name || '—'}</div><div className="s">{u.email}</div></td>
                        <td>{ROLES[u.role] ?? u.role}</td>
                        <td>{u.status === 'active' ? <SparkBadge tone="success">Active</SparkBadge> : <SparkBadge>Disabled</SparkBadge>}</td>
                        <td className="end">{!lockedFor(u) && <button onClick={() => changeStatus(u)} className="sp-btn ghost sm" style={u.status === 'active' ? { color: 'var(--danger-text)' } : undefined}>{u.status === 'active' ? 'Disable' : 'Enable'}</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </SparkCard>
      </div>
    );
  }

  return (

    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">People</h1>
        <p className="text-sm text-slate-600">Invite teachers, academic managers and students, and disable accounts that should no longer have access.</p>
      </div>

      <form onSubmit={invite} className="bg-white border border-slate-200 rounded-xl p-4 grid gap-3 sm:grid-cols-[1fr_200px_auto] items-end">
        <label className="block text-sm">Email<input type="email" required className={field} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@school.edu" /></label>
        <label className="block text-sm">Role<select className={field} value={role} onChange={(e) => setRole(e.target.value)}>
          {['teacher', 'academic_manager', 'student'].map((r) => <option key={r} value={r}>{ROLES[r]}</option>)}
        </select></label>
        <button type="submit" disabled={busy || !email.trim()} className="px-4 py-2 rounded-lg bg-indigo-700 text-white text-sm font-semibold disabled:opacity-50">Invite</button>
        {linkBox}
      </form>

      {open.length > 0 && (
        <section>
          <h2 className="text-lg font-bold text-slate-900 mb-2">Open invitations</h2>
          <ul className="divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
            {open.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 truncate">{i.email} · {ROLES[i.role] ?? i.role} · expires {new Date(i.expiresAt).toLocaleDateString()}</span>
                <button onClick={() => revoke(i)} className="text-red-700 font-semibold">Revoke</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="text-lg font-bold text-slate-900 mb-2">Accounts</h2>
        {!users ? <Loader2 className="animate-spin text-slate-500" aria-label="Loading" /> : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
            <table className="w-full text-sm">
              <caption className="sr-only">Accounts in your school</caption>
              <thead className="bg-slate-50 text-left"><tr><th scope="col" className="p-3">Name</th><th scope="col" className="p-3">Email</th><th scope="col" className="p-3">Role</th><th scope="col" className="p-3">Status</th><th scope="col" className="p-3"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {users.map((u) => {
                  const locked = lockedFor(u);
                  return (
                    <tr key={u.id} className="border-t border-slate-100">
                      <td className="p-3">{u.name || '—'}</td>
                      <td className="p-3">{u.email}</td>
                      <td className="p-3">{ROLES[u.role] ?? u.role}</td>
                      <td className="p-3">{u.status === 'active' ? <span className="text-emerald-700 font-semibold">Active</span> : <span className="text-slate-500 font-semibold">Disabled</span>}</td>
                      <td className="p-3 text-right">{!locked && <button onClick={() => changeStatus(u)} className={u.status === 'active' ? 'text-red-700 font-semibold' : 'text-indigo-700 font-semibold'}>{u.status === 'active' ? 'Disable' : 'Enable'}</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
