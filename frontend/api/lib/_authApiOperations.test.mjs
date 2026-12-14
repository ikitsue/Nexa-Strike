import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthApiOperations } from '../../../shared/authApiOperations.mjs';
import { ProfileResolutionError } from '../../../shared/profileResolution.mjs';

const AUTH_USER_A = '123e4567-e89b-12d3-a456-426614174000';
const AUTH_USER_B = '223e4567-e89b-12d3-a456-426614174000';
const PROFILE_A = {
  id: 17,
  email: 'account-a@example.invalid',
  role: 'user',
  banned: false,
};

const sessionFor = (authUserId, accessToken = 'token-a') => ({
  access_token: accessToken,
  user: { id: authUserId },
});

const authUser = (authUserId) => ({
  data: { user: authUserId ? { id: authUserId } : null },
  error: null,
});

const resolvedRpc = (profile) => ({
  data: { status: 'resolved', profile },
  error: null,
});

const createHarness = ({
  operation,
  authResult = { data: { session: sessionFor(AUTH_USER_A) }, error: null },
  authUserResults = [authUser(AUTH_USER_A), authUser(AUTH_USER_A)],
  rpcResult = resolvedRpc(PROFILE_A),
}) => {
  const calls = {
    signIn: 0,
    signUp: 0,
    getUser: 0,
    rpc: [],
  };
  let authUserIndex = 0;
  const supabase = {
    auth: {
      signInWithPassword: async () => {
        calls.signIn += 1;
        return authResult;
      },
      signUp: async () => {
        calls.signUp += 1;
        return authResult;
      },
      getUser: async () => {
        calls.getUser += 1;
        const index = Math.min(authUserIndex, authUserResults.length - 1);
        authUserIndex += 1;
        const result = authUserResults[index];
        if (result instanceof Error) throw result;
        return result;
      },
    },
    rpc: async (...args) => {
      calls.rpc.push(args);
      return typeof rpcResult === 'function' ? rpcResult(...args) : rpcResult;
    },
  };
  const api = createAuthApiOperations(supabase);
  const invoke = () => (
    operation === 'login'
      ? api.login('account@example.invalid', 'password', 'captcha-token')
      : api.register('account@example.invalid', 'password', 'account', 'captcha-token')
  );

  return { api, calls, invoke };
};

const operations = ['login', 'register'];
const rejectsWithTechnicalError = (promise) => assert.rejects(
  promise,
  (error) => error instanceof ProfileResolutionError
    && error.status === 'technical_error',
);

for (const operation of operations) {
  test(`${operation} rejects Auth operation errors before profile resolution`, async () => {
    const { calls, invoke } = createHarness({
      operation,
      authResult: { data: null, error: new Error('Auth operation failed') },
    });

    await assert.rejects(invoke(), /Auth operation failed/);
    assert.equal(calls.getUser, 0);
    assert.deepEqual(calls.rpc, []);
  });

  test(`${operation} rejects invalid access tokens before profile resolution`, async () => {
    const invalidSessions = [
      { user: { id: AUTH_USER_A } },
      { ...sessionFor(AUTH_USER_A), access_token: undefined },
      { ...sessionFor(AUTH_USER_A), access_token: null },
      { ...sessionFor(AUTH_USER_A), access_token: '' },
      { ...sessionFor(AUTH_USER_A), access_token: ' \t\n ' },
      { ...sessionFor(AUTH_USER_A), access_token: 123 },
    ];

    for (const session of invalidSessions) {
      const { calls, invoke } = createHarness({
        operation,
        authResult: { data: { session }, error: null },
      });

      await assert.rejects(invoke(), /Authenticated session is unavailable/);
      assert.equal(calls.getUser, 0);
      assert.deepEqual(calls.rpc, []);
    }
  });

  test(`${operation} returns the profile and token for its stable Auth session`, async () => {
    const { calls, invoke } = createHarness({ operation });

    assert.deepEqual(await invoke(), { data: PROFILE_A, token: 'token-a' });
    assert.equal(calls.signIn, operation === 'login' ? 1 : 0);
    assert.equal(calls.signUp, operation === 'register' ? 1 : 0);
    assert.equal(calls.getUser, 2);
    assert.deepEqual(calls.rpc, [['get_my_profile']]);
  });

  if (operation === 'login') {
    test('login rejects an absent session before profile resolution', async () => {
      const { calls, invoke } = createHarness({
        operation,
        authResult: { data: { session: null }, error: null },
      });

      await assert.rejects(invoke(), /Authenticated session is unavailable/);
      assert.equal(calls.getUser, 0);
      assert.deepEqual(calls.rpc, []);
    });
  }

  test(`${operation} rejects when Auth is already a different identity`, async () => {
    const { calls, invoke } = createHarness({
      operation,
      authUserResults: [authUser(AUTH_USER_B)],
    });

    await rejectsWithTechnicalError(invoke());
    assert.equal(calls.getUser, 1);
    assert.deepEqual(calls.rpc, []);
  });

  test(`${operation} rejects when Auth changes during profile resolution`, async () => {
    let finishRpc;
    let markRpcStarted;
    const rpcStarted = new Promise((resolve) => {
      markRpcStarted = resolve;
    });
    const pendingRpc = new Promise((resolve) => {
      finishRpc = resolve;
    });
    const { calls, invoke } = createHarness({
      operation,
      authUserResults: [authUser(AUTH_USER_A), authUser(AUTH_USER_B)],
      rpcResult: () => {
        markRpcStarted();
        return pendingRpc;
      },
    });

    const request = invoke();
    await rpcStarted;
    finishRpc(resolvedRpc(PROFILE_A));
    await rejectsWithTechnicalError(request);

    assert.equal(calls.getUser, 2);
    assert.deepEqual(calls.rpc, [['get_my_profile']]);
  });

  test(`${operation} rejects a session without a valid Auth UUID before resolution`, async () => {
    for (const invalidAuthUserId of [undefined, 'not-a-uuid']) {
      const { calls, invoke } = createHarness({
        operation,
        authResult: {
          data: { session: sessionFor(invalidAuthUserId) },
          error: null,
        },
      });

      await rejectsWithTechnicalError(invoke());
      assert.equal(calls.getUser, 0);
      assert.deepEqual(calls.rpc, []);
    }
  });

  test(`${operation} rejects Auth lookup errors before and after the RPC`, async () => {
    const authError = new Error('Auth lookup failed');
    const beforeRpc = createHarness({
      operation,
      authUserResults: [{ data: { user: null }, error: authError }],
    });
    await rejectsWithTechnicalError(beforeRpc.invoke());
    assert.equal(beforeRpc.calls.getUser, 1);
    assert.deepEqual(beforeRpc.calls.rpc, []);

    const afterRpc = createHarness({
      operation,
      authUserResults: [
        authUser(AUTH_USER_A),
        { data: { user: null }, error: authError },
      ],
    });
    await rejectsWithTechnicalError(afterRpc.invoke());
    assert.equal(afterRpc.calls.getUser, 2);
    assert.deepEqual(afterRpc.calls.rpc, [['get_my_profile']]);
  });

  test(`${operation} rejects RPC failures without returning a profile or token`, async () => {
    const { calls, invoke } = createHarness({
      operation,
      rpcResult: { data: null, error: new Error('RPC failed') },
    });

    await rejectsWithTechnicalError(invoke());
    assert.equal(calls.getUser, 2);
    assert.deepEqual(calls.rpc, [['get_my_profile']]);
  });
}

test('register without a session preserves the email-confirmation result and skips resolution', async () => {
  const { calls, invoke } = createHarness({
    operation: 'register',
    authResult: {
      data: { session: null, user: { id: AUTH_USER_A } },
      error: null,
    },
  });

  assert.deepEqual(await invoke(), {
    data: null,
    token: null,
    requiresEmailConfirmation: true,
  });
  assert.equal(calls.getUser, 0);
  assert.deepEqual(calls.rpc, []);
});
