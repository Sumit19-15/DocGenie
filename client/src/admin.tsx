import { useEffect, useState, type FormEvent } from 'react';
import { Button } from './components/ui/button';
import { api, errorText, istDate, post, type Package, type Role, type User } from './api';

type Review = {
  _id: string; email?: string; question?: string; rating: string; comment: string; updatedAt: string;
};
type Stats = { users: number; documents: number; sessions: number; responses: number; feedback: number };
const roles: Record<Role, string> = { admin: 'Administrator', engineer: 'Engineer', head: 'Head office' };
const blank = { name: '', email: '', password: '', role: 'engineer' as Role, packageIds: [] as string[], active: true };

export default function Administration() {
  const [tab, setTab] = useState<'Users' | 'Packages' | 'Feedback'>('Users');
  const [users, setUsers] = useState<User[]>([]);
  const [packages, setPackages] = useState<Package[]>([]);
  const [feedback, setFeedback] = useState<Review[]>([]);
  const [stats, setStats] = useState<Stats>();
  const [userForm, setUserForm] = useState<typeof blank>();
  const [editing, setEditing] = useState('');
  const [packageForm, setPackageForm] = useState({ code: '', name: '' });
  const [issue, setIssue] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  async function load(signal?: AbortSignal) {
    try {
      const [users, packages, feedback, stats] = await Promise.all([
        api<User[]>('/api/admin/users', { signal }), api<Package[]>('/api/admin/packages', { signal }),
        api<Review[]>('/api/admin/feedback', { signal }), api<Stats>('/api/admin/analytics', { signal }),
      ]);
      setUsers(users); setPackages(packages); setFeedback(feedback); setStats(stats);
    } catch (error) { if (!signal?.aborted) setIssue(errorText(error)); }
  }
  useEffect(() => {
    const request = new AbortController();
    void load(request.signal);
    return () => request.abort();
  }, []);
  async function saveUser(event: FormEvent) {
    event.preventDefault();
    if (!userForm) return;
    setBusy(true); setIssue(''); setStatus('');
    try {
      const { email, password, ...fields } = userForm;
      await api('/api/admin/users' + (editing ? `/${editing}` : ''), editing
        ? { method: 'PATCH', body: JSON.stringify({ ...fields, ...(password ? { password } : {}) }) }
        : post({ email, password, ...fields }));
      setUserForm(undefined); setEditing(''); setStatus('User saved.');
      await load();
    } catch (error) { setIssue(errorText(error)); } finally { setBusy(false); }
  }
  async function savePackage(event: FormEvent) {
    event.preventDefault(); setBusy(true); setIssue(''); setStatus('');
    try {
      await api('/api/admin/packages', post(packageForm));
      setPackageForm({ code: '', name: '' }); setStatus('Package created.');
      await load();
    } catch (error) { setIssue(errorText(error)); } finally { setBusy(false); }
  }
  return <section className="page">
    <div className="page-head"><div><h1>Administration</h1><p>Manage project access, packages, and answer feedback.</p></div></div>
    {stats && <div className="stats">
      {([['Users', stats.users], ['Documents', stats.documents], ['Conversations', stats.sessions],
        ['Answers & abstentions', stats.responses], ['Feedback entries', stats.feedback]] as const).map(([label, value]) =>
        <div className="panel stat" key={label}><span>{label}</span><strong>{value}</strong></div>)}
    </div>}
    <div className="tabs" aria-label="Administration sections">
      {(['Users', 'Packages', 'Feedback'] as const).map((item) =>
        <button className={tab === item ? 'active' : ''} aria-pressed={tab === item}
          onClick={() => { setTab(item); setIssue(''); setStatus(''); if (item === 'Feedback') void load(); }} key={item}>{item}</button>)}
    </div>
    {issue && <p role="alert" className="notice danger">{issue}</p>}
    {status && <p role="status" className="notice">{status}</p>}
    {tab === 'Users' && <>
      <section className="panel form-panel"><div className="section-head"><h2>Project users</h2>
        {!userForm && <Button onClick={() => { setEditing(''); setUserForm({ ...blank }); }}>Add user</Button>}
      </div>
        {userForm && <form className="form-grid" onSubmit={saveUser}>
          <label>Name<input required value={userForm.name} onChange={(event) => setUserForm({ ...userForm, name: event.target.value })} /></label>
          <label>Email<input type="email" required disabled={Boolean(editing)} value={userForm.email}
            onChange={(event) => setUserForm({ ...userForm, email: event.target.value })} /></label>
          <label>{editing ? 'New password (optional)' : 'Password (12 or more characters)'}<input type="password"
            minLength={12} maxLength={72} required={!editing} autoComplete="new-password" value={userForm.password}
            onChange={(event) => setUserForm({ ...userForm, password: event.target.value })} /></label>
          <label>Role<select value={userForm.role} onChange={(event) => setUserForm({ ...userForm, role: event.target.value as Role })}>
            {Object.entries(roles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <fieldset className="full"><legend>Assigned packages</legend><div className="checkboxes">
            {packages.map(({ code }) => <label key={code}><input type="checkbox" checked={userForm.packageIds.includes(code)}
              onChange={(event) => setUserForm({ ...userForm, packageIds: event.target.checked
                ? [...userForm.packageIds, code] : userForm.packageIds.filter((item) => item !== code) })} /> {code}</label>)}
            <label><input type="checkbox" checked={userForm.active} onChange={(event) => setUserForm({ ...userForm, active: event.target.checked })} /> Active account</label>
          </div></fieldset>
          <div className="form-actions full"><Button variant="outline" type="button" onClick={() => setUserForm(undefined)} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy}>Save user</Button></div>
        </form>}
        <div className="table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Packages</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{users.map((user) => <tr key={user.id}><td><strong>{user.name}</strong><small>{user.email}</small></td>
            <td>{roles[user.role]}</td><td>{user.packageIds.join(', ') || '—'}</td>
            <td><span className={`badge ${user.active ? 'ready' : 'failed'}`}>{user.active ? 'Active' : 'Inactive'}</span></td>
            <td><Button variant="outline" size="sm" onClick={() => {
              setEditing(user.id); setUserForm({ ...user, password: '' }); setIssue('');
            }}>Edit</Button></td></tr>)}</tbody></table></div>
      </section>
    </>}
    {tab === 'Packages' && <section className="panel form-panel">
      <div className="section-head"><h2>Project packages</h2></div>
      <form className="form-grid" onSubmit={savePackage}>
        <label>Code<input required placeholder="PKG-C" value={packageForm.code} minLength={2} maxLength={25}
          onChange={(event) => setPackageForm({ ...packageForm, code: event.target.value.toUpperCase() })} /></label>
        <label>Name<input required value={packageForm.name} onChange={(event) => setPackageForm({ ...packageForm, name: event.target.value })} /></label>
        <div className="form-actions full"><Button type="submit" disabled={busy}>Add package</Button></div>
      </form>
      <div className="table-wrap"><table><thead><tr><th>Code</th><th>Package</th></tr></thead><tbody>
        {packages.map((item) => <tr key={item._id}><td>{item.code}</td><td>{item.name}</td></tr>)}
      </tbody></table></div>
    </section>}
    {tab === 'Feedback' && <section className="panel form-panel">
      <div className="section-head"><h2>Answer feedback</h2></div>
      <div className="table-wrap"><table><thead><tr><th>Question</th><th>From</th><th>Rating</th><th>Comment</th><th>Updated (IST)</th></tr></thead>
        <tbody>{feedback.map((item) => <tr key={item._id}><td>{item.question || '—'}</td><td>{item.email || '—'}</td>
          <td>{item.rating === 'up' ? 'Thumbs up' : 'Thumbs down'}</td><td>{item.comment || '—'}</td><td>{istDate(item.updatedAt)}</td></tr>)}
          {feedback.length === 0 && <tr><td colSpan={5} className="table-empty">No feedback submitted yet.</td></tr>}
        </tbody>
      </table></div>
    </section>}
  </section>;
}
