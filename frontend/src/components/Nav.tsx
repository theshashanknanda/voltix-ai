import { Link, NavLink } from 'react-router-dom';
import { useAuth } from '../auth/authContext';

export default function Nav() {
  const { isAuthenticated, isLoading, email, logout } = useAuth();
  return (
    <header className="nav">
      <Link className="logo" to={isAuthenticated ? '/dashboard' : '/'}>
        <span className="logo-badge" />
        Voltix AI
      </Link>
      {!isLoading && (
        <nav className="nav-actions">
          {isAuthenticated ? (
            <>
              <NavLink className="btn btn-sm" to="/dashboard">Dashboard</NavLink>
              <NavLink className="btn btn-sm" to="/billing">Billing</NavLink>
              {email && <span className="pill">{email}</span>}
              <button className="btn btn-sm" type="button" onClick={logout}>Log out</button>
            </>
          ) : (
            <NavLink className="btn btn-sm" to="/auth">Sign in</NavLink>
          )}
        </nav>
      )}
    </header>
  );
}
