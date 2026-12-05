import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from './components/ui/button';
import { ArrowUp, BookOpenText, FileText, MessageSquareText, Plus, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api, chat, errorText, istDate, post, type Claim, type Session, type Source, type Turn } from './api';
import type { PdfTarget } from './pdf-viewer';

const examples = [
  ['Apply a circular', 'What is the current minimum DBM density acceptance threshold?'],
  ['Read a table', 'What is the field density test frequency for WMM?'],
  ['Search a scan', 'What is the flood gauge inspection interval during monsoon alert?'],
];
function Chips({ sources, open }: { sources: Source[]; open: (source: Source) => void }) {
  return <div className="chips">
    {sources.map((source) => <button type="button" className="chip" key={source.chunkId} onClick={() => open(source)}>
      <FileText size={13} /> {source.title} · p. {source.page}
    </button>)}
  </div>;
}
function Feedback({ messageId }: { messageId: string }) {
  const [rating, setRating] = useState<'up' | 'down'>();
  const [comment, setComment] = useState('');
  const [feedbackStatus, setFeedbackStatus] = useState('');
  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('/api/feedback', post({ messageId, rating, comment }));
      setRating(undefined);
      setFeedbackStatus('Feedback saved.');
    } catch (error) { setFeedbackStatus(errorText(error)); }
  };
  return <div className="feedback">
    <button className="icon-button" aria-label="Thumbs up" aria-pressed={rating === 'up'} onClick={() => setRating('up')}><ThumbsUp size={15} /></button>
    <button className="icon-button" aria-label="Thumbs down" aria-pressed={rating === 'down'} onClick={() => setRating('down')}><ThumbsDown size={15} /></button>
    {feedbackStatus && <small role="status">{feedbackStatus}</small>}
    {rating && <form onSubmit={save} className="feedback-form">
      <input aria-label="Optional feedback comment" placeholder="Optional feedback comment" maxLength={1000}
        value={comment} onChange={(event) => setComment(event.target.value)} />
      <Button size="sm" type="submit">Save feedback</Button>
    </form>}
  </div>;
}
function TurnCard({ turn, open }: { turn: Turn; open: (source: Source) => void }) {
  if (turn.status === 'stale') return <div className="notice">{turn.text}</div>;
  return <article className="turn">
    <div className="question">{turn.question}</div>
    <div className="response"><div className="response-icon"><BookOpenText size={19} /></div><div className="response-content">
      <h3>DocGenie {turn.status !== 'greeting' && <small>{turn.status === 'abstained' ? 'Insufficient evidence' : 'Cited answer'}</small>}</h3>
      {turn.claims.length ? turn.claims.map((claim, index) => <div className="claim" key={index}>
        <p>{claim.text}</p><Chips sources={claim.sources} open={open} />
      </div>) : <p>{turn.text}</p>}
      {turn.closest.length > 0 && <div className="closest"><strong>Closest passages</strong>
        {turn.closest.map((source) => <div className="closest-row" key={source.chunkId}>
          <Chips sources={[source]} open={open} /><small>{source.excerpt}</small>
        </div>)}
      </div>}
      <Feedback messageId={turn.id} />
    </div></div>
  </article>;
}

export default function Workspace({ openPDF, demo }: { openPDF: (target: PdfTarget) => void; demo: boolean }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState('');
  const selected = useRef('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState('');
  const [pendingClaims, setPendingClaims] = useState<Claim[]>([]);
  const [error, setError] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const historyController = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const initial = new AbortController();
    api<Session[]>('/api/chat/sessions', { signal: initial.signal }).then(setSessions).catch((reason) => {
      if (!initial.signal.aborted) setError(errorText(reason));
    });
    return () => { initial.abort(); controller.current?.abort(); historyController.current?.abort(); };
  }, []);
  useEffect(() => {
    if (turns.length || pendingQuestion) end.current?.scrollIntoView({ block: 'nearest', behavior: pendingQuestion ? 'instant' : 'smooth' });
  }, [turns, pendingQuestion, pendingClaims]);

  const showSource = (source: Source) => openPDF({
    documentId: source.documentId, versionId: source.versionId, title: source.title, source,
  });
  async function select(id: string) {
    if (pendingQuestion) return;
    selected.current = id;
    setSessionId(id);
    setTurns([]);
    setError('');
    setDraft('');
    historyController.current?.abort();
    setLoadingHistory(Boolean(id));
    if (!id) { input.current?.focus(); return; }
    const request = new AbortController();
    historyController.current = request;
    try {
      setTurns(await api<Turn[]>(`/api/chat/sessions/${id}/messages`, { signal: request.signal }));
    } catch (reason) {
      if (!request.signal.aborted) setError(errorText(reason));
    } finally {
      if (!request.signal.aborted) setLoadingHistory(false);
    }
  }
  async function ask(event: FormEvent) {
    event.preventDefault();
    const question = draft.trim();
    if (question.length < 2 || pendingQuestion || controller.current || loadingHistory) return;
    const request = new AbortController();
    controller.current = request;
    setError('');
    setDraft('');
    setPendingQuestion(question);
    setPendingClaims([]);
    try {
      let id = selected.current;
      if (!id) {
        const session = await api<Session>('/api/chat/sessions', {
          ...post({ title: question.slice(0, 75) }), signal: request.signal,
        });
        id = session.id;
        selected.current = id;
        setSessionId(id);
        setSessions((current) => [session, ...current]);
      }
      const turn = await chat(id, question, request.signal, (claim) => setPendingClaims((current) => [...current, claim]));
      setTurns((current) => [...current, turn]);
    } catch (reason) {
      if (!request.signal.aborted) { setError(errorText(reason)); setDraft(question); }
    } finally {
      if (controller.current === request) controller.current = null;
      setPendingQuestion('');
      setPendingClaims([]);
    }
  }

  return <div className="workspace">
    <section className="history" aria-label="Chat sessions">
      <Button variant="outline" className="new-chat" onClick={() => void select('')} disabled={Boolean(pendingQuestion)}>
        <Plus size={17} /> New conversation
      </Button>
      <h2>Recent conversations</h2>
      {sessions.length === 0 && <p className="muted small-text">Your conversations will appear here.</p>}
      {sessions.map((session) => <button key={session.id} className={`session ${sessionId === session.id ? 'selected' : ''}`}
        disabled={Boolean(pendingQuestion)} onClick={() => void select(session.id)}>
        <MessageSquareText size={15} /><span>{session.title}<small>{istDate(session.updatedAt)}</small></span>
      </button>)}
    </section>
    <section className="conversation" aria-label="Conversation">
      <div className="convo-scroll">
        {loadingHistory && <p className="muted status-line">Loading conversation…</p>}
        {!turns.length && !pendingQuestion && !loadingHistory && <div className="intro">
          <div className="intro-icon"><BookOpenText size={26} /></div>
          <h1>Ask your project documents</h1>
          <p>Find current rules, test frequencies, and decisions. Open the cited page to check the evidence.</p>
          {demo && <div className="suggestions">{examples.map(([label, question]) =>
            <button type="button" key={label} onClick={() => { setDraft(question); input.current?.focus(); }}>
              <strong>{label}</strong><span>{question}</span>
            </button>)}</div>}
        </div>}
        {turns.map((turn) => <TurnCard key={turn.id} turn={turn} open={showSource} />)}
        {pendingQuestion && <div className="turn" aria-live="polite">
          <div className="question">{pendingQuestion}</div>
          <div className="response"><div className="response-icon"><BookOpenText size={19} /></div>
            <div className="response-content">
              <h3>DocGenie</h3>
              {!pendingClaims.length && <span className="muted loading">Preparing response…</span>}
              {pendingClaims.map((claim, index) => <p key={index}>{claim.text}</p>)}
            </div>
          </div>
        </div>}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={ask}>
        {error && <div className="notice danger" role="alert">{error}</div>}
        <div className="input-wrap">
          <textarea ref={input} aria-label="Ask a question" placeholder="Ask a question about your project documents…"
            value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} maxLength={1200}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault(); event.currentTarget.form?.requestSubmit();
              }
            }} />
          <button className="send" type="submit" aria-label="Send question" disabled={draft.trim().length < 2 || Boolean(pendingQuestion) || loadingHistory}>
            <ArrowUp size={19} />
          </button>
        </div>
        <p>Enter to send · Shift + Enter for a new line</p>
      </form>
    </section>
  </div>;
}
