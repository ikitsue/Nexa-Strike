import assert from 'node:assert/strict';
import test from 'node:test';
import { isActiveAdminProfile } from '../../../shared/adminAccess.mjs';

const profileCases = [
  ['active admin', { role: 'admin', banned: false }, true],
  ['banned admin', { role: 'admin', banned: true }, false],
  ['admin with null ban status', { role: 'admin', banned: null }, false],
  ['admin without ban status', { role: 'admin' }, false],
  ['admin with non-boolean ban status', { role: 'admin', banned: 'false' }, false],
  ['active non-admin', { role: 'user', banned: false }, false],
  ['missing profile', null, false],
  ['undefined profile', undefined, false],
];

for (const [description, profile, expected] of profileCases) {
  test(`active-admin predicate: ${description}`, () => {
    assert.equal(isActiveAdminProfile(profile), expected);
  });
}
