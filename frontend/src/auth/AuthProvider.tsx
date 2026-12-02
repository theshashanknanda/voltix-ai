import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { Auth0Provider, useAuth0 } from '@auth0/auth0-react';
import { AuthContext, type AuthContextValue } from './authContext';

const domain = import.meta.env.VITE_AUTH0_DOMAIN;
const clientId = import.meta.env.VITE_AUTH0_CLIENT_ID;
const audience = import.meta.env.VITE_AUTH0_AUDIENCE;

if (!domain || !clientId || !audience) {
  throw new Error('Set VITE_AUTH0_DOMAIN, VITE_AUTH0_CLIENT_ID and VITE_AUTH0_AUDIENCE in frontend/.env');
}

const authRedirect = () => `${window.location.origin}/auth`;

function AuthBridge({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, isLoading, error, loginWithRedirect, logout: auth0Logout, getAccessTokenSilently } = useAuth0();

  const logout = useCallback(() => {
    void auth0Logout({ logoutParams: { returnTo: authRedirect() } });
  }, [auth0Logout]);

  const apiFetch = useCallback(async (input: string, init?: RequestInit) => {
    let token: string | undefined;
    try {
      token = await getAccessTokenSilently();
    } catch (err) {
      logout();
      throw err;
    }
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(input, { ...init, headers });
    if (response.status === 401) logout();
    return response;
  }, [getAccessTokenSilently, logout]);

  const value: AuthContextValue = {
    email: user?.email ?? '',
    isAuthenticated,
    isLoading,
    error: error ? 'Sign-in was canceled or failed. Please try again.' : '',
    login: (connection, returnTo) => loginWithRedirect({
      authorizationParams: { connection, prompt: 'select_account' },
      appState: returnTo ? { returnTo } : undefined,
    }),
    logout,
    apiFetch,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // localStorage cache + refresh tokens keep the session across reloads when
  // browsers block the third-party cookies that silent iframe auth relies on.
  return (
    <Auth0Provider
      domain={domain}
      clientId={clientId}
      authorizationParams={{ redirect_uri: authRedirect(), audience, scope: 'openid profile email' }}
      cacheLocation="localstorage"
      useRefreshTokens
      useRefreshTokensFallback
      onRedirectCallback={appState => {
        // Same-origin paths only, so a crafted link cannot bounce users off-site after login.
        const target = appState?.returnTo && new URL(appState.returnTo, window.location.origin);
        if (target && target.origin === window.location.origin) window.location.replace(target.href);
        else window.history.replaceState({}, document.title, window.location.pathname);
      }}
    >
      <AuthBridge>{children}</AuthBridge>
    </Auth0Provider>
  );
}
