import { useEffect, useState, type FormEvent } from 'react';
import { Button } from './components/ui/button';
import { FileText, Search, Upload, X } from 'lucide-react';
import { api, errorText, istDate, titleCase, type DocumentInfo, type Metadata, type Package, type User } from './api';
import type { PdfTarget } from './pdf-viewer';

const types = ['contract', 'specification', 'quality', 'circular', 'minutes', 'scanned', 'other'];
const today = () => new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date());
function initial(doc?: DocumentInfo): Metadata {
  return doc ? {
    title: doc.title, type: doc.type, issueDate: doc.issueDate, effectiveDate: doc.effectiveDate,
    scope: doc.scope, amendmentTargetDocumentId: doc.amendmentTargetDocumentId,
    amendmentClauseIds: doc.amendmentClauseIds,
  } : {
    title: '', type: 'specification', issueDate: today(), effectiveDate: today(), scope: ['all'],
    amendmentTargetDocumentId: null, amendmentClauseIds: [],
  };
}

function UploadForm({ doc, documents, packages, close, saved }: {
  doc?: DocumentInfo; documents: DocumentInfo[]; packages: Package[]; close: () => void; saved: () => void;
}) {
  const [fields, setFields] = useState(() => initial(doc));
  const [clauses, setClauses] = useState(fields.amendmentClauseIds.join(', '));
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const change = <K extends keyof Metadata,>(key: K, value: Metadata[K]) => setFields((prior) => ({ ...prior, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setError(''); setBusy(true);
    try {
      const body = new FormData();
      body.set('pdf', file);
      body.set('metadata', JSON.stringify({ ...fields,
        amendmentTargetDocumentId: fields.type === 'circular' ? fields.amendmentTargetDocumentId : null,
        amendmentClauseIds: fields.type === 'circular' ? clauses.split(',').map((value) => value.trim()).filter(Boolean) : [],
      }));
      await api('/api/documents' + (doc ? `/${doc.id}` : ''), { method: doc ? 'PUT' : 'POST', body });
      saved();
    } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  return <section className="panel form-panel" aria-label={doc ? 'Replace PDF' : 'Upload PDF'}>
    <div className="section-head"><div><h2>{doc ? 'Replace PDF' : 'Upload PDF'}</h2>
      <p>{doc ? 'The current PDF stays available until indexing succeeds.' : 'Upload a PDF with its scope and effective date.'}</p></div>
      <button className="icon-button" aria-label="Close upload form" disabled={busy} onClick={close}><X size={18} /></button>
    </div>
    <form onSubmit={submit} className="form-grid">
      <label>Document title<input value={fields.title} onChange={(event) => change('title', event.target.value)} maxLength={120} minLength={3} required /></label>
      <label>Document type<select value={fields.type} onChange={(event) => change('type', event.target.value)}>
        {types.map((type) => <option key={type} value={type}>{titleCase(type)}</option>)}
      </select></label>
      <label>Date issued (IST)<input type="date" value={fields.issueDate} required onChange={(event) => change('issueDate', event.target.value)} /></label>
      <label>Effective date (IST)<input type="date" value={fields.effectiveDate} min={fields.issueDate} required onChange={(event) => change('effectiveDate', event.target.value)} /></label>
      <fieldset className="full"><legend>Package scope</legend><div className="checkboxes">
        {['all', ...packages.map(({ code }) => code)].map((code) =>
          <label key={code}><input type="checkbox" checked={fields.scope.includes(code)} onChange={(event) => {
            const checked = event.target.checked;
            if (code === 'all') change('scope', checked ? ['all'] : []);
            else change('scope', checked ? [...fields.scope.filter((item) => item !== 'all'), code] : fields.scope.filter((item) => item !== code));
          }} /> {code === 'all' ? 'All packages' : code}</label>)}
      </div></fieldset>
      {fields.type === 'circular' && <>
        <label>Amends document<select value={fields.amendmentTargetDocumentId || ''} required
          onChange={(event) => change('amendmentTargetDocumentId', event.target.value || null)}>
          <option value="">Select indexed document</option>
          {documents.filter((item) => item.activeVersionId && item.id !== doc?.id).map((item) =>
            <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <label>Clause numbers, separated by commas<input value={clauses} onChange={(event) => setClauses(event.target.value)}
          required placeholder="4.12.3, 5.2.1" /></label>
      </>}
      <label className="full">PDF file (30 MB maximum)<input type="file" accept="application/pdf,.pdf" required
        onChange={(event) => setFile(event.target.files?.[0])} /></label>
      {error && <div className="notice danger full" role="alert">{error}</div>}
      <div className="form-actions full"><Button variant="outline" type="button" onClick={close} disabled={busy}>Cancel</Button>
        <Button disabled={busy || !fields.scope.length} type="submit"><Upload size={16} />{busy ? 'Uploading…' : 'Queue indexing'}</Button></div>
    </form>
  </section>;
}

export default function Documents({ user, openPDF }: { user: User; openPDF: (target: PdfTarget) => void }) {
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [packages, setPackages] = useState<Package[]>([]);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [scope, setScope] = useState('');
  const [status, setStatus] = useState('');
  const [form, setForm] = useState<{ doc?: DocumentInfo }>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const admin = user.role === 'admin';
  const reload = (signal?: AbortSignal) => api<DocumentInfo[]>('/api/documents', { signal })
    .then((rows) => { setDocuments(rows); setError(''); })
    .catch((reason) => { if (!signal?.aborted) setError(errorText(reason)); })
    .finally(() => { if (!signal?.aborted) setLoading(false); });
  useEffect(() => {
    const request = new AbortController();
    void reload(request.signal);
    if (admin) api<Package[]>('/api/packages', { signal: request.signal }).then(setPackages).catch((reason) => {
      if (!request.signal.aborted) setError(errorText(reason));
    });
    const interval = setInterval(() => void reload(request.signal), 3000);
    return () => { request.abort(); clearInterval(interval); };
  }, [admin]);
  const visible = documents.filter((item) => (!type || item.type === type) && (!scope || item.scope.includes(scope)) &&
    (!status || item.status === status) && item.title.toLowerCase().includes(search.trim().toLowerCase()));
  const scopes = [...new Set(documents.flatMap((doc) => doc.scope))].sort();

  return <section className="page">
    <div className="page-head"><div><h1>Document library</h1><p>Browse authorized PDFs and check the dates and scope of each rule.</p></div>
      {admin && <Button onClick={() => setForm({})}><Upload size={17} /> Upload PDF</Button>}
    </div>
    {error && <p className="notice danger" role="alert">{error}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    {form && <UploadForm key={form.doc?.id || 'new'} doc={form.doc} documents={documents} packages={packages}
      close={() => setForm(undefined)} saved={() => { setForm(undefined); setMessage('PDF queued for indexing.'); void reload(); }} />}
    <div className="panel library-panel">
      <div className="filters">
        <label className="search"><Search size={17} /><input aria-label="Search documents" placeholder="Search document title" value={search}
          onChange={(event) => setSearch(event.target.value)} /></label>
        <select aria-label="Document type filter" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">All types</option>{types.map((item) => <option key={item} value={item}>{titleCase(item)}</option>)}
        </select>
        <select aria-label="Scope filter" value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="">All scopes</option>{scopes.map((item) => <option key={item} value={item}>{item === 'all' ? 'All packages' : item}</option>)}
        </select>
        {admin && <select aria-label="Index status filter" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">All statuses</option>{['queued', 'processing', 'ready', 'failed'].map((item) =>
            <option key={item} value={item}>{titleCase(item)}</option>)}
        </select>}
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Document</th><th>Scope</th><th>Issued / effective</th><th>Index status</th><th>Actions</th></tr></thead>
        <tbody>
          {visible.map((item) => <tr key={item.id}>
            <td><div className="doc-name"><FileText size={18} /><div><strong>{item.title}</strong>
              <small>{titleCase(item.type)}{item.pageCount ? ` · ${item.pageCount} page${item.pageCount === 1 ? '' : 's'}` : ''}</small>
              {item.amendmentClauseIds.length > 0 && <small>Amends {item.amendmentClauseIds.join(', ')}
                {item.amendmentTargetDocumentId && ` · ${documents.find((doc) => doc.id === item.amendmentTargetDocumentId)?.title || 'Target document'}`}</small>}
            </div></div></td>
            <td>{item.scope.includes('all') ? 'All packages' : item.scope.join(', ')}</td>
            <td>{istDate(item.issueDate)}<small>{istDate(item.effectiveDate)}</small></td>
            <td><span className={`badge ${item.status}`}>{titleCase(item.status)}</span>
              {item.activeVersion && <small>Active v{item.activeVersion}</small>}{item.pendingVersion && <small>Pending v{item.pendingVersion}</small>}
              {item.failure && <small className="error-text">{item.failure}</small>}</td>
            <td><div className="row-actions">
              {item.activeVersionId && <Button variant="outline" size="sm" onClick={() => openPDF({
                documentId: item.id, versionId: item.activeVersionId!, title: item.activeMetadata?.title || item.title,
              })}>Open PDF</Button>}
              {admin && <Button variant="outline" size="sm" disabled={['queued', 'processing'].includes(item.status)}
                onClick={() => setForm({ doc: item })}>{item.status === 'failed' ? 'Retry with PDF' : 'Replace'}</Button>}
            </div></td>
          </tr>)}
          {!visible.length && <tr><td colSpan={5} className="table-empty">
            {loading ? 'Loading documents…' : 'No documents match the current filters.'}
          </td></tr>}
        </tbody>
      </table></div>
    </div>
  </section>;
}
