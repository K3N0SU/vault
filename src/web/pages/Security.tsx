import { useState, type FormEvent, type ReactNode } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import { api } from '../api';
import { useAuth } from '../auth';
import { useApi } from '../hooks';
import { dateTime } from '../format';
import { Alert, Card, Field, Loading, PageHead } from '../ui';

type Msg = { kind: 'error' | 'success'; text: string } | null;

function errText(e: unknown) {
  if (e instanceof Error && e.name === 'NotAllowedError') return 'The passkey request was cancelled or timed out.';
  return (e as Error).message;
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Alert kind="warn">Save these recovery codes somewhere safe. Each works once. They will not be shown again.</Alert>
      <div className="codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
      <div className="row">
        <button className="btn sm" onClick={() => navigator.clipboard.writeText(codes.join('\n'))}>Copy</button>
        <button className="btn sm primary" onClick={onDone}>I have saved them</button>
      </div>
    </div>
  );
}

function TwoStep() {
  const { user, refresh } = useAuth();
  const status = useApi<{ total: number; remaining: number }>('/auth/recovery-codes/status');
  const [step, setStep] = useState<'idle' | 'password' | 'scan' | 'codes' | 'disable'>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [msg, setMsg] = useState<Msg>(null);

  async function start(e: FormEvent) {
    e.preventDefault();
    try {
      setSetup(await api('/auth/totp/setup', { method: 'POST', body: { password } }));
      setStep('scan');
      setMsg(null);
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  async function enable(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ recoveryCodes: string[] }>('/auth/totp/enable', { method: 'POST', body: { code: code.replace(/\s/g, '') } });
      setCodes(r.recoveryCodes);
      setStep('codes');
      setMsg(null);
      await refresh();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  async function disable(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/auth/totp/disable', { method: 'POST', body: { password, code } });
      setStep('idle');
      setMsg({ kind: 'success', text: 'Authenticator app removed.' });
      await refresh();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  async function regenerate() {
    const pw = prompt('Confirm your password to create new recovery codes. The old ones stop working.');
    if (!pw) return;
    try {
      const r = await api<{ recoveryCodes: string[] }>('/auth/recovery-codes/regenerate', { method: 'POST', body: { password: pw } });
      setCodes(r.recoveryCodes);
      setStep('codes');
      status.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  const reset = () => {
    setStep('idle');
    setPassword('');
    setCode('');
    setSetup(null);
    status.reload();
  };

  return (
    <Card
      title="Authenticator app"
      subtitle="Time-based one-time codes (RFC 6238), 30-second steps. Works with any standard authenticator app."
      action={user?.totpEnabled ? <span className="badge ok">On</span> : <span className="badge">Off</span>}
    >
      <Alert kind={msg?.kind}>{msg?.text}</Alert>
      {step === 'idle' && (
        <div className="row wrap" style={{ justifyContent: 'space-between' }}>
          <span className="small muted">
            {user?.totpEnabled
              ? status.data ? `${status.data.remaining} of ${status.data.total} recovery codes left.` : ''
              : 'Adds a second step after your password.'}
          </span>
          <div className="row">
            {user?.totpEnabled ? (
              <>
                <button className="btn sm" onClick={regenerate}>New recovery codes</button>
                <button className="btn sm ghost" onClick={() => setStep('disable')}>Turn off</button>
              </>
            ) : (
              <button className="btn primary" onClick={() => setStep('password')}>Set up</button>
            )}
          </div>
        </div>
      )}
      {step === 'password' && (
        <form className="stack" onSubmit={start}>
          <Field label="Confirm your password">
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          </Field>
          <div className="row"><button className="btn primary">Continue</button><button type="button" className="btn ghost" onClick={reset}>Cancel</button></div>
        </form>
      )}
      {step === 'scan' && setup && (
        <form className="stack" onSubmit={enable} style={{ gap: 18 }}>
          <div className="steps">
            <div className="step"><span className="step-num">1</span><span className="small">Scan the code with your authenticator app.</span></div>
            <div className="step"><span className="step-num">2</span><span className="small">Enter the 6-digit code it shows.</span></div>
          </div>
          <div className="secret-box">
            <img className="qr" src={setup.qrDataUrl} alt="QR code for the authenticator app" width={200} height={200} />
            <div className="stack" style={{ gap: 10, minWidth: 220, flex: 1 }}>
              <div>
                <div className="small muted">Can't scan? Enter this key:</div>
                <div className="share-url" style={{ marginTop: 4 }}>{setup.secret.match(/.{1,4}/g)!.join(' ')}</div>
              </div>
              <Field label="Code from the app">
                <input className="input code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
              </Field>
              <div className="row"><button className="btn primary">Turn on</button><button type="button" className="btn ghost" onClick={reset}>Cancel</button></div>
            </div>
          </div>
        </form>
      )}
      {step === 'codes' && <RecoveryCodes codes={codes} onDone={reset} />}
      {step === 'disable' && (
        <form className="grid g-3" onSubmit={disable}>
          <Field label="Password"><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <Field label="Current code"><input className="input code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
          <div className="row" style={{ alignItems: 'flex-end' }}><button className="btn danger">Turn off</button><button type="button" className="btn ghost" onClick={reset}>Cancel</button></div>
        </form>
      )}
    </Card>
  );
}

function Passkeys() {
  const list = useApi<{ id: string; name: string; createdAt: number; lastUsedAt: number | null }[]>('/auth/passkeys');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const supported = typeof window !== 'undefined' && 'PublicKeyCredential' in window;

  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      const optionsJSON = await api<Parameters<typeof startRegistration>[0]['optionsJSON']>('/auth/passkeys/register/options', { method: 'POST', body: { password } });
      const response = await startRegistration({ optionsJSON });
      const r = await api<{ recoveryCodes: string[] | null }>('/auth/passkeys/register/verify', { method: 'POST', body: { name: name || 'Passkey', response } });
      setAdding(false);
      setPassword('');
      setName('');
      if (r.recoveryCodes) setCodes(r.recoveryCodes);
      setMsg({ kind: 'success', text: 'Passkey added. You can now sign in with it, and it is offered as a second step after your password.' });
      list.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  async function remove(id: string) {
    const pw = prompt('Confirm your password to remove this passkey.');
    if (!pw) return;
    try {
      await api(`/auth/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE', body: { password: pw } });
      list.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  return (
    <Card
      title="Passkeys"
      subtitle="Sign in with your device's screen lock or a security key. A passkey cannot be phished and never leaves your device."
      action={!adding && supported ? <button className="btn sm primary" onClick={() => setAdding(true)}>Add passkey</button> : undefined}
      flush
    >
      <div style={{ padding: msg || adding || codes ? '14px 18px' : 0 }}>
        <Alert kind={msg?.kind}>{msg?.text}</Alert>
        {codes && <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />}
        {adding && (
          <form className="grid g-3" onSubmit={add}>
            <Field label="Name"><input className="input" placeholder="Work laptop" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></Field>
            <Field label="Confirm password"><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
            <div className="row" style={{ alignItems: 'flex-end' }}><button className="btn primary">Continue</button><button type="button" className="btn ghost" onClick={() => setAdding(false)}>Cancel</button></div>
          </form>
        )}
      </div>
      {!list.data ? null : list.data.length === 0 ? (
        <div className="empty small">{supported ? 'No passkeys yet.' : 'This browser does not support passkeys.'}</div>
      ) : (
        <div className="list">
          {list.data.map((p) => (
            <div className="list-item" key={p.id}>
              <div><div className="cell-main">{p.name}</div><div className="cell-sub">Added {dateTime(p.createdAt)}{p.lastUsedAt ? ` · last used ${dateTime(p.lastUsedAt)}` : ''}</div></div>
              <button className="btn sm ghost" onClick={() => remove(p.id)}>Remove</button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Password() {
  const [f, setF] = useState({ currentPassword: '', newPassword: '' });
  const [msg, setMsg] = useState<Msg>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/auth/password/change', { method: 'POST', body: f });
      setF({ currentPassword: '', newPassword: '' });
      setMsg({ kind: 'success', text: 'Password changed. Other sessions were signed out.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  return (
    <Card title="Password" subtitle="Stored as an Argon2id hash. Changing it signs out every other session.">
      <Alert kind={msg?.kind}>{msg?.text}</Alert>
      <form className="stack" onSubmit={submit}>
        <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} required /></Field>
        <Field label="New password" hint="At least 12 characters."><input className="input" type="password" autoComplete="new-password" minLength={12} value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} required /></Field>
        <div><button className="btn">Change password</button></div>
      </form>
    </Card>
  );
}

function Sessions() {
  const { data, reload } = useApi<{ id: string; current: boolean; createdAt: number; lastSeenAt: number; ip: string | null; userAgent: string | null }[]>('/auth/sessions');
  const browser = (ua: string | null) => {
    if (!ua) return 'Unknown device';
    const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.slice(0, 40);
    const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : '';
    return os ? `${b} on ${os}` : b;
  };
  return (
    <Card title="Active sessions" subtitle="Sessions end after 30 minutes idle or 12 hours in total." flush>
      {!data ? <Loading height={120} /> : (
        <div className="list">
          {data.map((s) => (
            <div className="list-item" key={s.id}>
              <div>
                <div className="cell-main">{browser(s.userAgent)} {s.current && <span className="badge ok">This device</span>}</div>
                <div className="cell-sub">{s.ip ?? ''} · signed in {dateTime(s.createdAt)} · active {dateTime(s.lastSeenAt)}</div>
              </div>
              {!s.current && <button className="btn sm ghost" onClick={async () => { await api(`/auth/sessions/${s.id}`, { method: 'DELETE' }); reload(); }}>Sign out</button>}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function AdvisorAccess() {
  const { data, reload } = useApi<{ id: string; email: string; displayName: string }[]>('/sharing');
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  async function grant(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/sharing', { method: 'POST', body: { email } });
      setEmail('');
      setMsg(null);
      reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  return (
    <Card title="Advisor access" subtitle="Advisors with their own Vault login can read, but never change, your data. They never see full account numbers." flush>
      <div style={{ padding: '14px 18px' }}>
        <Alert kind={msg?.kind}>{msg?.text}</Alert>
        <form className="row" onSubmit={grant}>
          <input className="input grow" type="email" placeholder="advisor@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Advisor email" />
          <button className="btn">Grant</button>
        </form>
      </div>
      <div className="list">
        {data?.map((a) => (
          <div className="list-item" key={a.id}>
            <div><div className="cell-main">{a.displayName}</div><div className="cell-sub">{a.email}</div></div>
            <button className="btn sm ghost" onClick={async () => { await api(`/sharing/${a.id}`, { method: 'DELETE' }); reload(); }}>Revoke</button>
          </div>
        ))}
      </div>
    </Card>
  );
}

function ShareLinks() {
  const { data, reload } = useApi<{ id: string; label: string; createdAt: number; expiresAt: number; status: string; useCount: number; lastUsedAt: number | null }[]>('/share-links');
  const [label, setLabel] = useState('');
  const [days, setDays] = useState('7');
  const [created, setCreated] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ path: string }>('/share-links', { method: 'POST', body: { label, days: Number(days) } });
      setCreated(`${window.location.origin}${r.path}`);
      setLabel('');
      reload();
    } catch (err) {
      setMsg({ kind: 'error', text: errText(err) });
    }
  }
  return (
    <Card title="Read-only share links" subtitle="A link shows net worth, allocation, balances and returns. No transactions, institutions or account numbers. It expires on its own." flush>
      <div style={{ padding: '14px 18px' }} className="stack">
        <Alert kind={msg?.kind}>{msg?.text}</Alert>
        {created && (
          <div className="stack" style={{ gap: 8 }}>
            <Alert kind="success">Link created. Copy it now; it is not stored and cannot be shown again.</Alert>
            <div className="share-url">{created}</div>
            <div className="row"><button className="btn sm" onClick={() => navigator.clipboard.writeText(created)}>Copy link</button><button className="btn sm ghost" onClick={() => setCreated(null)}>Done</button></div>
          </div>
        )}
        <form className="row wrap" onSubmit={create}>
          <input className="input grow" placeholder="Who is it for?" value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={80} aria-label="Label" />
          <select className="input" style={{ width: 130 }} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Expires after">
            {['1', '7', '14', '30'].map((d) => <option key={d} value={d}>{d} day{d === '1' ? '' : 's'}</option>)}
          </select>
          <button className="btn">Create link</button>
        </form>
      </div>
      <div className="list">
        {data?.map((l) => (
          <div className="list-item" key={l.id}>
            <div>
              <div className="cell-main">{l.label} <span className={`badge ${l.status === 'active' ? 'ok' : ''}`}>{l.status}</span></div>
              <div className="cell-sub">Expires {dateTime(l.expiresAt)} · opened {l.useCount} time{l.useCount === 1 ? '' : 's'}</div>
            </div>
            {l.status === 'active' && <button className="btn sm ghost" onClick={async () => { await api(`/share-links/${l.id}`, { method: 'DELETE' }); reload(); }}>Revoke</button>}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Activity() {
  const { data } = useApi<{ id: number; event: string; ip: string | null; createdAt: number; userAgent: string | null }[]>('/auth/audit');
  const label: Record<string, string> = {
    'auth.login.success': 'Signed in',
    'auth.login.failure': 'Failed sign-in',
    'auth.mfa.success': 'Two-step check passed',
    'auth.mfa.failure': 'Two-step check failed',
    'auth.totp.enabled': 'Authenticator app turned on',
    'auth.totp.disabled': 'Authenticator app turned off',
    'auth.passkey.registered': 'Passkey added',
    'auth.passkey.success': 'Signed in with passkey',
    'auth.password.change': 'Password changed',
    'account.number.revealed': 'Account number viewed',
    'share.created': 'Share link created',
    'share.viewed': 'Share link opened',
    'export.downloaded': 'Export downloaded',
    'import.committed': 'File imported',
    'bank.linked': 'Bank connected',
    'bank.synced': 'Bank synced',
  };
  return (
    <Card title="Recent security activity" flush>
      {!data ? <Loading height={120} /> : (
        <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
          <table className="table">
            <tbody>
              {data.slice(0, 40).map((a) => (
                <tr key={a.id}>
                  <td className="small">{label[a.event] ?? a.event}</td>
                  <td className="small muted mono">{a.ip ?? ''}</td>
                  <td className="r small muted" style={{ whiteSpace: 'nowrap' }}>{dateTime(a.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Section({ children }: { children: ReactNode }) {
  return <div className="stack" style={{ gap: 16 }}>{children}</div>;
}

export default function Security() {
  const { user } = useAuth();
  const owner = user?.role === 'owner';
  return (
    <>
      <PageHead title="Security" subtitle={`Signed in as ${user?.email}`} />
      <div className="grid g-2">
        <Section>
          <TwoStep />
          <Passkeys />
          <Password />
        </Section>
        <Section>
          <Sessions />
          {owner && <ShareLinks />}
          {owner && <AdvisorAccess />}
          <Activity />
        </Section>
      </div>
    </>
  );
}
