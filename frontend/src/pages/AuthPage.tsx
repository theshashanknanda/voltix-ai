import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth, type Connection } from '../auth/authContext';
import Nav from '../components/Nav';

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
    <div className="page">
      <Nav />

      <main className="container auth-layout">
        <section className="card auth-form">
          <h1>Sign in to Voltix</h1>
          <p className="muted">Your saved projects, analyses and chat history are tied to your account.</p>
          <button className="btn" type="button" disabled={pending} onClick={() => void signIn('google-oauth2')}>
            Continue with Google
          </button>
          <button className="btn" type="button" disabled={pending} onClick={() => void signIn('github')}>
            Continue with GitHub
          </button>
          {(failure || error) && <div className="error-banner" role="alert">{failure || error}</div>}
          {pending && <p role="status">Opening secure sign-in...</p>}
          <p className="helper-text">Sign-in is handled by Auth0.</p>
        </section>
      </main>
    </div>
  );
}
