'use client';
import { useEffect, useRef, useState } from 'react';
import { useHq } from './client';
import { Btn, Card, Empty } from './kit';

/** The questions an owner opens the day with. All of them are answered from the records, with or without an AI key. */
export const QUESTIONS = ['What did the team accomplish today?', 'What is new in the business?', 'Which tasks are delayed?', 'How many customer conversations are waiting?', 'What orders need attention?', 'Who is responsible for each task?', 'What requires my approval?', 'What should be the priority tomorrow?', 'وش أهم أولويات بكرة؟'];
interface Turn { role: 'user' | 'assistant'; text: string; source?: string }
// Kept while the headquarters is open, so walking to an office and back does not lose the conversation.
let kept: Turn[] = [];
// A question typed on the home screen. It is handed over here and never read from the address, so a link from outside can't ask anything.
let handed: string | null = null;
export const askNext = (q: string) => { handed = q.trim() || null; };

function useChat() {
  const { act } = useHq(), [log, setLog] = useState<Turn[]>(kept), [busy, setBusy] = useState(false), running = useRef(false);
  const ask = async (question: string) => {
    if (!question.trim() || running.current) return;
    running.current = true; setBusy(true);
    const history = kept.slice(-6).map(({ role, text }) => ({ role, text })), put = (t: Turn[]) => { kept = t; setLog(t); };
    put([...kept, { role: 'user', text: question.trim() }]);
    const r = await act<{ text: string; source: string }>('assistant.ask', { question: question.trim(), history });
    put([...kept, r ? { role: 'assistant', text: r.text, source: r.source } : { role: 'assistant', text: 'No answer arrived. Try again in a moment.' }]);
    running.current = false; setBusy(false);
  };
  return { log, busy, ask, clear: () => { kept = []; setLog([]); } };
}
type Chat = ReturnType<typeof useChat>;
const Log = ({ c }: { c: Chat }) => <>{c.log.map((m, i) => <div key={i} className={m.role === 'user' ? 'out' : 'in'}><p dir="auto">{m.text}</p>{m.source && <small>{m.source === 'ai' ? 'Written by AI from company records' : 'Read directly from company records'}</small>}</div>)}{c.busy && <div className="in"><p>Looking it up…</p></div>}</>;
const Chips = ({ c, max = QUESTIONS.length }: { c: Chat; max?: number }) => <div className="hq-chips">{QUESTIONS.slice(0, max).map((q) => <button type="button" key={q} dir="auto" disabled={c.busy} onClick={() => void c.ask(q)}>{q}</button>)}</div>;
function Ask({ c }: { c: Chat }) {
  const [q, setQ] = useState('');
  return <form className="hq-ask" onSubmit={(e) => { e.preventDefault(); void c.ask(q); setQ(''); }}><input dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask in English or Arabic" aria-label="Question" maxLength={600} enterKeyHint="send" /><Btn kind="main" icon="send" disabled={c.busy || !q.trim()} aria-label="Ask" /></form>;
}

/** In the meeting room. */
export function Assistant() {
  const { state, can } = useHq(), c = useChat();
  if (!can('reports.read')) return null;
  return <Card title="Ask about the company" aside={!state.aiReady && <span className="hq-copy dim">Direct answers only, no AI key</span>}>{c.log.length > 0 ? <div className="hq-thread chat" aria-live="polite"><Log c={c} /></div> : <Chips c={c} max={6} />}<Ask c={c} /></Card>;
}
/** Its own place: the whole screen on a phone, a panel beside the building on a computer. */
export function AssistantView() {
  const { state, can } = useHq(), c = useChat(), end = useRef<HTMLDivElement>(null);
  useEffect(() => { const q = handed; handed = null; if (q) void c.ask(q); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (c.log.length) end.current?.scrollIntoView({ block: 'end' }); }, [c.log.length, c.busy]);
  if (!can('reports.read')) return <Empty>Your role does not include the company assistant.</Empty>;
  return (
    <div className="hq-assistant">
      <div className="hq-thread chat" aria-live="polite">
        {!c.log.length && <div className="hello"><h3>Ask about {state.company.name}</h3><p className="hq-copy">Answers come from the synchronised records. When something is not connected or not recorded, the answer says so.{!state.aiReady && ' AI is not switched on, so questions outside this list can’t be answered yet.'}</p></div>}
        <Log c={c} /><div ref={end} />
      </div>
      <Chips c={c} /><Ask c={c} />
      {c.log.length > 0 && <button type="button" className="hq-link" onClick={c.clear}>Start over</button>}
    </div>
  );
}
