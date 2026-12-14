import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthStore } from './createAuthStore.mjs';

const AUTH_USER_A = '123e4567-e89b-12d3-a456-426614174000';
const AUTH_USER_B = '223e4567-e89b-12d3-a456-426614174000';
const PROFILE_A = {
  id: 17,
  email: 'a@example.invalid',
  username: 'user_a',
  role: 'user',
  banned: false,
};
const PROFILE_B = {
  id: 18,
  email: 'b@example.invalid',
  username: 'user_b',
  role: 'admin',
  banned: false,
};
const UPDATED_PROFILE_A = {
  ...PROFILE_A,
  role: 'admin',
  banned: true,
};

const sessionFor = (id, token) => ({
  access_token: token,
  user: { id, email: `${id}@example.invalid` },
});

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const waitFor = async (predicate) => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail('Timed out waiting for the auth store transition');
};

const rpcResolved = (profile) => ({
  data: { status: 'resolved', profile },
  error: null,
});

const createHarness = ({ session, rpcResponses }) => {
  const values = new Map();
  const rpcCalls = [];
  const scheduledHydrations = [];
  let authStateListener;
  let signOutCalls = 0;
  let currentSession = session;
  let storageFailure = null;
  const storage = {
    getToken: () => values.get('token') || null,
    persistSession: (user, token) => {
      if (storageFailure) throw storageFailure;
      if (user) values.set('user', JSON.stringify(user));
      else values.delete('user');
      if (token) values.set('token', token);
      else values.delete('token');
    },
  };
  const supabase = {
    rpc: async (...args) => {
      rpcCalls.push(args);
      assert.deepEqual(args, ['get_my_profile']);
      const response = rpcResponses.shift();
      if (response === undefined) throw new Error('No RPC response configured');
      return response;
    },
    auth: {
      getUser: async () => ({
        data: { user: currentSession?.user || null },
        error: null,
      }),
      getSession: async () => ({ data: { session: currentSession }, error: null }),
      refreshSession: async () => ({ data: { session: currentSession }, error: null }),
      signOut: async () => {
        signOutCalls += 1;
        currentSession = null;
        authStateListener('SIGNED_OUT', null);
        return { error: null };
      },
      onAuthStateChange: (listener) => {
        authStateListener = listener;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  };
  const store = createAuthStore({
    supabase,
    storage,
    scheduleHydration: (callback) => scheduledHydrations.push(callback),
  });

  return {
    store,
    values,
    rpcCalls,
    scheduledHydrations,
    get signOutCalls() {
      return signOutCalls;
    },
    setStorageFailure: (error) => {
      storageFailure = error;
    },
    changeAuthState: (nextSession) => {
      currentSession = nextSession;
      authStateListener(nextSession ? 'SIGNED_IN' : 'SIGNED_OUT', nextSession);
    },
    runScheduledHydration: () => {
      const callback = scheduledHydrations.shift();
      assert.equal(typeof callback, 'function');
      callback();
    },
  };
};

const startConcurrentRefreshes = async () => {
  const pendingR1 = deferred();
  const pendingR2 = deferred();
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A), pendingR1.promise, pendingR2.promise],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');

  const refreshR1 = harness.store.getState().refreshSession();
  await waitFor(() => harness.rpcCalls.length === 2);
  const refreshR2 = harness.store.getState().refreshSession();
  await waitFor(() => harness.rpcCalls.length === 3);

  return { harness, pendingR1, pendingR2, refreshR1, refreshR2 };
};

test('invalidates A synchronously when B arrives before B hydration starts', async () => {
  const pendingA = deferred();
  const pendingB = deferred();
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [pendingA.promise, pendingB.promise],
  });

  await waitFor(() => harness.rpcCalls.length === 1);
  harness.changeAuthState(sessionFor(AUTH_USER_B, 'token-b'));
  assert.equal(harness.rpcCalls.length, 1);
  assert.equal(harness.scheduledHydrations.length, 1);
  assert.equal(harness.store.getState().user, null);
  assert.equal(harness.store.getState().authUserId, AUTH_USER_B);
  assert.equal(harness.store.getState().token, 'token-b');
  assert.equal(harness.store.getState().profileStatus, 'loading');

  pendingA.resolve(rpcResolved(PROFILE_A));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.store.getState().user, null);
  assert.equal(harness.store.getState().authUserId, AUTH_USER_B);

  harness.runScheduledHydration();
  await waitFor(() => harness.rpcCalls.length === 2);
  pendingB.resolve(rpcResolved(PROFILE_B));
  await waitFor(() => harness.store.getState().user?.authUserId === AUTH_USER_B);
  assert.equal(harness.store.getState().user.id, PROFILE_B.id);
});

test('a late A response cannot replace B after B has been published', async () => {
  const pendingA = deferred();
  const pendingB = deferred();
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [pendingA.promise, pendingB.promise],
  });

  await waitFor(() => harness.rpcCalls.length === 1);
  harness.changeAuthState(sessionFor(AUTH_USER_B, 'token-b'));
  harness.runScheduledHydration();
  await waitFor(() => harness.rpcCalls.length === 2);

  pendingB.resolve(rpcResolved(PROFILE_B));
  await waitFor(() => harness.store.getState().user?.authUserId === AUTH_USER_B);
  pendingA.resolve(rpcResolved(PROFILE_A));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.store.getState().user.authUserId, AUTH_USER_B);
  assert.equal(harness.store.getState().user.id, PROFILE_B.id);
  assert.equal(harness.store.getState().authUserId, AUTH_USER_B);
});

test('invalidation during hydration prevents a late profile publication', async () => {
  const pendingA = deferred();
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [pendingA.promise],
  });
  await waitFor(() => harness.rpcCalls.length === 1);

  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_A);
  assert.ok(requestTicket);
  harness.store.getState().invalidateProfile(
    'technical_error',
    AUTH_USER_A,
    requestTicket,
  );
  pendingA.resolve(rpcResolved(PROFILE_A));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.authUserId, AUTH_USER_A);
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.profileStatus, 'technical_error');
  assert.equal(state.token, 'token-a');
});

test('a current ticket and UUID authorize profile invalidation while preserving Auth', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_A);

  assert.equal(
    harness.store.getState().invalidateProfile(
      'technical_error',
      AUTH_USER_A,
      requestTicket,
    ),
    true,
  );

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.authUserId, AUTH_USER_A);
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.profileStatus, 'technical_error');
  assert.equal(state.token, 'token-a');
  assert.equal(harness.signOutCalls, 0);
});

test('a stale invalidation ticket cannot clear a newer profile request', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const state = harness.store.getState();
  const user = state.user;
  const requestR1 = state.beginProfileSync(AUTH_USER_A);
  state.beginProfileSync(AUTH_USER_A);

  assert.equal(
    state.invalidateProfile('technical_error', AUTH_USER_A, requestR1),
    false,
  );
  assert.equal(harness.store.getState().user, user);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
  assert.equal(harness.store.getState().token, 'token-a');
});

test('an invalidation UUID that differs from its ticket is rejected', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const state = harness.store.getState();
  const user = state.user;
  const requestTicket = state.beginProfileSync(AUTH_USER_A);

  assert.equal(
    state.invalidateProfile('technical_error', AUTH_USER_B, requestTicket),
    false,
  );
  assert.equal(harness.store.getState().user, user);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('an invalidation without an expected UUID is rejected', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const state = harness.store.getState();
  const user = state.user;
  const requestTicket = state.beginProfileSync(AUTH_USER_A);

  assert.throws(
    () => state.invalidateProfile('technical_error', undefined, requestTicket),
    /matching request ticket/,
  );
  assert.equal(harness.store.getState().user, user);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('an invalidation without a request ticket is rejected', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const user = harness.store.getState().user;

  assert.throws(
    () => harness.store.getState().invalidateProfile('technical_error', AUTH_USER_A),
    /matching request ticket/,
  );
  assert.equal(harness.store.getState().user, user);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('an invalidation from A cannot clear B after an Auth identity change', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A), rpcResolved(PROFILE_B)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const requestA = harness.store.getState().beginProfileSync(AUTH_USER_A);

  harness.changeAuthState(sessionFor(AUTH_USER_B, 'token-b'));
  harness.runScheduledHydration();
  await waitFor(() => harness.store.getState().user?.authUserId === AUTH_USER_B);
  const userB = harness.store.getState().user;

  assert.equal(
    harness.store.getState().invalidateProfile('technical_error', AUTH_USER_A, requestA),
    false,
  );
  assert.equal(harness.store.getState().user, userB);
  assert.equal(harness.store.getState().authUserId, AUTH_USER_B);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
  assert.equal(harness.store.getState().token, 'token-b');
});

test('the most recently started same-user request wins when responses reverse', async () => {
  const { harness, pendingR1, pendingR2, refreshR1, refreshR2 } =
    await startConcurrentRefreshes();

  pendingR2.resolve(rpcResolved(UPDATED_PROFILE_A));
  await waitFor(() => harness.store.getState().user?.banned === true);
  pendingR1.resolve(rpcResolved(PROFILE_A));
  await Promise.all([refreshR1, refreshR2]);

  assert.equal(harness.store.getState().user.role, 'admin');
  assert.equal(harness.store.getState().user.banned, true);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('an older RPC error cannot invalidate a newer successful resolution', async () => {
  const { harness, pendingR1, pendingR2, refreshR1, refreshR2 } =
    await startConcurrentRefreshes();

  pendingR2.resolve(rpcResolved(UPDATED_PROFILE_A));
  await waitFor(() => harness.store.getState().user?.banned === true);
  pendingR1.resolve({ data: null, error: new Error('Old RPC failure') });
  await Promise.all([refreshR1, refreshR2]);

  assert.equal(harness.store.getState().user.role, 'admin');
  assert.equal(harness.store.getState().user.banned, true);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('an older successful resolution cannot restore a profile after a newer error', async () => {
  const { harness, pendingR1, pendingR2, refreshR1, refreshR2 } =
    await startConcurrentRefreshes();

  pendingR2.resolve({ data: null, error: new Error('Newest RPC failure') });
  await waitFor(() => harness.store.getState().profileStatus === 'technical_error');
  pendingR1.resolve(rpcResolved(PROFILE_A));
  await Promise.all([refreshR1, refreshR2]);

  assert.equal(harness.store.getState().user, null);
  assert.equal(harness.store.getState().profileStatus, 'technical_error');
  assert.equal(harness.store.getState().authStatus, 'authenticated');
  assert.equal(harness.store.getState().token, 'token-a');
});

test('invalidates a previously resolved profile on RPC failure without signing out', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [
      rpcResolved(PROFILE_A),
      { data: null, error: new Error('RPC failed') },
    ],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');

  await harness.store.getState().refreshSession();

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.authUserId, AUTH_USER_A);
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.profileStatus, 'technical_error');
  assert.equal(state.token, 'token-a');
  assert.equal(harness.values.has('user'), false);
  assert.equal(harness.values.get('token'), 'token-a');
  assert.equal(harness.signOutCalls, 0);
});

test('a storage failure cannot block a transition to a new Auth identity', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  harness.setStorageFailure(new Error('Storage unavailable'));

  assert.doesNotThrow(() => {
    harness.changeAuthState(sessionFor(AUTH_USER_B, 'token-b'));
  });

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.authUserId, AUTH_USER_B);
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.authReady, false);
  assert.equal(state.profileStatus, 'loading');
  assert.equal(state.token, 'token-b');
  assert.equal(harness.scheduledHydrations.length, 1);
  assert.equal(harness.signOutCalls, 0);
});

test('a storage failure cannot block clearAuth during logout', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  harness.setStorageFailure(new Error('Storage unavailable'));

  await assert.doesNotReject(async () => harness.store.getState().logout());

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.authUserId, null);
  assert.equal(state.authStatus, 'unauthenticated');
  assert.equal(state.profileStatus, null);
  assert.equal(state.token, null);
  assert.equal(harness.signOutCalls, 1);
});

test('a storage failure cannot block profile invalidation or clear Auth session state', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  harness.setStorageFailure(new Error('Storage unavailable'));
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_A);

  assert.doesNotThrow(() => {
    harness.store.getState().invalidateProfile(
      'technical_error',
      AUTH_USER_A,
      requestTicket,
    );
  });

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.authUserId, AUTH_USER_A);
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.profileStatus, 'technical_error');
  assert.equal(state.token, 'token-a');
  assert.equal(harness.signOutCalls, 0);
});

test('a storage failure does not interrupt an Auth callback or its hydration', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A), rpcResolved(UPDATED_PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  harness.setStorageFailure(new Error('Storage unavailable'));

  assert.doesNotThrow(() => {
    harness.changeAuthState(sessionFor(AUTH_USER_A, 'token-refreshed'));
  });
  assert.equal(harness.store.getState().authUserId, AUTH_USER_A);
  assert.equal(harness.store.getState().token, 'token-refreshed');
  assert.equal(harness.scheduledHydrations.length, 1);

  harness.runScheduledHydration();
  await waitFor(() => harness.store.getState().user?.banned === true);

  const state = harness.store.getState();
  assert.equal(state.user.role, 'admin');
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.profileStatus, 'resolved');
  assert.equal(state.token, 'token-refreshed');
  assert.equal(harness.signOutCalls, 0);
});

test('session and profile persistence remains unchanged when storage works', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');

  const state = harness.store.getState();
  assert.deepEqual(JSON.parse(harness.values.get('user')), state.user);
  assert.equal(harness.values.get('token'), 'token-a');
  assert.equal(state.authUserId, AUTH_USER_A);
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.profileStatus, 'resolved');
});

test('setUser applies authoritative role and ban updates', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_A);

  harness.store.getState().setUser({
    ...PROFILE_A,
    authUserId: AUTH_USER_A,
    role: 'admin',
    banned: true,
  }, requestTicket);

  assert.equal(harness.store.getState().user.role, 'admin');
  assert.equal(harness.store.getState().user.banned, true);
});

test('setUser ignores a response associated with an older Auth identity', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_B, 'token-b'),
    rpcResponses: [rpcResolved(PROFILE_B)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const currentUser = harness.store.getState().user;
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_B);

  harness.store.getState().setUser({
    ...PROFILE_A,
    authUserId: AUTH_USER_A,
    role: 'admin',
    banned: true,
  }, requestTicket);

  assert.equal(harness.store.getState().user, currentUser);
  assert.equal(harness.store.getState().user.authUserId, AUTH_USER_B);
});

test('a missing UUID with the current ticket invalidates the profile but keeps Auth', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_A);

  harness.store.getState().setUser({
    ...PROFILE_A,
    authUserId: undefined,
  }, requestTicket);

  const state = harness.store.getState();
  assert.equal(state.user, null);
  assert.equal(state.user?.role, undefined);
  assert.equal(state.user?.banned, undefined);
  assert.equal(state.profileStatus, 'technical_error');
  assert.equal(state.authStatus, 'authenticated');
  assert.equal(state.token, 'token-a');
  assert.equal(harness.signOutCalls, 0);
});

test('a missing UUID without a ticket is rejected without invalidating the profile', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const currentUser = harness.store.getState().user;

  assert.throws(
    () => harness.store.getState().setUser({ ...PROFILE_A, authUserId: undefined }),
    /request ticket/,
  );
  assert.equal(harness.store.getState().user, currentUser);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('a foreign UUID is ignored without changing the current profile', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_B, 'token-b'),
    rpcResponses: [rpcResolved(PROFILE_B)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const currentUser = harness.store.getState().user;
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_B);

  harness.store.getState().setUser({
    ...PROFILE_A,
    authUserId: AUTH_USER_A,
  }, requestTicket);

  assert.equal(harness.store.getState().user, currentUser);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('older same-identity setter results and errors cannot supersede a newer result', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const state = harness.store.getState();
  const requestR1 = state.beginProfileSync(AUTH_USER_A);
  const requestR2 = state.beginProfileSync(AUTH_USER_A);

  state.setUser({ ...UPDATED_PROFILE_A, authUserId: AUTH_USER_A }, requestR2);
  state.setUser({ ...PROFILE_A, authUserId: AUTH_USER_A }, requestR1);
  state.invalidateProfile('technical_error', AUTH_USER_A, requestR1);

  assert.equal(harness.store.getState().user.role, 'admin');
  assert.equal(harness.store.getState().user.banned, true);
  assert.equal(harness.store.getState().profileStatus, 'resolved');
});

test('an invalid profile linked to the current UUID is invalidated', async () => {
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [rpcResolved(PROFILE_A)],
  });
  await waitFor(() => harness.store.getState().profileStatus === 'resolved');
  const requestTicket = harness.store.getState().beginProfileSync(AUTH_USER_A);

  harness.store.getState().setUser({
    ...PROFILE_A,
    authUserId: AUTH_USER_A,
    banned: null,
  }, requestTicket);

  assert.equal(harness.store.getState().user, null);
  assert.equal(harness.store.getState().profileStatus, 'technical_error');
  assert.equal(harness.store.getState().authStatus, 'authenticated');
  assert.equal(harness.store.getState().token, 'token-a');
});

test('logout while a request is pending prevents its late publication', async () => {
  const pendingA = deferred();
  const harness = createHarness({
    session: sessionFor(AUTH_USER_A, 'token-a'),
    rpcResponses: [pendingA.promise],
  });
  await waitFor(() => harness.rpcCalls.length === 1);

  await harness.store.getState().logout();
  pendingA.resolve(rpcResolved(PROFILE_A));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.signOutCalls, 1);
  assert.equal(harness.store.getState().user, null);
  assert.equal(harness.store.getState().authUserId, null);
  assert.equal(harness.store.getState().authStatus, 'unauthenticated');
  assert.equal(harness.store.getState().profileStatus, null);
});
