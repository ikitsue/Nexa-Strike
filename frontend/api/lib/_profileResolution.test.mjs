import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCurrentUserProfile,
  isResolvedProfile,
  isValidAuthUserId,
  ProfileResolutionError,
  requireResolvedProfile,
  resolveMyProfile,
} from '../../../shared/profileResolution.mjs';
import { resolveMyProfile as resolveWebProfile } from '../../src/api/profileResolution.mjs';

const AUTH_USER_ID = '123e4567-e89b-12d3-a456-426614174000';

const profile = {
  id: 17,
  email: 'linked@example.invalid',
  username: 'linked_user',
  role: 'user',
  banned: false,
};

const createSupabase = (response, authUserIds = [AUTH_USER_ID]) => {
  const calls = [];
  const authUserCalls = [];
  let authUserIndex = 0;
  return {
    calls,
    authUserCalls,
    supabase: {
      auth: {
        getUser: async () => {
          authUserCalls.push('getUser');
          const index = Math.min(authUserIndex, authUserIds.length - 1);
          authUserIndex += 1;
          return {
            data: { user: authUserIds[index] ? { id: authUserIds[index] } : null },
            error: null,
          };
        },
      },
      rpc: async (...args) => {
        calls.push(args);
        return typeof response === 'function' ? response(...args) : response;
      },
    },
  };
};

test('resolves a profile through the parameterless current-user RPC', async () => {
  const { calls, supabase } = createSupabase({
    data: { status: 'resolved', reason: null, profile },
    error: null,
  });

  assert.deepEqual(await resolveMyProfile(supabase, AUTH_USER_ID), { status: 'resolved', profile });
  assert.deepEqual(calls, [['get_my_profile']]);
});

test('preserves explicit non-resolved profile states without returning a profile', async () => {
  for (const status of ['not_found', 'reconciliation_required', 'identity_conflict']) {
    const { supabase } = createSupabase({
      data: { status, reason: 'test_reason', profile: null },
      error: null,
    });

    assert.deepEqual(await resolveMyProfile(supabase), {
      status,
      reason: 'test_reason',
      profile: null,
      user: null,
    });
  }
});

test('maps RPC and malformed payload failures to technical_error', async () => {
  const { supabase: failingSupabase } = createSupabase({
    data: null,
    error: { code: 'XX000' },
  });
  const thrownSupabase = {
    rpc: async () => {
      throw new Error('RPC transport failed');
    },
  };
  const { supabase: malformedSupabase } = createSupabase({
    data: { status: 'resolved', profile: { id: 'not-an-integer', email: 'x@example.invalid' } },
    error: null,
  });

  const failingResolution = await resolveMyProfile(failingSupabase, AUTH_USER_ID);
  const thrownResolution = await resolveMyProfile(thrownSupabase, AUTH_USER_ID);
  const malformedResolution = await resolveMyProfile(malformedSupabase, AUTH_USER_ID);
  assert.equal(failingResolution.status, 'technical_error');
  assert.equal(failingResolution.user, null);
  assert.equal(failingResolution.profile, null);
  assert.equal(thrownResolution.status, 'technical_error');
  assert.equal(malformedResolution.status, 'technical_error');
});

test('accepts both recognized roles and strict banned booleans without normalizing email', async () => {
  for (const role of ['admin', 'user']) {
    for (const banned of [false, true]) {
      const email = '  linked@example.invalid  ';
      const candidate = { ...profile, email, role, banned };
      const { supabase } = createSupabase({
        data: { status: 'resolved', profile: candidate },
        error: null,
      });

      const resolution = await resolveWebProfile(supabase);
      assert.deepEqual(resolution, { status: 'resolved', profile: candidate });
      assert.equal(resolution.profile.email, email);
      assert.equal(isResolvedProfile(resolution.profile), true);
    }
  }
});

test('rejects invalid resolved profile fields fail-closed', async () => {
  const invalidProfiles = [
    { ...profile, banned: null },
    { ...profile, banned: undefined },
    { ...profile, banned: 'false' },
    { ...profile, role: 'owner' },
    { ...profile, role: null },
    { ...profile, id: -1 },
    { ...profile, id: 1.5 },
    { ...profile, id: Number.MAX_SAFE_INTEGER + 1 },
    { ...profile, email: '' },
    { ...profile, email: '   ' },
  ];

  for (const invalidProfile of invalidProfiles) {
    const { supabase } = createSupabase({
      data: { status: 'resolved', profile: invalidProfile },
      error: null,
    });

    const resolution = await resolveMyProfile(supabase, AUTH_USER_ID);
    assert.equal(resolution.status, 'technical_error');
    assert.equal(resolution.user, null);
    assert.equal(resolution.profile, null);
  }
});

test('validates UUID Auth identifiers without requiring a UUID version', async () => {
  assert.equal(isValidAuthUserId(AUTH_USER_ID), true);
  assert.equal(isValidAuthUserId('00000000-0000-0000-0000-000000000000'), true);

  const { calls, supabase } = createSupabase({
    data: { status: 'resolved', profile },
    error: null,
  });
  const resolution = await resolveMyProfile(supabase, 'not-a-uuid');

  assert.equal(resolution.status, 'technical_error');
  assert.equal(resolution.user, null);
  assert.equal(resolution.profile, null);
  assert.deepEqual(calls, []);
});

test('rejects all non-resolved statuses as profiles and unknown statuses as technical errors', async () => {
  for (const status of ['not_found', 'reconciliation_required', 'identity_conflict']) {
    const { supabase } = createSupabase({
      data: { status, profile: null },
      error: null,
    });
    const resolution = await resolveMyProfile(supabase, AUTH_USER_ID);
    assert.equal(resolution.status, status);
    assert.equal(resolution.user, null);
  }

  const { supabase } = createSupabase({
    data: { status: 'unexpected', profile: null },
    error: null,
  });
  const resolution = await resolveMyProfile(supabase, AUTH_USER_ID);
  assert.equal(resolution.status, 'technical_error');
  assert.equal(resolution.user, null);
});

test('rejects a profile response when the authenticated identity changed during the RPC', async () => {
  let finishRpc;
  let markRpcStarted;
  const rpcStarted = new Promise((resolve) => {
    markRpcStarted = resolve;
  });
  const { calls, supabase } = createSupabase(
    () => {
      markRpcStarted();
      return new Promise((resolve) => {
        finishRpc = resolve;
      });
    },
    [AUTH_USER_ID, '223e4567-e89b-12d3-a456-426614174000'],
  );
  const request = getCurrentUserProfile(supabase);

  await rpcStarted;
  finishRpc({ data: { status: 'resolved', profile }, error: null });
  await assert.rejects(
    request,
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(calls, [['get_my_profile']]);
});

test('rejects a profile request whose expected Auth identity is no longer current', async () => {
  const { calls, supabase } = createSupabase({
    data: { status: 'resolved', profile },
    error: null,
  }, ['223e4567-e89b-12d3-a456-426614174000']);

  await assert.rejects(
    getCurrentUserProfile(supabase, AUTH_USER_ID),
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(calls, []);
});

test('requireResolvedProfile rejects unresolved identities with a typed status', async () => {
  const { supabase } = createSupabase({
    data: { status: 'reconciliation_required', profile: null },
    error: null,
  });

  await assert.rejects(
    requireResolvedProfile(supabase, AUTH_USER_ID),
    (error) => error instanceof ProfileResolutionError
      && error.status === 'reconciliation_required',
  );
});

test('requireResolvedProfile returns a profile when the captured identity remains current', async () => {
  const { calls, authUserCalls, supabase } = createSupabase({
    data: { status: 'resolved', profile },
    error: null,
  }, [AUTH_USER_ID, AUTH_USER_ID]);

  assert.deepEqual(await requireResolvedProfile(supabase), profile);
  assert.deepEqual(calls, [['get_my_profile']]);
  assert.deepEqual(authUserCalls, ['getUser', 'getUser']);
});

test('requireResolvedProfile does not use a caller UUID in place of the Auth identity', async () => {
  const { calls, authUserCalls, supabase } = createSupabase({
    data: { status: 'resolved', profile },
    error: null,
  }, ['223e4567-e89b-12d3-a456-426614174000']);

  await assert.rejects(
    requireResolvedProfile(supabase, AUTH_USER_ID),
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(calls, []);
  assert.deepEqual(authUserCalls, ['getUser']);
});

test('requireResolvedProfile rejects an RPC result after the Auth identity changes', async () => {
  let finishRpc;
  let markRpcStarted;
  const rpcStarted = new Promise((resolve) => {
    markRpcStarted = resolve;
  });
  const { calls, authUserCalls, supabase } = createSupabase(
    () => {
      markRpcStarted();
      return new Promise((resolve) => {
        finishRpc = resolve;
      });
    },
    [AUTH_USER_ID, '223e4567-e89b-12d3-a456-426614174000'],
  );
  const request = requireResolvedProfile(supabase, AUTH_USER_ID);

  await rpcStarted;
  finishRpc({ data: { status: 'resolved', profile }, error: null });
  await assert.rejects(
    request,
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(calls, [['get_my_profile']]);
  assert.deepEqual(authUserCalls, ['getUser', 'getUser']);
});

test('requireResolvedProfile does not surface a stale resolution status for a new identity', async () => {
  const { supabase } = createSupabase({
    data: { status: 'not_found', profile: null },
    error: null,
  }, [AUTH_USER_ID, '223e4567-e89b-12d3-a456-426614174000']);

  await assert.rejects(
    requireResolvedProfile(supabase),
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
});

test('requireResolvedProfile rejects an RPC result after Auth signs out', async () => {
  let finishRpc;
  let markRpcStarted;
  const rpcStarted = new Promise((resolve) => {
    markRpcStarted = resolve;
  });
  const { authUserCalls, supabase } = createSupabase(
    () => {
      markRpcStarted();
      return new Promise((resolve) => {
        finishRpc = resolve;
      });
    },
    [AUTH_USER_ID, null],
  );
  const request = requireResolvedProfile(supabase);

  await rpcStarted;
  finishRpc({ data: { status: 'resolved', profile }, error: null });
  await assert.rejects(
    request,
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(authUserCalls, ['getUser', 'getUser']);
});

test('requireResolvedProfile rejects malformed RPC profiles', async () => {
  const { calls, supabase } = createSupabase({
    data: { status: 'resolved', profile: { ...profile, banned: 'false' } },
    error: null,
  }, [AUTH_USER_ID, AUTH_USER_ID]);

  await assert.rejects(
    requireResolvedProfile(supabase),
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(calls, [['get_my_profile']]);
});

test('requireResolvedProfile preserves typed RPC failure status', async () => {
  const { calls, authUserCalls, supabase } = createSupabase({
    data: null,
    error: { code: 'XX000' },
  }, [AUTH_USER_ID, AUTH_USER_ID]);

  await assert.rejects(
    requireResolvedProfile(supabase),
    (error) => error instanceof ProfileResolutionError
      && error.status === 'technical_error',
  );
  assert.deepEqual(calls, [['get_my_profile']]);
  assert.deepEqual(authUserCalls, ['getUser', 'getUser']);
});
