import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BRAND, type Me, type Role } from '../index.ts';
import { api, ApiError, setApiApp } from './api.ts';
import { LINKS } from './links.ts';

interface Session {
  me: Me;
  setMe: (me: Me) => void;
  logout: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SignInGate>');
  return session;
}

interface Props {
  role: Role;
  appName: string;
  /** URL of the app icon, e.g. `${import.meta.env.BASE_URL}icon-192.png`. */
  logo?: string;
  children: ReactNode;
}

/** From GET /api/auth/config. The server only offers dev login when DEV_LOGIN=1, which it refuses in production. */
interface AuthConfig {
  googleClientId: string | null;
  devLogin: boolean;
  /** False until the server can send emails: then "Forgot password?" and driver passwords are hidden. */
  passwordReset: boolean;
}

/** Renders children only for a signed-in user with the given role. */
export function SignInGate({ role, appName, logo, children }: Props) {
  setApiApp(role); // before any request below, so each app uses its own session
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AuthConfig>('/auth/config')
      .then(setAuthConfig)
      .catch(() => setAuthConfig({ googleClientId: null, devLogin: false, passwordReset: false }));
    api<Me>('/me')
      .then(setMe)
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) setMe(null);
        else setError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' });
    setMe(null);
  }, []);

  /** Resolves true on success; shows the error and resolves false otherwise. */
  const signIn = useCallback(async (path: string, body: unknown) => {
    setError(null);
    try {
      setMe(await api<Me>(path, { body }));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);

  const requestCode = useCallback(async (email: string) => {
    setError(null);
    try {
      await api('/auth/password/forgot', { body: { email } });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);

  if (me === undefined && !error) return <div className="page center">Loading…</div>;

  if (!me) {
    if (!authConfig && !error) return <div className="page center">Loading…</div>;
    const googleClientId = authConfig?.googleClientId;
    return (
      <main className="page center stack signin">
        {logo && <img src={logo} alt="" width={72} height={72} />}
        <div>
          <h1>{appName}</h1>
          <p className="muted">{BRAND.tagline}</p>
        </div>

        {role !== 'admin' && <RoleSwitch current={role} />}

        {googleClientId ? (
          <GoogleButton clientId={googleClientId} onCredential={(credential) => signIn('/auth/google', { credential })} />
        ) : (
          <p className="muted">Google sign-in isn't set up yet.</p>
        )}

        {/* Drivers can only use a password they set with an emailed code, so without email there's nothing to show them. */}
        {(role === 'customer' || (role === 'driver' && authConfig?.passwordReset)) && (
          <PasswordForm
            role={role}
            resetAvailable={!!authConfig?.passwordReset}
            onSubmit={signIn}
            onRequestCode={requestCode}
          />
        )}

        {role === 'driver' && (
          <p className="muted signin-note">
            Use the email you gave us when you applied. Not a driver yet? <a href={LINKS.applyToDrive}>Apply to drive</a>
          </p>
        )}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {authConfig?.devLogin && <DevLogin onSubmit={(email, name) => void signIn('/auth/dev-login', { email, name })} />}
      </main>
    );
  }

  if (me.role !== role) return <WrongAccount me={me} app={role} appName={appName} logo={logo} onSignOut={logout} />;

  return <SessionContext.Provider value={{ me, setMe, logout }}>{children}</SessionContext.Provider>;
}

/**
 * "Book a driver | I'm a driver" at the top of the customer and driver sign-in screens.
 * It moves between the two apps; it doesn't decide anyone's role. Drivers are approved by an admin.
 */
function RoleSwitch({ current }: { current: 'customer' | 'driver' }) {
  const options = [
    { role: 'customer', label: 'Book a driver', href: LINKS.customerApp },
    { role: 'driver', label: "I'm a driver", href: LINKS.driverApp },
  ] as const;
  return (
    <nav className="role-switch" aria-label="Who are you signing in as?">
      {options.map((o) => (
        <a key={o.role} href={o.href} aria-current={o.role === current ? 'page' : undefined}>
          {o.label}
        </a>
      ))}
    </nav>
  );
}

type PasswordMode = 'signin' | 'signup' | 'forgot' | 'reset';

/**
 * Email and password, with "Forgot password?" by emailed code.
 * Customers can create an account here; drivers can't (an admin adds them), so they set their first
 * password with the same emailed code, which also proves the email is theirs.
 */
function PasswordForm({
  role,
  resetAvailable,
  onSubmit,
  onRequestCode,
}: {
  role: 'customer' | 'driver';
  resetAvailable: boolean;
  onSubmit: (path: string, body: unknown) => Promise<boolean>;
  onRequestCode: (email: string) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<PasswordMode>('signin');
  const [email, setEmail] = useState(''); // kept across steps, so nobody types it twice
  const [busy, setBusy] = useState(false);
  const isCustomer = role === 'customer';

  const go = (next: PasswordMode) => setMode(next);

  const submit = async (form: HTMLFormElement) => {
    const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
    setBusy(true);
    if (mode === 'forgot') {
      if (await onRequestCode(email)) setMode('reset');
    } else if (mode === 'reset') {
      await onSubmit('/auth/password/reset', { email, code: data.code, password: data.password });
    } else {
      await onSubmit(mode === 'signup' ? '/auth/password/signup' : '/auth/password/signin', { ...data, email });
    }
    setBusy(false);
  };

  const emailField = (
    <label>
      Email
      <input name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
    </label>
  );
  const newPasswordField = (label: string) => (
    <label>
      {label}
      <input name="password" type="password" autoComplete="new-password" required minLength={8} />
      <span className="muted">At least 8 characters</span>
    </label>
  );
  const submitButton = (label: string) => (
    <button type="submit" disabled={busy}>
      {busy ? 'Please wait…' : label}
    </button>
  );
  const link = (label: string, next: PasswordMode) => (
    <button type="button" className="link" onClick={() => go(next)}>
      {label}
    </button>
  );

  let body: ReactNode;
  if (mode === 'forgot') {
    body = (
      <>
        <h2>{isCustomer ? 'Reset your password' : 'Set or reset your password'}</h2>
        <p className="muted">
          We'll email you a 6-digit code.{!isCustomer && ' Use the email you gave us when you applied.'}
        </p>
        {emailField}
        {submitButton('Email me a code')}
        <p className="muted">{link('Back to sign in', 'signin')}</p>
      </>
    );
  } else if (mode === 'reset') {
    body = (
      <>
        <h2>Check your email</h2>
        <p className="muted" role="status">
          If {email} has a Povaam account, we've sent it a 6-digit code. It works for 15 minutes.
        </p>
        <label>
          Code
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            title="The 6-digit code from the email"
          />
        </label>
        {newPasswordField('New password')}
        {submitButton('Set password and sign in')}
        <p className="muted">
          Didn't get it? Check spam, or {link('send a new code', 'forgot')}.
        </p>
      </>
    );
  } else {
    const signup = mode === 'signup';
    body = (
      <>
        <p className="or" aria-hidden="true">
          <span>or use your email</span>
        </p>
        {signup && (
          <label>
            Your name
            <input name="name" autoComplete="name" required maxLength={80} />
          </label>
        )}
        {emailField}
        {signup ? (
          newPasswordField('Password')
        ) : (
          <label>
            Password
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
        )}
        {submitButton(signup ? 'Create account' : 'Sign in')}
        {!signup &&
          (resetAvailable ? (
            <p className="muted">{link('Forgot password?', 'forgot')}</p>
          ) : (
            <p className="muted">Forgot your password? Sign in with Google using the same email, or contact us.</p>
          ))}
        {isCustomer ? (
          <p className="muted">
            {signup ? 'Already have an account?' : 'New to Povaam?'} {link(signup ? 'Sign in' : 'Create an account', signup ? 'signin' : 'signup')}
          </p>
        ) : (
          <p className="muted">First time using a password? {link('Set one with an emailed code', 'forgot')}</p>
        )}
      </>
    );
  }

  return (
    <form
      // A new form per step: otherwise React reuses the email box as the code box, still holding the email.
      key={mode}
      className="card stack password-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      {body}
    </form>
  );
}

/** Signed in, but with an account that isn't for this app. Says what to do next, in plain words. */
function WrongAccount({
  me,
  app,
  appName,
  logo,
  onSignOut,
}: {
  me: Me;
  app: Role;
  appName: string;
  logo?: string;
  onSignOut: () => Promise<void>;
}) {
  let title: string;
  let message: ReactNode;
  let next: { label: string; href: string } | null = null;

  if (app === 'driver' && me.role === 'customer') {
    title = "You're not a Povaam driver yet";
    message = (
      <>
        {me.email} isn't registered as a driver. Apply to drive and we'll call you. Once you're approved, sign in here
        with the Google account you gave us.
      </>
    );
    next = { label: 'Apply to drive', href: LINKS.applyToDrive };
  } else if (app === 'customer' && me.role === 'driver') {
    title = 'This is your driver account';
    message = <>To book a driver for your own car, sign in here with a different account.</>;
    next = { label: 'Open the driver app', href: LINKS.driverApp };
  } else if (me.role === 'admin') {
    title = 'This is an admin account';
    message = <>Sign in here with a {app} account, or go to Povaam Admin.</>;
    next = { label: 'Open Povaam Admin', href: LINKS.adminApp };
  } else {
    title = "This account can't open Povaam Admin";
    message = <>{me.email} doesn't have admin access.</>;
  }

  return (
    <main className="page center stack signin">
      {logo && <img src={logo} alt="" width={72} height={72} />}
      <div>
        <h1>{title}</h1>
        <p className="muted">{appName}</p>
      </div>
      <p>{message}</p>
      <div className="row">
        {next && (
          <a className="button-link" href={next.href}>
            {next.label}
          </a>
        )}
        <button className="secondary" onClick={() => void onSignOut()}>
          Use another account
        </button>
      </div>
    </main>
  );
}

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(options: { client_id: string; callback: (r: { credential: string }) => void }): void;
          renderButton(el: HTMLElement, options: Record<string, unknown>): void;
        };
      };
    };
  }
}

const GSI_SRC = 'https://accounts.google.com/gsi/client';

function GoogleButton({ clientId, onCredential }: { clientId: string; onCredential: (credential: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onCredential);
  callback.current = onCredential;

  useEffect(() => {
    const render = () => {
      if (!window.google || !ref.current) return;
      window.google.accounts.id.initialize({ client_id: clientId, callback: (r) => callback.current(r.credential) });
      window.google.accounts.id.renderButton(ref.current, { theme: 'outline', size: 'large', shape: 'pill' });
    };
    if (window.google) return render();
    let existing = document.querySelector<HTMLScriptElement>(`script[src="${GSI_SRC}"]`);
    if (!existing) {
      existing = document.createElement('script');
      existing.src = GSI_SRC;
      existing.async = true;
      document.head.appendChild(existing);
    }
    const script = existing;
    script.addEventListener('load', render);
    return () => script.removeEventListener('load', render);
  }, [clientId]);

  return <div ref={ref} />;
}

function DevLogin({ onSubmit }: { onSubmit: (email: string, name: string) => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  return (
    <form
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(email, name || email.split('@')[0] || email);
      }}
    >
      <strong>Dev login</strong>
      <span className="muted">Development only: signs in by email, no password.</span>
      <input type="email" required placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input placeholder="name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit">Sign in</button>
    </form>
  );
}
