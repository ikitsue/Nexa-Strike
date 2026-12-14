import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getLocalStorageKeys,
  readLocalStorage,
  readSessionStorage,
  removeSessionStorage,
  writeLocalStorage,
  writeSessionStorage,
} from './browserStorage.mjs';

const replaceWindow = (value) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value,
  });
  return () => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  };
};

test('browser storage helpers tolerate blocked storage and report failures', (context) => {
  const restoreWindow = replaceWindow({
    get localStorage() {
      throw new DOMException('Storage is unavailable', 'SecurityError');
    },
    get sessionStorage() {
      throw new DOMException('Storage is unavailable', 'SecurityError');
    },
  });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  context.after(() => {
    console.warn = originalWarn;
    restoreWindow();
  });

  assert.equal(readLocalStorage('theme'), null);
  assert.equal(readSessionStorage('token'), null);
  assert.equal(writeLocalStorage('theme', 'dark'), false);
  assert.equal(writeSessionStorage('token', 'token'), false);
  assert.equal(removeSessionStorage('token'), false);
  assert.deepEqual(getLocalStorageKeys(), []);
  assert.equal(warnings.length, 6);
});

test('browser storage helpers read, write, remove, and list stored values', (context) => {
  const makeStorage = () => {
    const values = new Map();
    const storage = {};
    Object.defineProperties(storage, {
      getItem: { value: (key) => values.get(key) || null },
      setItem: { value: (key, value) => values.set(key, String(value)) },
      removeItem: { value: (key) => values.delete(key) },
    });
    return storage;
  };
  const localStorage = makeStorage();
  const sessionValues = new Map();
  const sessionStorage = {
    getItem: (key) => sessionValues.get(key) || null,
    setItem: (key, value) => sessionValues.set(key, String(value)),
    removeItem: (key) => sessionValues.delete(key),
  };
  Object.defineProperties(localStorage, {
    theme: { enumerable: true, get: () => localStorage.getItem('theme') },
    language: { enumerable: true, get: () => localStorage.getItem('language') },
  });
  const restoreWindow = replaceWindow({ localStorage, sessionStorage });
  context.after(restoreWindow);

  assert.equal(writeLocalStorage('theme', 'light'), true);
  assert.equal(writeLocalStorage('language', 'fr'), true);
  assert.equal(readLocalStorage('theme'), 'light');
  assert.deepEqual(getLocalStorageKeys(), ['theme', 'language']);
  assert.equal(writeSessionStorage('token', 'session-token'), true);
  assert.equal(readSessionStorage('token'), 'session-token');
  assert.equal(removeSessionStorage('token'), true);
  assert.equal(readSessionStorage('token'), null);
});
