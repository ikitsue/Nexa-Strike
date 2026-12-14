import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getDesktopStoragePublicUrl,
  getDesktopStoragePublicUrlFallbacks,
} from './storageUrls.mjs';

const BASE_URL = './';
const SUPABASE_URL = 'https://project.supabase.co';
const getFileUrl = (path) => getDesktopStoragePublicUrl(path, {
  baseUrl: BASE_URL,
  supabaseUrl: SUPABASE_URL,
});
const getFallbacks = (path, supabaseUrl = SUPABASE_URL) => (
  getDesktopStoragePublicUrlFallbacks(path, { baseUrl: BASE_URL, supabaseUrl })
);

test('preserves absolute Supabase and R2 URLs', () => {
  assert.equal(
    getFileUrl('https://project.supabase.co/storage/v1/object/public/maps/mirage.png'),
    'https://project.supabase.co/storage/v1/object/public/maps/mirage.png',
  );
  assert.equal(
    getFileUrl('https://images.nexa-strike.com/maps/mirage.png'),
    'https://images.nexa-strike.com/maps/mirage.png',
  );
});

test('resolves line zoom paths to the utility-points bucket', () => {
  assert.equal(
    getFileUrl('line-images/zoom in.png'),
    `${SUPABASE_URL}/storage/v1/object/public/utility-points/line-images/zoom%20in.png`,
  );
});

test('resolves explicit maps, utility-points, and clips paths to their buckets', () => {
  assert.equal(
    getFileUrl('maps/mirage.png'),
    `${SUPABASE_URL}/storage/v1/object/public/maps/mirage.png`,
  );
  assert.equal(
    getFileUrl('utility-points/42/smoke.png'),
    `${SUPABASE_URL}/storage/v1/object/public/utility-points/42/smoke.png`,
  );
  assert.equal(
    getFileUrl('clips/1760000000000-match.mp4'),
    `${SUPABASE_URL}/storage/v1/object/public/clips/1760000000000-match.mp4`,
  );
});

test('resolves numeric historical utility paths to utility-points', () => {
  assert.equal(
    getFileUrl('42/1760000000000-lineup.png'),
    `${SUPABASE_URL}/storage/v1/object/public/utility-points/42/1760000000000-lineup.png`,
  );
});

test('preserves local root and asset paths', () => {
  assert.equal(getFileUrl('/images/maps/mirage.png'), './images/maps/mirage.png');
  assert.equal(getFileUrl('images/maps/mirage.png'), './images/maps/mirage.png');
  assert.equal(getFileUrl('uploads/profile/avatar.png'), './uploads/profile/avatar.png');
});

test('does not construct Supabase URLs or undefined fallbacks without configuration', () => {
  assert.equal(
    getDesktopStoragePublicUrl('maps/mirage.png', { baseUrl: BASE_URL }),
    null,
  );
  assert.deepEqual(getFallbacks('maps/mirage.png', null), []);
  assert.deepEqual(getFallbacks('line-images/zoom.png', null), []);
  assert.deepEqual(getFallbacks('42/1760000000000-lineup.png', null), []);
  assert.deepEqual(getFallbacks('/images/maps/mirage.png', null), ['./images/maps/mirage.png']);
  assert.deepEqual(getFallbacks('uploads/profile/avatar.png', null), ['./uploads/profile/avatar.png']);
  assert.deepEqual(
    getFallbacks('https://images.nexa-strike.com/maps/mirage.png', null),
    ['https://images.nexa-strike.com/maps/mirage.png'],
  );
});

test('keeps configured storage fallbacks intact', () => {
  assert.deepEqual(getFallbacks('maps/mirage.png'), [
    `${SUPABASE_URL}/storage/v1/object/public/maps/mirage.png`,
    `${SUPABASE_URL}/storage/v1/object/public/utility-points/mirage.png`,
  ]);
  assert.deepEqual(getFallbacks('line-images/zoom.png'), [
    `${SUPABASE_URL}/storage/v1/object/public/utility-points/line-images/zoom.png`,
    `${SUPABASE_URL}/storage/v1/object/public/utility-points/line-images/zoom.png`,
    `${SUPABASE_URL}/storage/v1/object/public/maps/line-images/zoom.png`,
  ]);
});
