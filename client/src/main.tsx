import { lazy, StrictMode, Suspense, useEffect, useState, type FormEvent } from 'react';
import { Button } from './components/ui/button';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { BookOpenText, CircleHelp, FolderOpen, LogOut, Menu, MessagesSquare, ShieldCheck, X } from 'lucide-react';
import { api, errorText, post, RequestError, type Health, type User } from './api';
import Workspace from './workspace';
import Documents from './documents';
import Administration from './admin';
import type { PdfTarget } from './pdf-viewer';
import './styles.css';

const PdfViewer = lazy(() => import('./pdf-viewer'));
const roleName = { admin: 'Administrator', engineer: 'Engineer', head: 'Head office' };
const demoAccounts = [
  ['Administrator', 'admin'], ['Engineer A', 'engineer.a'], ['Engineer B', 'engineer.b'], ['Head office', 'head'],
];

function Brand() {
  return <div className="brand"><div className="brand-mark"><BookOpenText size={23} /></div>
    <div><strong>DocGenie</strong><small>Project document assistant</small></div></div>;
}
function Login({ accepted, demo }: { accepted: (user: User) => void; demo: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  async function signIn(event: FormEvent) {
    event.preventDefault(); setBusy(true); setIssue('');
    try { accepted(await api<User>('/api/auth/login', post({ email, password }))); }
    catch (error) { setIssue(errorText(error)); } finally { setBusy(false); }
  }
  return <main className="login-layout">
    <aside className="login-aside"><Brand />
      <div className="login-description"><div className="intro-icon"><BookOpenText size={29} /></div>
        <h1>Project rules,<br />with the source in view.</h1>
        <p>Find the relevant clause, check which amendment applies, and open the cited page.</p>
      </div>
      {demo && <div className="login-caption"><ShieldCheck size={17} /> Meridian Road Project · fictional demonstration</div>}
    </aside>
    <section className="login-body">
      <div className="login-form">
        <h2>Sign in</h2><p>Access the documents for your role and packages.</p>
        <form onSubmit={signIn}>
          <label>Email<input type="email" required autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Password<input type="password" required autoComplete="current-password" value={password}
            onChange={(event) => setPassword(event.target.value)} /></label>
          {issue && <p className="notice danger" role="alert">{issue}</p>}
          <Button className="login-submit" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
        </form>
        {demo && <div className="demo-picker"><h3>Demo accounts</h3><p>Select an account to fill in its credentials.</p>
          <div>{demoAccounts.map(([label, account]) => <Button variant="outline" size="sm" key={account} type="button"
            onClick={() => { setEmail(`${account}@docgenie.local`); setPassword('MeridianDemo!26'); setIssue(''); }}>{label}</Button>)}</div>
        </div>}
      </div>
    </section>
  </main>;
}

function App() {
  const [user, setUser] = useState<User | null>();
  const [health, setHealth] = useState<Health>();
  const [issue, setIssue] = useState('');
  const [pdf, setPDF] = useState<PdfTarget>();
  const [menu, setMenu] = useState(false);
  const location = useLocation();
  useEffect(() => {
    const request = new AbortController();
    api<User>('/api/auth/me', { signal: request.signal }).then(setUser).catch((error) => {
      if (request.signal.aborted) return;
      if (!(error instanceof RequestError && error.status === 401)) setIssue(errorText(error));
      setUser(null);
    });
    const check = () => api<Health>('/health', { signal: request.signal }).then(setHealth).catch(() => {});
    void check();
    const timer = setInterval(check, 3500);
    return () => { request.abort(); clearInterval(timer); };
  }, []);
  useEffect(() => { setPDF(undefined); setMenu(false); }, [location.pathname]);
  if (user === undefined) return <div className="starting"><BookOpenText size={25} /><p>Opening DocGenie…</p></div>;
  if (!user) return <>{issue && <div className="notice danger" role="alert">{issue}</div>}
    <Login accepted={(account) => { setUser(account); setIssue(''); }} demo={Boolean(health?.demo)} /></>;
  const initials = user.name.split(/\s+/).filter((word) => /\w/.test(word)).slice(0, 2).map((word) => word[0]).join('');
  async function signOut() {
    try { await api('/api/auth/logout', post({})); setPDF(undefined); setUser(null); setIssue(''); }
    catch (error) { setIssue(errorText(error)); }
  }
  return <div className="shell">
    <aside className={`sidebar ${menu ? 'open' : ''}`} aria-label="Main navigation">
      <Brand />
      <button className="icon-button mobile-close" aria-label="Close navigation" onClick={() => setMenu(false)}><X size={20} /></button>
      <nav>
        <NavLink to="/"><MessagesSquare size={19} /> Workspace</NavLink>
        <NavLink to="/documents"><FolderOpen size={19} /> Documents</NavLink>
        {user.role === 'admin' && <NavLink to="/admin"><ShieldCheck size={19} /> Administration</NavLink>}
      </nav>
      <div className="sidebar-footer">
        <div className="identity"><div className="avatar">{initials}</div><div><strong>{user.name}</strong><small>{roleName[user.role]}</small></div></div>
        <button className="sign-out" onClick={() => void signOut()}><LogOut size={16} /> Sign out</button>
      </div>
    </aside>
    <main className="app-content">
      <header className="topbar">
        <button className="icon-button menu-button" aria-label="Open navigation" onClick={() => setMenu(true)}><Menu size={21} /></button>
        <div><span className="workspace-name">{health?.demo ? 'Meridian Road Project' : 'Project documents'}</span>
          <small>{user.role === 'engineer' ? user.packageIds.join(', ') || 'All-package documents' : 'Project-wide access'}</small></div>
        <div className="spacer" />
        {health?.demo && <span className="demo-label">Fictional demo</span>}
        {health?.answerMode && <span className="model-label" title="Answer generation mode">
          <span className="status-dot" />{health.answerMode === 'extractive-demo' ? 'Local answers' : 'Gemini'}
        </span>}
      </header>
      {issue && <div className="notice danger" role="alert">{issue}</div>}
      {health && (health.index !== 'ready' || health.queued > 0) && <div className="warmup" role="status">
        <CircleHelp size={16} />{health.queued ? `Indexing ${health.queued} PDF${health.queued === 1 ? '' : 's'}. Ready documents remain available.`
          : 'The document index is starting.'}
      </div>}
      <div className={`content-split ${pdf ? 'with-pdf' : ''}`}>
        <div className="route-content">
          <Routes>
            <Route path="/" element={<Workspace demo={Boolean(health?.demo)} openPDF={setPDF} />} />
            <Route path="/documents" element={<Documents user={user} openPDF={setPDF} />} />
            <Route path="/admin" element={user.role === 'admin' ? <Administration /> : <Navigate to="/" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
        {pdf && <Suspense fallback={<aside className="pdf-panel"><p className="status-line">Loading PDF viewer…</p></aside>}>
          <PdfViewer key={pdf.source?.chunkId || pdf.versionId} target={pdf} close={() => setPDF(undefined)} />
        </Suspense>}
      </div>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>);
