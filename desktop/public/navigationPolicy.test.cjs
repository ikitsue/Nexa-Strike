const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {
  attachNavigationPolicy,
  isAppOriginNavigation,
  isHttpsExternalUrl,
} = require('./navigationPolicy');

test('allows app-origin navigations and rejects other origins', () => {
  const appUrl = 'http://127.0.0.1:43127/';

  assert.equal(isAppOriginNavigation('http://127.0.0.1:43127/maps', appUrl), true);
  assert.equal(isAppOriginNavigation('http://127.0.0.1:43127/', 'not a URL'), false);
  assert.equal(isAppOriginNavigation('/maps', appUrl), false);
  assert.equal(isAppOriginNavigation('http://127.0.0.1:43128/', appUrl), false);
  assert.equal(isAppOriginNavigation('https://127.0.0.1:43127/', appUrl), false);
  assert.equal(isAppOriginNavigation('https://example.com/', appUrl), false);
  assert.equal(isAppOriginNavigation('not a URL', appUrl), false);
});

test('only accepts HTTPS URLs for external windows', () => {
  assert.equal(isHttpsExternalUrl('https://example.com/'), true);
  assert.equal(isHttpsExternalUrl('http://example.com/'), false);
  assert.equal(isHttpsExternalUrl('javascript:alert(1)'), false);
  assert.equal(isHttpsExternalUrl('file:///etc/passwd'), false);
  assert.equal(isHttpsExternalUrl(undefined), false);
  assert.equal(isHttpsExternalUrl('https://[invalid/'), false);
});

test('prevents redirects to an origin not owned by the app', () => {
  const webContents = new EventEmitter();
  let windowOpenHandler;
  webContents.setWindowOpenHandler = (handler) => {
    windowOpenHandler = handler;
  };
  const openExternal = () => Promise.resolve();
  const reportError = () => {};
  const appUrl = 'http://127.0.0.1:3001/';

  attachNavigationPolicy(webContents, appUrl, openExternal, reportError);

  const navigationEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  webContents.emit('will-navigate', navigationEvent, 'https://example.com/');
  assert.equal(navigationEvent.prevented, true);

  const redirectEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  webContents.emit('will-redirect', redirectEvent, 'not a URL');
  assert.equal(redirectEvent.prevented, true);

  const sameOriginEvent = { prevented: false, preventDefault() { this.prevented = true; } };
  webContents.emit('will-navigate', sameOriginEvent, 'http://127.0.0.1:3001/maps');
  assert.equal(sameOriginEvent.prevented, false);

  assert.deepEqual(windowOpenHandler({ url: 'https://example.com/' }), { action: 'deny' });
  assert.deepEqual(windowOpenHandler({ url: 'javascript:alert(1)' }), { action: 'deny' });
});

test('does not expose the preload bridge to a subframe', () => {
  const preloadSource = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  const runPreload = vm.runInNewContext(`(function(require, process) { ${preloadSource}\n})`);
  const requireCalls = [];
  let bridgeExposures = 0;
  const electronStub = {
    contextBridge: {
      exposeInMainWorld() {
        bridgeExposures += 1;
      },
    },
    ipcRenderer: {},
  };
  const mockedRequire = (moduleName) => {
    requireCalls.push(moduleName);
    return electronStub;
  };

  runPreload(mockedRequire, { isMainFrame: false, platform: 'win32' });
  assert.deepEqual(requireCalls, []);
  assert.equal(bridgeExposures, 0);

  runPreload(mockedRequire, { isMainFrame: true, platform: 'win32' });
  assert.deepEqual(requireCalls, ['electron']);
  assert.equal(bridgeExposures, 1);
});
