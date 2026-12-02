import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth, type Connection } from '../auth/authContext';

export default function AuthPage() {
  const { login, error } = useAuth();
  const [searchParams] = useSearchParams();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');

  const signIn = async (connection: Connection) => {
    setPending(true);
    setFailure('');
    try {
      const returnTo = searchParams.get('returnTo');
      await login(connection, returnTo?.startsWith('/') ? returnTo : undefined);
    } catch {
      setFailure('Could not open sign-in. Please try again.');
      setPending(false);
    }
  };

  return (
    <div className="page auth-page">
      <header className="nav">
        <div className="logo">
          <span className="logo-badge" />
          <Link to="/">Voltix AI</Link>
        </div>
        <div className="nav-actions">
          <Link className="btn btn-ghost" to="/">Landing</Link>
          <span className="eyebrow">Sign in</span>
        </div>
      </header>

      <main className="container auth-layout">
        <section className="card auth-left">
          <h1>Welcome back to Voltix</h1>
          <p>
            Securely access code insights, team workspaces, and historical analysis reports.
          </p>
          <div className="preview-image wide" aria-hidden="true" />
          <ul className="checklist">
            <li>Project-level role access</li>
            <li>Encrypted workspace sessions</li>
            <li>Sign in with Google or GitHub</li>
          </ul>
        </section>

        <section className="card auth-right">
          <div className="auth-form">
            <button className="btn btn-primary" type="button" disabled={pending} onClick={() => void signIn('google-oauth2')}>
              Continue with Google
            </button>
            <button className="btn btn-ghost" type="button" disabled={pending} onClick={() => void signIn('github')}>
              Continue with GitHub
            </button>
          </div>

          {(failure || error) && <div className="error-banner" role="alert">{failure || error}</div>}
          {pending && <p role="status">Opening secure sign-in...</p>}
          <p className="helper-text">Auth powered by Auth0.</p>
        </section>
      </main>
    </div>
  );
}
