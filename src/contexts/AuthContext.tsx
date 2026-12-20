import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '@/src/lib/supabase';
import {
  fetchUserProfile,
  signOut as authSignOut,
} from '@/src/services/authService';
import type { ProfileRow, UserRole } from '@/src/types';

export type ProfileLoadStatus = 'idle' | 'loading' | 'ready' | 'missing' | 'error';

interface AuthContextValue {
  isConfigured: boolean;
  loading: boolean;
  profileLoading: boolean;
  profileStatus: ProfileLoadStatus;
  session: Session | null;
  user: User | null;
  profile: ProfileRow | null;
  role: UserRole | null;
  authError: string | null;
  refreshProfile: () => Promise<ProfileRow | null>;
  syncSessionAndProfile: (nextSession: Session) => Promise<ProfileRow | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [profileStatus, setProfileStatus] = useState<ProfileLoadStatus>(
    isSupabaseConfigured ? 'loading' : 'idle'
  );
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Monotonic counter prevents stale profile fetches from overwriting newer auth state
  const activeRequestIdRef = useRef(0);
  const mountedRef = useRef(true);

  const loadProfileForUser = useCallback(
    async (currentUser: User | null): Promise<ProfileRow | null> => {
      const requestId = ++activeRequestIdRef.current;

      if (!currentUser) {
        if (mountedRef.current && requestId === activeRequestIdRef.current) {
          setProfile(null);
          setAuthError(null);
          setProfileStatus('idle');
        }
        return null;
      }

      if (mountedRef.current) {
        setProfileStatus('loading');
        setAuthError(null);
      }

      try {
        const fetched = await fetchUserProfile(currentUser.id);

        if (!mountedRef.current || requestId !== activeRequestIdRef.current) {
          return fetched;
        }

        if (!fetched) {
          setProfile(null);
          setAuthError(
            'Data profil untuk akun ini tidak ditemukan pada tabel public.profiles.'
          );
          setProfileStatus('missing');
          return null;
        }

        setProfile(fetched);
        setAuthError(null);
        setProfileStatus('ready');
        return fetched;
      } catch (err) {
        if (!mountedRef.current || requestId !== activeRequestIdRef.current) {
          return null;
        }
        setProfile(null);
        setAuthError(
          err instanceof Error ? err.message : 'Gagal memuat profil pengguna dari Supabase.'
        );
        setProfileStatus('error');
        return null;
      }
    },
    []
  );

  useEffect(() => {
    mountedRef.current = true;

    if (!supabase) {
      setLoading(false);
      setProfileStatus('idle');
      return () => {
        mountedRef.current = false;
      };
    }

    supabase.auth.getSession().then(async ({ data, error }) => {
      if (!mountedRef.current) return;
      if (error) {
        setSession(null);
        setProfile(null);
        setAuthError(error.message);
        setProfileStatus('error');
        setLoading(false);
        return;
      }
      setSession(data.session);
      await loadProfileForUser(data.session?.user ?? null);
      if (mountedRef.current) {
        setLoading(false);
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mountedRef.current) return;

      setSession(nextSession);

      if (event === 'SIGNED_OUT' || !nextSession) {
        activeRequestIdRef.current += 1;
        setProfile(null);
        setAuthError(null);
        setProfileStatus('idle');
        setLoading(false);
        return;
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED' ||
        event === 'INITIAL_SESSION'
      ) {
        // Set loading immediately so route guards wait for the refreshed role from DB
        setProfileStatus('loading');
        void loadProfileForUser(nextSession.user);
      }
    });

    return () => {
      mountedRef.current = false;
      subscription.unsubscribe();
    };
  }, [loadProfileForUser]);

  const refreshProfile = useCallback(async () => {
    const activeUser = session?.user ?? null;
    if (!activeUser && supabase) {
      const { data } = await supabase.auth.getSession();
      setSession(data.session);
      return loadProfileForUser(data.session?.user ?? null);
    }
    return loadProfileForUser(activeUser);
  }, [loadProfileForUser, session?.user]);

  const syncSessionAndProfile = useCallback(
    async (nextSession: Session): Promise<ProfileRow | null> => {
      setSession(nextSession);
      return loadProfileForUser(nextSession.user);
    },
    [loadProfileForUser]
  );

  const logout = useCallback(async () => {
    activeRequestIdRef.current += 1;
    await authSignOut();
    if (mountedRef.current) {
      setSession(null);
      setProfile(null);
      setAuthError(null);
      setProfileStatus('idle');
    }
  }, []);

  const profileLoading = Boolean(session?.user) && profileStatus === 'loading';

  const value = useMemo<AuthContextValue>(
    () => ({
      isConfigured: isSupabaseConfigured,
      loading,
      profileLoading,
      profileStatus,
      session,
      user: session?.user ?? null,
      profile,
      role: profile?.role ?? null,
      authError,
      refreshProfile,
      syncSessionAndProfile,
      logout,
    }),
    [
      loading,
      profileLoading,
      profileStatus,
      session,
      profile,
      authError,
      refreshProfile,
      syncSessionAndProfile,
      logout,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth harus digunakan di dalam AuthProvider.');
  }
  return ctx;
}
