import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { startAuthentication } from '@simplewebauthn/browser';
import { api, ApiError } from '../api';
import { useAuth, type User } from '../auth';
import { Logo } from '../icons';
import { Alert, Field } from '../ui';

type LoginResult = { status: 'ok'; user: User } | { status: 'mfa_required'; methods: string[] };

function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="auth-wrap">
      <aside className="auth-side">
        <div className="brand" style={{ padding: 0, color: 'inherit' }}>
          <Logo size={30} />
          <span>Vault</span>
        </div>
        <div>
          <h2>Every account, one ledger.</h2>
          <ul>
            <li>Net worth, allocation and returns across banks, brokerages and loans</li>
            <li>Time-weighted and money-weighted returns, checked against known values</li>
            <li>Two-step sign-in with an authenticator app or a passkey</li>
            <li>Account numbers encrypted with per-user keys</li>
          </ul>
        </div>
        <p className="small" style={{ opacity: 0.7 }}>Demo data in this build is synthetic. No real institutions or people.</p>
      </aside>
      <main className="auth-main">
        <div className="auth-card">{children}</div>
      </main>
    </div>
  );
}

function errMessage(e: unknown) {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.name === 'NotAllowedError') return 'The passkey request was cancelled or timed out.';
  return e instanceof Error ? e.message : 'Something went wrong';
}

export function LoginPage() {
  const { setUser } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const from = (loc.state as { from?: string } | null)?.from ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [methods, setMethods] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const done = (u: User) => {
    setUser(u);
    nav(u.role === 'admin' ? '/admin' : from, { replace: true });
  };

  async function onPassword(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<LoginResult>('/auth/login', { method: 'POST', body: { email, password } });
      if (r.status === 'ok') done(r.user);
      else {
        setMethods(r.methods);
        setMode(r.methods.includes('totp') ? 'totp' : 'recovery');
        setUser(null, true);
      }
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'totp' ? { code: code.replace(/\s/g, '') } : { recoveryCode: code };
      const r = await api<{ user: User }>('/auth/mfa', { method: 'POST', body });
      done(r.user);
    } catch (err) {
      setError(errMessage(err));
      if (err instanceof ApiError && err.status === 429) setMethods(null);
    } finally {
      setBusy(false);
    }
  }

  async function onPasskeyFactor() {
    setBusy(true);
    setError(null);
    try {
      const optionsJSON = await api<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/auth/mfa/passkey-options', { method: 'POST' });
      const passkey = await startAuthentication({ optionsJSON });
      const r = await api<{ user: User }>('/auth/mfa', { method: 'POST', body: { passkey } });
      done(r.user);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function onPasskeyLogin() {
    setBusy(true);
    setError(null);
    try {
      const optionsJSON = await api<Parameters<typeof startAuthentication>[0]['optionsJSON']>('/auth/passkeys/login/options', { method: 'POST' });
      const response = await startAuthentication({ optionsJSON });
      const r = await api<{ user: User }>('/auth/passkeys/login/verify', { method: 'POST', body: { response } });
      done(r.user);
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (methods) {
    return (
      <AuthShell>
        <h1>Two-step verification</h1>
        <p className="muted">Confirm it is you to finish signing in.</p>
        <Alert>{error}</Alert>
        {methods.includes('passkey') && (
          <>
            <button className="btn primary block" onClick={onPasskeyFactor} disabled={busy}>
              Use a passkey
            </button>
            <div className="row" style={{ margin: '16px 0', gap: 10 }}>
              <div className="divider" style={{ flex: 1 }} />
              <span className="small faint">or enter a code</span>
              <div className="divider" style={{ flex: 1 }} />
            </div>
          </>
        )}
        <form className="stack" onSubmit={onCode}>
          {mode === 'totp' ? (
            <Field label="6-digit code from your authenticator app">
              <input className="input code" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} maxLength={7} required />
            </Field>
          ) : (
            <Field label="Recovery code">
              <input className="input code" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} placeholder="xxxxx-xxxxx" required />
            </Field>
          )}
          <button className={`btn block ${methods.includes('passkey') ? '' : 'primary'}`} disabled={busy}>
            Verify
          </button>
        </form>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 16 }}>
          {methods.includes('totp') ? (
            <button className="btn ghost sm" onClick={() => setMode(mode === 'totp' ? 'recovery' : 'totp')}>
              {mode === 'totp' ? 'Use a recovery code' : 'Use the authenticator app'}
            </button>
          ) : (
            <span />
          )}
          <button className="btn ghost sm" onClick={() => setMethods(null)}>Back</button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <h1>Sign in</h1>
      <p className="muted">
        New here? <Link to="/register">Create an account</Link>
      </p>
      <Alert>{error}</Alert>
      <form className="stack" onSubmit={onPassword}>
        <Field label="Email">
          <input className="input" type="email" autoComplete="username webauthn" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password">
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Link className="small" to="/forgot-password">Forgot password?</Link>
        </div>
        <button className="btn primary block" disabled={busy}>Sign in</button>
      </form>
      <div className="row" style={{ margin: '18px 0', gap: 10 }}>
        <div className="divider" style={{ flex: 1 }} />
        <span className="small faint">or</span>
        <div className="divider" style={{ flex: 1 }} />
      </div>
      <button className="btn block" onClick={onPasskeyLogin} disabled={busy}>Sign in with a passkey</button>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { setUser } = useAuth();
  const nav = useNavigate();
  const [form, setForm] = useState({ displayName: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>('/auth/register', { method: 'POST', body: form });
      setUser(r.user);
      nav('/', { replace: true });
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthShell>
      <h1>Create your account</h1>
      <p className="muted">
        Already have one? <Link to="/login">Sign in</Link>
      </p>
      <Alert>{error}</Alert>
      <form className="stack" onSubmit={submit}>
        <Field label="Name">
          <input className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required maxLength={80} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" autoComplete="username" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
        </Field>
        <Field label="Password" hint="At least 12 characters. A passphrase works well.">
          <input className="input" type="password" autoComplete="new-password" minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
        </Field>
        <button className="btn primary block" disabled={busy}>Create account</button>
      </form>
    </AuthShell>
  );
}

export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/auth/password-reset/request', { method: 'POST', body: { email } });
      setSent(true);
    } catch (err) {
      setError(errMessage(err));
    }
  }
  return (
    <AuthShell>
      <h1>Reset your password</h1>
      {sent ? (
        <Alert kind="success">If an account exists for that email, a reset link is on its way. It expires in 30 minutes.</Alert>
      ) : (
        <form className="stack" onSubmit={submit}>
          <p className="muted">We will send a single-use link to your email.</p>
          <Alert>{error}</Alert>
          <Field label="Email">
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </Field>
          <button className="btn primary block">Send reset link</button>
        </form>
      )}
      <p className="small" style={{ marginTop: 16 }}>
        <Link to="/login">Back to sign in</Link>
      </p>
    </AuthShell>
  );
}

export function ResetPage() {
  const nav = useNavigate();
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/auth/password-reset/confirm', { method: 'POST', body: { token, password } });
      nav('/login', { replace: true });
    } catch (err) {
      setError(errMessage(err));
    }
  }
  return (
    <AuthShell>
      <h1>Choose a new password</h1>
      <p className="muted">All your other sessions will be signed out.</p>
      <Alert>{error}</Alert>
      <form className="stack" onSubmit={submit}>
        <Field label="New password" hint="At least 12 characters.">
          <input className="input" type="password" autoComplete="new-password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </Field>
        <button className="btn primary block">Set password</button>
      </form>
    </AuthShell>
  );
}
