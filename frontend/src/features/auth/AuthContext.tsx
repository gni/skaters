import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useCapabilities } from '@/shared/api/CapabilitiesContext';
import { infiniteQueryOptions, queryOptions, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey, clearAccountState } from '@/shared/api/accountQueries';
import * as authApi from './api';
import * as sessionApi from '@/shared/api/client';
import { getFriendsPage } from '@/features/friends';
import { getViewers } from '@/features/location';
import { getConnectivityHint, isNativePlatformRuntime, publishAuthTransition, subscribeToForegroundRecovery } from '@/shared/platform';
import { eraseAccountRideDraft } from '@/features/rides';
import { eraseAccountPreferences, showAccountDeletionNotice } from '@/shared/privacy/accountDeletion';
import { clearFirstRunSetup } from '@/shared/privacy/firstRunSetup';
import type { FriendsResponse, LocationShare, User } from '@/shared/api/contracts';

interface AuthContextData {
  user: User | null;
  sessionEpoch: number | null;
  friendsData: FriendsResponse | null;
  friendsLoading: boolean;
  hasMoreFriends: boolean;
  friendsMoreStatus: 'idle' | 'loading' | 'error';
  loadMoreFriends: () => Promise<void>;
  viewers: LocationShare[];
  viewersUnavailable: boolean;
  viewersLoading: boolean;
  isLoading: boolean;
  sessionCheckFailed: boolean;
  sessionRecovering: boolean;
  sessionRecoveryFailed: boolean;
  retrySessionCheck: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, isYouth: boolean, acceptedTermsVersion: '1') => Promise<void>;
  signOut: (allDevices?: boolean) => Promise<void>;
  deleteAccount: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextData | undefined>(undefined);
const EMPTY_VIEWERS: LocationShare[] = [];

function friendsOptions(accountId: number) {
  return infiniteQueryOptions({
    queryKey: accountQueryKey(accountId, 'friends', 'list'),
    queryFn: ({ pageParam, signal }) => getFriendsPage(accountId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextAfter ?? undefined,
    staleTime: 0,
    gcTime: 30_000,
    retry: false,
    networkMode: 'always',
  });
}

function viewersOptions(accountId: number) {
  return queryOptions({
    queryKey: accountQueryKey(accountId, 'location', 'viewers'),
    queryFn: ({ signal }) => getViewers(accountId, signal),
    staleTime: 0,
    gcTime: 30_000,
    retry: false,
    networkMode: 'always',
  });
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const liveLocationEnabled = useCapabilities()?.live_location === true;
  const liveLocationEnabledRef = useRef(liveLocationEnabled);
  useLayoutEffect(() => {
    liveLocationEnabledRef.current = liveLocationEnabled;
  }, [liveLocationEnabled]);
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [sessionEpoch, setSessionEpoch] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [socialRefreshing, setSocialRefreshing] = useState(false);
  const [sessionCheckFailed, setSessionCheckFailed] = useState(false);
  const [sessionRecovering, setSessionRecovering] = useState(false);
  const [sessionRecoveryFailed, setSessionRecoveryFailed] = useState(false);
  const foregroundRecoveryRunning = useRef(false);
  const refreshGeneration = useRef(0);
  const currentAccount = useRef<number | null>(null);
  const currentSessionEpoch = useRef<number | null>(null);
  const refreshing = useRef(false);
  const credentialOperations = useRef(0);
  const recoveryTicket = useRef<{ refresh: number; session: number } | null>(null);
  const remoteCheckPending = useRef(false);
  const runRemoteCheck = useRef<() => void>(() => undefined);

  const runCredentialOperation = useCallback(async (operation: () => Promise<void>) => {
    if (credentialOperations.current !== 0) throw new Error('Another credential operation is in progress');
    credentialOperations.current++;
    recoveryTicket.current = null;
    try {
      await operation();
    } finally {
      credentialOperations.current--;
      runRemoteCheck.current();
    }
  }, []);

  // Session bootstrap explicitly populates these queries. Do not fetch using
  // an account key until the authenticated session has been established.
  const friendsQuery = useInfiniteQuery({ ...friendsOptions(user?.id ?? 0), enabled: false });
  const viewersQuery = useQuery({ ...viewersOptions(user?.id ?? 0), enabled: false });
  const { fetchNextPage, isFetching: friendsFetching } = friendsQuery;

  const cancelSocialReads = useCallback(async () => {
    const accountId = currentAccount.current;
    if (accountId === null) return;
    await Promise.all([
      queryClient.cancelQueries({ queryKey: friendsOptions(accountId).queryKey, exact: true }),
      queryClient.cancelQueries({ queryKey: viewersOptions(accountId).queryKey, exact: true }),
    ]);
  }, [queryClient]);

  const clearSession = useCallback(() => {
    clearFirstRunSetup();
    recoveryTicket.current = null;
    clearAccountState(queryClient);
    currentAccount.current = null;
    currentSessionEpoch.current = null;
    setSessionEpoch(null);
    refreshing.current = false;
    setSocialRefreshing(false);
    setUser(null);
    setSessionCheckFailed(false);
    setSessionRecoveryFailed(false);
    setIsLoading(false);
  }, [queryClient]);

  const handleUncertainCredentialTransition = useCallback((error: unknown) => {
    if (error instanceof sessionApi.ApiError && [400, 422, 429].includes(error.status)) return;
    const generation = ++refreshGeneration.current;
    recoveryTicket.current = { refresh: generation, session: sessionApi.getSessionGeneration() };
    refreshing.current = false;
    setSocialRefreshing(false);
    clearAccountState(queryClient);
    setSessionEpoch(null);
    setSessionCheckFailed(true);
    setIsLoading(false);
  }, [queryClient]);

  const refreshUser = useCallback(async (allowBrowserRebind = false, preserveOnTransientFailure = false) => {
    const generation = ++refreshGeneration.current;
    const startingSession = sessionApi.getSessionGeneration();
    recoveryTicket.current = null;
    refreshing.current = true;
    setSocialRefreshing(true);
    try {
      await cancelSocialReads();
      if (generation !== refreshGeneration.current) return;
      let verifiedEpoch = sessionApi.getSessionGeneration();
      let profile: User;
      try {
        profile = await sessionApi.getMyProfile();
      } catch (error) {
        if (generation !== refreshGeneration.current) return;
        if (!allowBrowserRebind || isNativePlatformRuntime() || !sessionApi.isSessionBindingConflict(error)) throw error;
        sessionApi.invalidateLocalSessionBinding();
        clearAccountState(queryClient);
        currentAccount.current = null;
        currentSessionEpoch.current = null;
        setSessionEpoch(null);
        setUser(null);
        setIsLoading(true);
        verifiedEpoch = sessionApi.getSessionGeneration();
        profile = await sessionApi.getMyProfile();
      }
      if (generation !== refreshGeneration.current) return;
      if (verifiedEpoch !== sessionApi.getSessionGeneration()) throw new Error('Authenticated session changed');
      const checkSession = sessionApi.captureSessionGeneration();
      if (currentAccount.current !== profile.id || currentSessionEpoch.current !== verifiedEpoch) {
        clearAccountState(queryClient);
        setUser(null);
        setSessionEpoch(null);
        currentAccount.current = profile.id;
        currentSessionEpoch.current = verifiedEpoch;
      }
      if (!liveLocationEnabledRef.current || profile.is_youth) {
        queryClient.removeQueries({ queryKey: viewersOptions(profile.id).queryKey, exact: true });
      }
      // Authentication is complete. Social data must not delay the map or protected layout.
      checkSession();
      setSessionEpoch(verifiedEpoch);
      setSessionCheckFailed(false);
      setSessionRecoveryFailed(false);
      setUser(profile);
      setIsLoading(false);

      await Promise.allSettled([
        queryClient.fetchInfiniteQuery({ ...friendsOptions(profile.id), pages: 1 }),
        liveLocationEnabledRef.current && !profile.is_youth
          ? queryClient.fetchQuery(viewersOptions(profile.id))
          : Promise.resolve([]),
      ]);
      if (generation !== refreshGeneration.current) return;
      checkSession();
      if (!liveLocationEnabledRef.current || profile.is_youth) {
        queryClient.removeQueries({ queryKey: viewersOptions(profile.id).queryKey, exact: true });
      }
    } catch (error) {
      if (generation !== refreshGeneration.current) return;
      if (error instanceof sessionApi.ApiError && error.status === 401) {
        clearSession();
      } else if (preserveOnTransientFailure && currentAccount.current !== null && currentSessionEpoch.current === startingSession && startingSession === sessionApi.getSessionGeneration() && (
        error instanceof TypeError || (error instanceof DOMException && ['TimeoutError', 'NetworkError', 'AbortError'].includes(error.name)) ||
        (error instanceof sessionApi.ApiError && (error.status === 0 || error.status === 429 || error.status >= 500))
      )) {
        // Keep the mounted workspace and its draft, but release server data until the session is verified.
        queryClient.removeQueries({ queryKey: accountQueryKey(currentAccount.current) });
        setSessionRecoveryFailed(true);
        recoveryTicket.current = { refresh: generation, session: startingSession };
      } else {
        clearAccountState(queryClient);
        setSessionEpoch(null);
        recoveryTicket.current = startingSession === sessionApi.getSessionGeneration()
          ? { refresh: generation, session: startingSession }
          : null;
        setSessionCheckFailed(true);
      }
      throw error;
    } finally {
      if (generation === refreshGeneration.current) {
        refreshing.current = false;
        setSocialRefreshing(false);
        setIsLoading(false);
      }
    }
  }, [cancelSocialReads, clearSession, queryClient]);

  useLayoutEffect(() => {
    runRemoteCheck.current = () => {
      if (!remoteCheckPending.current || credentialOperations.current > 0) return;
      remoteCheckPending.current = false;
      setIsLoading(true);
      void refreshUser().catch(() => undefined);
    };
    return () => { runRemoteCheck.current = () => undefined; };
  }, [refreshUser]);

  useEffect(() => sessionApi.subscribeToRemoteSessionChanges((type, deletedAccountId) => {
    if (type === 'account-deleted') {
      if (deletedAccountId === undefined) return;
      const preferencesErased = eraseAccountPreferences(deletedAccountId);
      if (currentAccount.current === deletedAccountId) {
        ++refreshGeneration.current;
        sessionApi.invalidateLocalSessionBinding();
        clearSession();
      }
      void eraseAccountRideDraft(deletedAccountId).then(() => {
        if (!preferencesErased) showAccountDeletionNotice('cleanup-failed');
      }, () => showAccountDeletionNotice('cleanup-failed'));
      return;
    }
    ++refreshGeneration.current;
    clearSession();
    remoteCheckPending.current = type === 'session-changed';
    runRemoteCheck.current();
  }), [clearSession]);

  // Capability changes must not restart authentication bootstrap.
  useEffect(() => {
    if (!user || sessionEpoch === null || sessionCheckFailed ||
        sessionEpoch !== sessionApi.getSessionGeneration() || currentAccount.current !== user.id) return;
    const options = viewersOptions(user.id);
    if (!liveLocationEnabled || user.is_youth) {
      queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
      return;
    }
    if (credentialOperations.current > 0 || refreshing.current || socialRefreshing || sessionRecoveryFailed) return;
    if (queryClient.getQueryData(options.queryKey) === undefined) {
      void queryClient.fetchQuery(options).catch(() => undefined);
    }
  }, [user, sessionEpoch, sessionCheckFailed, liveLocationEnabled, socialRefreshing, sessionRecoveryFailed, queryClient]);

  const friendsData = useMemo<FriendsResponse | null>(() => {
    if (!user || sessionEpoch === null || sessionEpoch !== sessionApi.getSessionGeneration() ||
        currentAccount.current !== user.id || sessionCheckFailed || sessionRecovering || sessionRecoveryFailed || !friendsQuery.data ||
        (friendsQuery.isError && !friendsQuery.isFetchNextPageError)) return null;
    const pages = friendsQuery.data.pages;
    return {
      accepted: pages.flatMap(page => page.items.accepted),
      pending_incoming: pages.flatMap(page => page.items.pending_incoming),
      pending_outgoing: pages.flatMap(page => page.items.pending_outgoing),
    };
  }, [user, sessionEpoch, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed, friendsQuery.data, friendsQuery.isError, friendsQuery.isFetchNextPageError]);

  const friendsLoading = user !== null && sessionEpoch !== null &&
    sessionEpoch === sessionApi.getSessionGeneration() && !sessionCheckFailed && friendsQuery.isPending;
  const hasMoreFriends = friendsData !== null && friendsQuery.hasNextPage;
  const friendsMoreStatus: AuthContextData['friendsMoreStatus'] = friendsQuery.isFetchingNextPage
    ? 'loading' : friendsQuery.isFetchNextPageError ? 'error' : 'idle';
  const loadMoreFriends = useCallback(async () => {
    if (!user || sessionEpoch === null || sessionEpoch !== sessionApi.getSessionGeneration() ||
        currentAccount.current !== user.id || sessionCheckFailed || !hasMoreFriends ||
        credentialOperations.current > 0 || refreshing.current || friendsFetching) return;
    await fetchNextPage({ cancelRefetch: false });
  }, [user, sessionEpoch, sessionCheckFailed, hasMoreFriends, friendsFetching, fetchNextPage]);

  const viewersAllowed = liveLocationEnabled && user !== null && sessionEpoch !== null &&
    sessionEpoch === sessionApi.getSessionGeneration() && !sessionCheckFailed && !user.is_youth;
  const viewersLoading = viewersAllowed && (sessionRecovering || viewersQuery.isPending);
  const viewersUnavailable = viewersAllowed && (sessionRecovering || sessionRecoveryFailed || viewersQuery.isError || viewersQuery.data === undefined);
  const viewers = viewersAllowed && !viewersUnavailable ? viewersQuery.data ?? EMPTY_VIEWERS : EMPTY_VIEWERS;

  const refreshCurrentUser = useCallback(async () => {
    if (credentialOperations.current > 0) throw new Error('Credential operation in progress');
    await refreshUser();
  }, [refreshUser]);

  const retrySessionCheck = useCallback(() => {
    if (refreshing.current || credentialOperations.current > 0) return;
    if (!sessionRecoveryFailed) setIsLoading(true);
    void refreshUser(true, sessionRecoveryFailed).catch(() => undefined);
  }, [refreshUser, sessionRecoveryFailed]);

  useEffect(() => {
    let active = true;
    const release = subscribeToForegroundRecovery(() => {
      if (getConnectivityHint() === 'offline' || refreshing.current || credentialOperations.current > 0 || foregroundRecoveryRunning.current) return;
      const ticket = recoveryTicket.current;
      const recoverable = ticket !== null && ticket.refresh === refreshGeneration.current && ticket.session === sessionApi.getSessionGeneration();
      if (isNativePlatformRuntime() && currentAccount.current === null && !recoverable) return;
      foregroundRecoveryRunning.current = true;
      setSessionRecovering(true);
      window.dispatchEvent(new Event(sessionApi.sessionRecoveryStartedEvent));
      void (async () => {
        try {
          await refreshUser(true, true);
        } catch { /* Session verification already exposes an actionable error. */ }
        finally {
          foregroundRecoveryRunning.current = false;
          if (active) setSessionRecovering(false);
        }
      })();
    }, 60_000);
    return () => { active = false; release(); };
  }, [refreshUser]);

  useEffect(() => {
    void refreshUser().catch(() => undefined);
    return () => {
      ++refreshGeneration.current;
      void cancelSocialReads();
    };
  }, [refreshUser, cancelSocialReads]);

  const value = useMemo<AuthContextData>(() => ({
    user,
    sessionEpoch,
    friendsData,
    friendsLoading,
    hasMoreFriends,
    friendsMoreStatus,
    loadMoreFriends,
    viewers,
    viewersUnavailable,
    viewersLoading,
    isLoading,
    sessionCheckFailed,
    sessionRecovering,
    sessionRecoveryFailed,
    retrySessionCheck,
    refreshUser: refreshCurrentUser,
    signIn: (email, password) => runCredentialOperation(async () => {
      ++refreshGeneration.current;
      clearSession();
      await authApi.loginUser(email, password);
      await refreshUser();
    }),
    signUp: (email, password, isYouth, acceptedTermsVersion) => runCredentialOperation(async () => {
      ++refreshGeneration.current;
      clearSession();
      await authApi.registerUser(email, password, isYouth, acceptedTermsVersion);
      await refreshUser();
    }),
    changePassword: (currentPassword, newPassword) => runCredentialOperation(async () => {
      try {
        await authApi.changePassword(currentPassword, newPassword);
      } catch (error) {
        handleUncertainCredentialTransition(error);
        throw error;
      }
      ++refreshGeneration.current;
      clearSession();
    }),
    deleteAccount: () => runCredentialOperation(async () => {
      const owner = currentAccount.current;
      if (owner === null) throw new Error('No authenticated account');
      const checkSession = sessionApi.captureSessionGeneration();
      ++refreshGeneration.current;
      await cancelSocialReads();
      checkSession();
      let nativeCleanupSucceeded: boolean;
      try {
        nativeCleanupSucceeded = await authApi.deleteCurrentAccount();
      } catch (error) {
        handleUncertainCredentialTransition(error);
        throw error;
      }
      const preferencesErased = eraseAccountPreferences(owner);
      ++refreshGeneration.current;
      clearSession();
      publishAuthTransition('account-deleted', owner);
      let draftErased = true;
      try { await eraseAccountRideDraft(owner); } catch { draftErased = false; }
      showAccountDeletionNotice(nativeCleanupSucceeded && preferencesErased && draftErased ? 'deleted' : 'cleanup-failed');
    }),
    signOut: (allDevices = false) => runCredentialOperation(async () => {
      ++refreshGeneration.current;
      await cancelSocialReads();
      try {
        await sessionApi.logoutUser(allDevices);
      } catch (error) {
        refreshing.current = false;
        handleUncertainCredentialTransition(error);
        throw error;
      }
      ++refreshGeneration.current;
      clearSession();
    }),
  }), [user, sessionEpoch, friendsData, friendsLoading, hasMoreFriends, friendsMoreStatus, loadMoreFriends, viewers, viewersUnavailable, viewersLoading, isLoading, sessionCheckFailed, sessionRecovering, sessionRecoveryFailed, retrySessionCheck, refreshUser, refreshCurrentUser, clearSession, cancelSocialReads, runCredentialOperation, handleUncertainCredentialTransition]);

  useEffect(() => {
    const onSessionExpired = () => {
      ++refreshGeneration.current;
      remoteCheckPending.current = false;
      clearSession();
    };
    window.addEventListener(sessionApi.sessionExpiredEvent, onSessionExpired);
    return () => window.removeEventListener(sessionApi.sessionExpiredEvent, onSessionExpired);
  }, [clearSession]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextData {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
