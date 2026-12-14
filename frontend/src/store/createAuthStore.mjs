import { create } from 'zustand';
import { signOutCurrentSession } from '../../../shared/authSession.mjs';
import {
  readSessionStorage,
  removeSessionStorage,
  writeSessionStorage,
} from '../../../shared/browserStorage.mjs';
import {
  isResolvedProfile,
  isValidAuthUserId,
  resolveMyProfile as resolveCurrentProfile,
} from '../../../shared/profileResolution.mjs';

const PROFILE_STATUSES = new Set([
  'not_found',
  'reconciliation_required',
  'identity_conflict',
  'technical_error',
]);

const defaultStorage = {
  getToken: () => readSessionStorage('token'),
  persistSession: (user, token) => {
    if (user) {
      writeSessionStorage('user', JSON.stringify(user));
    } else {
      removeSessionStorage('user');
    }

    if (token) {
      writeSessionStorage('token', token);
    } else {
      removeSessionStorage('token');
    }
  },
};

const normalizeUser = (sessionUser, profile) => ({
  ...profile,
  authUserId: sessionUser.id,
  username:
    profile.username
    || sessionUser.user_metadata?.username
    || profile.email.split('@')[0]
    || '',
  role: profile.role,
  banned: profile.banned,
});

export const createAuthStore = ({
  supabase,
  resolveMyProfile = resolveCurrentProfile,
  storage = defaultStorage,
  scheduleHydration = (callback) => setTimeout(callback, 0),
}) => create((set, get) => {
  const initialSession = { token: storage.getToken() };
  let hydrationId = 0;
  let authGeneration = 0;
  let profileRequestGeneration = 0;
  let pendingHydrationKey = null;
  let pendingHydrationPromise = null;

  const isProfileRequestTicket = (ticket) => (
    isValidAuthUserId(ticket?.authUserId)
    && Number.isSafeInteger(ticket?.authGeneration)
    && ticket.authGeneration >= 0
    && Number.isSafeInteger(ticket?.requestId)
    && ticket.requestId > 0
  );

  const isCurrentRequest = (ticket, currentHydrationId) => (
    isProfileRequestTicket(ticket)
    && ticket.authGeneration === authGeneration
    && ticket?.requestId === profileRequestGeneration
    && ticket?.authUserId === get().authUserId
    && (currentHydrationId === undefined || currentHydrationId === hydrationId)
  );

  const reserveRequest = (authUserId, generation = authGeneration) => ({
    authUserId,
    authGeneration: generation,
    requestId: ++profileRequestGeneration,
  });

  const verifyCurrentAuth = async (ticket, currentHydrationId) => {
    if (!isCurrentRequest(ticket, currentHydrationId)) {
      return { current: false };
    }

    try {
      const { data, error } = await supabase.auth.getUser();
      if (!isCurrentRequest(ticket, currentHydrationId)) {
        return { current: false };
      }
      if (error) return { current: true, error };
      return { current: data?.user?.id === ticket.authUserId };
    } catch (error) {
      return {
        current: isCurrentRequest(ticket, currentHydrationId),
        error,
      };
    }
  };

  const setAuth = (user, token, authUserId, requestTicket, currentHydrationId) => {
    if (!isCurrentRequest(requestTicket, currentHydrationId)) return false;
    storage.persistSession(user, token);
    if (!isCurrentRequest(requestTicket, currentHydrationId)) return false;
    profileRequestGeneration += 1;
    set({
      user,
      authUserId,
      token,
      authReady: true,
      authStatus: 'authenticated',
      profileStatus: 'resolved',
    });
    return true;
  };

  const clearAuth = () => {
    hydrationId += 1;
    authGeneration += 1;
    profileRequestGeneration += 1;
    pendingHydrationKey = null;
    pendingHydrationPromise = null;
    storage.persistSession(null, null);
    set({
      user: null,
      authUserId: null,
      token: null,
      authReady: true,
      authStatus: 'unauthenticated',
      profileStatus: null,
    });
  };

  const invalidateProfile = (
    status = 'technical_error',
    expectedAuthUserId,
    requestTicket,
  ) => {
    const currentState = get();
    if (
      !isValidAuthUserId(expectedAuthUserId)
      || !isProfileRequestTicket(requestTicket)
    ) {
      throw new TypeError(
        'Profile invalidation requires a valid Auth identity and matching request ticket',
      );
    }
    if (
      requestTicket.authUserId !== expectedAuthUserId
      || !isCurrentRequest(requestTicket)
    ) {
      return false;
    }

    const profileStatus = PROFILE_STATUSES.has(status) ? status : 'technical_error';
    hydrationId += 1;
    profileRequestGeneration += 1;
    storage.persistSession(null, currentState.token);
    set({
      user: null,
      authUserId: currentState.authUserId,
      token: currentState.token,
      authReady: true,
      authStatus: currentState.authUserId ? 'authenticated' : currentState.authStatus,
      profileStatus,
    });
    return true;
  };

  const hydrateSessionResolution = async (session, expectedAuthGeneration, requestId) => {
    const operationAuthGeneration = expectedAuthGeneration ?? authGeneration;
    const operationRequestId = requestId ?? ++profileRequestGeneration;
    if (
      operationAuthGeneration !== authGeneration
      || operationRequestId !== profileRequestGeneration
    ) {
      return false;
    }

    const currentHydrationId = ++hydrationId;

    if (!session?.access_token || !session?.user?.id) {
      clearAuth();
      return false;
    }

    const authUserId = session.user.id;
    const ticket = {
      authUserId,
      authGeneration: operationAuthGeneration,
      requestId: operationRequestId,
    };

    set({
      user: null,
      authUserId,
      token: session.access_token,
      authReady: false,
      authStatus: 'authenticated',
      profileStatus: 'loading',
    });

    try {
      const resolution = await resolveMyProfile(supabase, authUserId);
      const authCheck = await verifyCurrentAuth(ticket, currentHydrationId);
      if (!authCheck.current) return false;
      if (authCheck.error) {
        console.error('Failed to verify authenticated user identity:', {
          name: authCheck.error?.name,
          code: authCheck.error?.code,
        });
        invalidateProfile('technical_error', authUserId, ticket);
        return false;
      }

      if (resolution.status !== 'resolved') {
        invalidateProfile(resolution.status, authUserId, ticket);
        return false;
      }

      if (!isValidAuthUserId(authUserId) || !isResolvedProfile(resolution.profile)) {
        invalidateProfile('technical_error', authUserId, ticket);
        return false;
      }

      if (!isCurrentRequest(ticket, currentHydrationId)) return false;
      return setAuth(
        normalizeUser(session.user, resolution.profile),
        session.access_token,
        authUserId,
        ticket,
        currentHydrationId,
      );
    } catch (error) {
      const authCheck = await verifyCurrentAuth(ticket, currentHydrationId);
      if (!authCheck.current) return false;
      const reportedError = authCheck.error || error;
      console.error('Failed to resolve authenticated user profile:', {
        name: reportedError?.name,
        code: reportedError?.code,
      });
      invalidateProfile('technical_error', authUserId, ticket);
      return false;
    }
  };

  const hydrateSession = (session, expectedAuthGeneration, requestId, forceResolution = false) => {
    if (!session?.access_token || forceResolution) {
      if (forceResolution) {
        return hydrateSessionResolution(session, expectedAuthGeneration, requestId);
      }
      return hydrateSessionResolution(session, expectedAuthGeneration, requestId);
    }

    if (
      pendingHydrationKey === session.access_token
      && pendingHydrationPromise
    ) {
      return pendingHydrationPromise;
    }

    pendingHydrationKey = session.access_token;
    const resolutionPromise = hydrateSessionResolution(
      session,
      expectedAuthGeneration,
      requestId,
    );
    pendingHydrationPromise = resolutionPromise;
    resolutionPromise.finally(() => {
      if (pendingHydrationPromise === resolutionPromise) {
        pendingHydrationKey = null;
        pendingHydrationPromise = null;
      }
    });
    return resolutionPromise;
  };

  const initializeAuth = async () => {
    const operationAuthGeneration = authGeneration;
    const requestId = ++profileRequestGeneration;
    set({ authReady: false, authStatus: 'loading', profileStatus: null });

    try {
      let sessionTimeoutId;
      const sessionResult = await Promise.race([
        supabase.auth.getSession(),
        new Promise((resolve) => {
          sessionTimeoutId = setTimeout(
            () => resolve({ timedOut: true }),
            12000,
          );
        }),
      ]);
      clearTimeout(sessionTimeoutId);

      if (sessionResult.timedOut) {
        clearAuth();
        return false;
      }

      const { data: { session }, error } = sessionResult;
      if (error) throw error;
      if (
        operationAuthGeneration !== authGeneration
        || requestId !== profileRequestGeneration
      ) {
        return false;
      }
      let timeoutId;
      const timeout = new Promise((resolve) => {
        timeoutId = setTimeout(
          () => resolve({ timedOut: true }),
          12000,
        );
      });
      const hydration = hydrateSession(session, operationAuthGeneration, requestId)
        .then((result) => ({ timedOut: false, result }));
      const outcome = await Promise.race([hydration, timeout]);
      clearTimeout(timeoutId);

      if (outcome.timedOut) {
        const currentState = get();
        if (
          operationAuthGeneration === authGeneration
          && requestId === profileRequestGeneration
          && currentState.authUserId
        ) {
          set({
            authReady: true,
            authStatus: 'authenticated',
            profileStatus: 'technical_error',
          });
        }
        return false;
      }

      return outcome.result;
    } catch (error) {
      if (
        operationAuthGeneration !== authGeneration
        || requestId !== profileRequestGeneration
      ) {
        return false;
      }
      console.error('Failed to restore auth session:', error);
      clearAuth();
      return false;
    }
  };

  const refreshSession = async () => {
    const operationAuthGeneration = authGeneration;
    const requestId = ++profileRequestGeneration;
    try {
      const { data: { session }, error } = await supabase.auth.refreshSession();
      if (error) throw error;
      if (
        operationAuthGeneration !== authGeneration
        || requestId !== profileRequestGeneration
      ) {
        return false;
      }
      return await hydrateSession(session, operationAuthGeneration, requestId, true);
    } catch (error) {
      if (
        operationAuthGeneration !== authGeneration
        || requestId !== profileRequestGeneration
      ) {
        return false;
      }
      console.error('Failed to refresh auth session:', error);
      clearAuth();
      return false;
    }
  };

  const login = async () => {
    const operationAuthGeneration = authGeneration;
    const requestId = ++profileRequestGeneration;
    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (
        operationAuthGeneration !== authGeneration
        || requestId !== profileRequestGeneration
      ) {
        return false;
      }
      return await hydrateSession(session, operationAuthGeneration, requestId);
    } catch (error) {
      if (
        operationAuthGeneration !== authGeneration
        || requestId !== profileRequestGeneration
      ) {
        return false;
      }
      throw error;
    }
  };

  const logout = async () => {
    profileRequestGeneration += 1;
    await signOutCurrentSession(supabase.auth);
    clearAuth();
  };

  const beginProfileSync = (expectedAuthUserId) => {
    const currentAuthUserId = get().authUserId;
    const authUserId = expectedAuthUserId ?? currentAuthUserId;
    if (!isValidAuthUserId(authUserId) || authUserId !== currentAuthUserId) return null;

    return Object.freeze(reserveRequest(authUserId));
  };

  const setUser = (user, requestTicket) => {
    const currentState = get();
    const responseAuthUserId = user && typeof user === 'object'
      ? user.authUserId
      : undefined;

    if (
      isValidAuthUserId(responseAuthUserId)
      && responseAuthUserId !== currentState.authUserId
    ) {
      return false;
    }

    if (!isProfileRequestTicket(requestTicket)) {
      throw new TypeError('Profile response has no valid request ticket');
    }
    if (!isCurrentRequest(requestTicket)) return false;

    if (!isValidAuthUserId(responseAuthUserId)) {
      invalidateProfile('technical_error', requestTicket.authUserId, requestTicket);
      return false;
    }
    if (responseAuthUserId !== currentState.authUserId) return false;

    if (
      !isValidAuthUserId(currentState.authUserId)
      || !isResolvedProfile(user)
    ) {
      invalidateProfile('technical_error', currentState.authUserId, requestTicket);
      return false;
    }

    const safeUser = {
      ...user,
      authUserId: currentState.authUserId,
      username: user.username || user.email.split('@')[0] || '',
      role: user.role,
      banned: user.banned,
      ban_reason: user.ban_reason ?? null,
      banned_at: user.banned_at ?? null,
    };

    if (!isCurrentRequest(requestTicket)) return false;
    storage.persistSession(safeUser, currentState.token);
    if (!isCurrentRequest(requestTicket)) return false;
    profileRequestGeneration += 1;
    set({
      user: safeUser,
      authUserId: currentState.authUserId,
      profileStatus: 'resolved',
    });
    return true;
  };

  void initializeAuth();

  supabase.auth.onAuthStateChange((_event, session) => {
    const operationAuthGeneration = ++authGeneration;
    const requestId = ++profileRequestGeneration;
    hydrationId += 1;

    if (!session?.access_token || !session?.user?.id) {
      clearAuth();
      return;
    }

    const currentState = get();
    const identityChanged = currentState.authUserId !== session.user.id;
    const sameSession = (
      !identityChanged
      && currentState.token === session.access_token
    );
    storage.persistSession(identityChanged ? null : currentState.user, session.access_token);
    set({
      user: identityChanged ? null : currentState.user,
      authUserId: session.user.id,
      token: session.access_token,
      authReady: identityChanged ? false : currentState.authReady,
      authStatus: 'authenticated',
      profileStatus: identityChanged ? 'loading' : currentState.profileStatus,
    });

    if (!sameSession) {
      scheduleHydration(() => {
        void hydrateSession(session, operationAuthGeneration, requestId);
      });
    }
  });

  return {
    user: null,
    authUserId: null,
    token: initialSession.token,
    authReady: false,
    authStatus: 'loading',
    profileStatus: null,
    login,
    logout,
    setUser,
    beginProfileSync,
    invalidateProfile,
    refreshSession,
    initializeAuth,
  };
});
