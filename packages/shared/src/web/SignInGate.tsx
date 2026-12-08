import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { BRAND, type Me, type Role } from '../index.ts';
import { api, ApiError, setApiApp } from './api.ts';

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
      .catch(() => setAuthConfig({ googleClientId: null, devLogin: false }));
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

  const signIn = useCallback(async (path: string, body: unknown) => {
    setError(null);
    try {
      setMe(await api<Me>(path, { body }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  if (me === undefined && !error) return <div className="page center">Loading…</div>;

  if (!me) {
    if (!authConfig && !error) return <div className="page center">Loading…</div>;
    const googleClientId = authConfig?.googleClientId;
    return (
      <div className="page center stack">
        {logo && <img src={logo} alt="" width={72} height={72} />}
        <div>
          <h1>{appName}</h1>
          <p className="muted">{BRAND.tagline}</p>
        </div>
        {googleClientId ? (
          <GoogleButton clientId={googleClientId} onCredential={(credential) => signIn('/auth/google', { credential })} />
        ) : (
          <p className="muted">Sign-in isn't set up yet. Please check back soon.</p>
        )}
        {authConfig?.devLogin && <DevLogin onSubmit={(email, name) => signIn('/auth/dev-login', { email, name })} />}
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  if (me.role !== role) {
    return (
      <div className="page center stack">
        <h1>{appName}</h1>
        <p>
          {me.email} is a {me.role} account and can't use this app.
        </p>
        <button onClick={logout}>Sign out</button>
      </div>
    );
  }

  return <SessionContext.Provider value={{ me, setMe, logout }}>{children}</SessionContext.Provider>;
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
