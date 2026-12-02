import { Link } from 'react-router-dom';
import { useAuth } from '../auth/authContext';
import Nav from '../components/Nav';

export default function NotFoundPage() {
  const { isAuthenticated } = useAuth();
  const nextPath = isAuthenticated ? '/dashboard' : '/';
  const nextLabel = isAuthenticated ? 'Go to dashboard' : 'Go to landing';

  return (
    <div className="page">
      <Nav />

      <main className="container">
        <section className="card">
          <h1>404</h1>
          <p className="muted">We could not find that page.</p>
          <Link className="btn btn-primary" to={nextPath}>{nextLabel}</Link>
        </section>
      </main>
    </div>
  );
}
