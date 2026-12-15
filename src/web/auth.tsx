import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, advisorClient } from './api';

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: 'owner' | 'advisor' | 'admin';
  baseCurrency: string;
  totpEnabled: boolean;
}

interface AuthState {
  user: User | null;
  mfaPending: boolean;
  loading: boolean;
  refresh: () => Promise<void>;
  setUser: (u: User | null, mfaPending?: boolean) => void;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [mfaPending, setMfa] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const me = await api<{ status: string; user?: User }>('/auth/me');
      setUserState(me.user ?? null);
      setMfa(me.status === 'mfa_required');
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      setUserState(null);
      setMfa(false);
      await api('/auth/csrf');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setUser = (u: User | null, pending = false) => {
    setUserState(u);
    setMfa(pending);
  };

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' });
    advisorClient.set(null);
    setUser(null);
    await api('/auth/csrf');
  };

  return <Ctx.Provider value={{ user, mfaPending, loading, refresh, setUser, logout }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside provider');
  return v;
}
