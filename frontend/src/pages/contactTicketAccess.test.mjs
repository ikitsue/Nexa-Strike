import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getContactTicketAccessState,
  invokeTicketCreateIfProfileResolved,
} from './contactTicketAccess.mjs';

const accessCases = [
  {
    name: 'auth status is still loading',
    authState: { authStatus: 'loading', profileStatus: null, user: null },
    expected: 'auth_loading',
  },
  {
    name: 'signed out',
    authState: { authStatus: 'unauthenticated', profileStatus: null, user: null },
    expected: 'signed_out',
  },
  {
    name: 'authenticated while profile is loading',
    authState: { authStatus: 'authenticated', profileStatus: 'loading', user: null },
    expected: 'profile_loading',
  },
  {
    name: 'authenticated while profile is unresolved',
    authState: { authStatus: 'authenticated', profileStatus: 'technical_error', user: null },
    expected: 'profile_unavailable',
  },
  {
    name: 'authenticated with a resolved profile',
    authState: {
      authStatus: 'authenticated',
      profileStatus: 'resolved',
      user: { authUserId: 'auth-user-id' },
    },
    expected: 'ready',
  },
];

test('distinguishes Contact authentication and profile states', () => {
  for (const { name, authState, expected } of accessCases) {
    assert.equal(getContactTicketAccessState(authState), expected, name);
  }
});

test('invokes ticket creation only with an authenticated, resolved profile', () => {
  for (const { name, authState, expected } of accessCases) {
    let createCalls = 0;
    const request = Promise.resolve();
    const result = invokeTicketCreateIfProfileResolved(authState, () => {
      createCalls += 1;
      return request;
    });

    assert.equal(result.accessState, expected, name);
    assert.equal(createCalls, expected === 'ready' ? 1 : 0, name);
    assert.equal(result.request, expected === 'ready' ? request : null, name);
  }

  let createCalls = 0;
  const invalidResolvedProfile = invokeTicketCreateIfProfileResolved(
    {
      authStatus: 'authenticated',
      profileStatus: 'resolved',
      user: {},
    },
    () => {
      createCalls += 1;
    },
  );
  assert.equal(invalidResolvedProfile.accessState, 'profile_unavailable');
  assert.equal(createCalls, 0);
});
