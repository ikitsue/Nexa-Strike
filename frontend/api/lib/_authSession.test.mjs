import assert from 'node:assert/strict';
import test from 'node:test';
import { signOutCurrentSession } from '../../../shared/authSession.mjs';

test('signs out only the current Supabase session', async () => {
  const calls = [];

  await signOutCurrentSession({
    signOut: async (options) => {
      calls.push(options);
      return { error: null };
    },
  });

  assert.deepEqual(calls, [{ scope: 'local' }]);
});

test('does not report logout success when Supabase returns an error', async () => {
  const error = new Error('Sign-out request failed');

  await assert.rejects(
    signOutCurrentSession({
      signOut: async () => ({ error }),
    }),
    (receivedError) => receivedError === error,
  );
});
