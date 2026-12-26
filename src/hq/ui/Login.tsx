'use client';
import { useState } from 'react';
import { Btn, Field } from './kit';

export function Login({ setup, needsToken, problem }: { setup: boolean; needsToken: boolean; problem: string | null }) {
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  return (
    <main className="hq hq-login" dir="ltr" lang="en">
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        const v = Object.fromEntries(new FormData(e.currentTarget));
        try { const r = await fetch('/api/hq/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: setup ? 'setup' : 'login', ...v }) }); if (r.ok) { location.assign('/hq'); return; } setError((await r.json().catch(() => null))?.error ?? 'Something went wrong.'); } catch { setError('The server could not be reached.'); }
        setBusy(false);
      }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/youth-studio-mark.png" alt="YouthStudio" />
        <h1>{setup ? 'Create the owner account' : 'Sign in to the headquarters'}</h1>
        {problem ? <p className="hq-copy bad" role="alert">{problem}</p> : <>
          {setup && <><p className="hq-copy">This is the first account. It controls integrations, roles and approvals.</p><Field label="Your name"><input name="name" required maxLength={80} autoComplete="name" /></Field></>}
          <Field label="Email"><input name="email" type="email" required autoComplete="username" /></Field>
          <Field label="Password" hint={setup ? 'At least 10 characters' : undefined}><input name="password" type="password" required minLength={setup ? 10 : 1} autoComplete={setup ? 'new-password' : 'current-password'} /></Field>
          {setup && needsToken && <Field label="Setup token" hint="The value of HQ_SETUP_TOKEN on the server"><input name="setupToken" type="password" required autoComplete="off" /></Field>}
          {error && <p className="hq-copy bad" role="alert">{error}</p>}<Btn kind="main" disabled={busy}>{busy ? 'One moment…' : setup ? 'Create account' : 'Sign in'}</Btn></>}
      </form>
    </main>
  );
}
