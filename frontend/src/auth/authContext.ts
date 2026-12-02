import { createContext, useContext } from 'react';

type Connection = 'google-oauth2' | 'github';

interface AuthContextValue {
  email: string;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string;
  login: (connection: Connection, returnTo?: string) => Promise<void>;
  logout: () => void;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export { AuthContext, useAuth };
export type { AuthContextValue, Connection };
