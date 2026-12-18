const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createServer: createViteServer } = require('vite');
const {
  monitorDevelopmentServer,
  registerAppServerShutdown,
  startOwnedViteServer,
} = require('./developmentServer');

const createFakeServer = (listen, address = { address: '127.0.0.1', port: 3001 }) => {
  const httpServer = new EventEmitter();
  httpServer.address = () => address;
  return {
    httpServer,
    listen,
    close: async () => {},
  };
};

const listen = (server, port = 0) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address()));
});

const close = (server) => new Promise((resolve, reject) => {
  if (!server.listening) {
    resolve();
    return;
  }
  server.close((error) => (error ? reject(error) : resolve()));
});

test('fails closed when the Vite server factory is unavailable', async () => {
  await assert.rejects(
    startOwnedViteServer({
      createServer: async () => {
        throw new Error('Vite is unavailable');
      },
      ports: [3000, 3001],
    }),
    /Vite is unavailable/,
  );
});

test('retries an occupied port using a server created by the same process', async () => {
  const options = [];
  let closedServers = 0;
  const servers = [
    createFakeServer(async () => {
      const error = new Error('Port is occupied');
      error.code = 'EADDRINUSE';
      throw error;
    }),
    createFakeServer(async () => {}, { address: '127.0.0.1', port: 3001 }),
  ];
  servers[0].close = async () => { closedServers += 1; };
  const { server, url } = await startOwnedViteServer({
    createServer: async (configuration) => {
      options.push(configuration);
      return servers[options.length - 1];
    },
    configFile: 'vite.config.js',
    root: '.',
    ports: [3000, 3001],
  });

  assert.equal(server, servers[1]);
  assert.equal(url, 'http://127.0.0.1:3001/');
  assert.equal(closedServers, 1);
  assert.deepEqual(options.map((option) => option.server), [
    { host: '127.0.0.1', port: 3000, strictPort: true },
    { host: '127.0.0.1', port: 3001, strictPort: true },
  ]);
});

test('fails without a fallback when all owned server ports are occupied', async () => {
  const attemptedPorts = [];
  await assert.rejects(
    startOwnedViteServer({
      createServer: async ({ server: configuration }) => {
        attemptedPorts.push(configuration.port);
        return createFakeServer(async () => {
          const error = new Error('Port is occupied');
          error.code = 'EADDRINUSE';
          throw error;
        });
      },
      ports: [3000, 3001],
    }),
    /Port is occupied/,
  );
  assert.deepEqual(attemptedPorts, [3000, 3001]);
});

test('does not trust an HTTP response from a process occupying a candidate port', async () => {
  let untrustedRequests = 0;
  const untrustedServer = http.createServer((_request, response) => {
    untrustedRequests += 1;
    response.end('untrusted');
  });
  const occupiedAddress = await listen(untrustedServer);
  const createServer = async ({ server: configuration }) => {
    const httpServer = http.createServer((_request, response) => response.end('owned'));
    return {
      httpServer,
      listen: () => listen(httpServer, configuration.port),
      close: () => close(httpServer),
    };
  };

  let ownedServer;
  try {
    const owned = await startOwnedViteServer({
      createServer,
      ports: [occupiedAddress.port, 0],
    });
    ownedServer = owned.server;

    assert.notEqual(new URL(owned.url).port, String(occupiedAddress.port));
    assert.equal(untrustedRequests, 0);
    const responseBody = await new Promise((resolve, reject) => {
      http.get(owned.url, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve(body));
      }).on('error', reject);
    });
    assert.equal(responseBody, 'owned');
    assert.equal(untrustedRequests, 0);
  } finally {
    if (ownedServer) await ownedServer.close();
    await close(untrustedServer);
  }
});

test('starts a real Vite server on an owned port without loading environment files', async () => {
  const untrustedServer = http.createServer((_request, response) => response.end('untrusted'));
  const occupiedAddress = await listen(untrustedServer);
  const cacheDir = path.join(os.tmpdir(), `nexastrike-vite-test-${process.pid}-${Date.now()}`);
  let ownedServer;

  try {
    const owned = await startOwnedViteServer({
      createServer: (configuration) => createViteServer({
        ...configuration,
        cacheDir,
        configFile: false,
        envDir: false,
      }),
      root: path.resolve(__dirname, '..'),
      ports: [occupiedAddress.port, 0],
    });
    ownedServer = owned.server;
    assert.notEqual(new URL(owned.url).port, String(occupiedAddress.port));

    const statusCode = await new Promise((resolve, reject) => {
      http.get(owned.url, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      }).on('error', reject);
    });
    assert.equal(statusCode, 200);
  } finally {
    if (ownedServer) await ownedServer.close();
    await close(untrustedServer);
    await fs.rm(cacheDir, { recursive: true, force: true });
  }
});

test('rejects a server that does not bind to loopback and closes it', async () => {
  let closeCount = 0;
  const server = createFakeServer(async () => {}, { address: '0.0.0.0', port: 3001 });
  server.close = async () => { closeCount += 1; };

  await assert.rejects(
    startOwnedViteServer({
      createServer: async () => server,
      ports: [3001],
    }),
    /expected loopback address/,
  );
  assert.equal(closeCount, 1);
});

test('reports an unexpected development server stop', async () => {
  const server = createFakeServer(async () => {});
  let unexpectedStops = 0;
  monitorDevelopmentServer(server, () => { unexpectedStops += 1; });

  server.httpServer.emit('close');
  assert.equal(unexpectedStops, 1);
});

test('closes the app servers before allowing the app to quit', async () => {
  const app = new EventEmitter();
  let closeCount = 0;
  let quitCount = 0;
  app.quit = () => { quitCount += 1; };
  registerAppServerShutdown(
    app,
    async () => { closeCount += 1; },
    (error) => { throw error; },
  );

  const makeQuitEvent = () => ({
    prevented: false,
    preventDefault() { this.prevented = true; },
  });
  const firstQuit = makeQuitEvent();
  const secondQuit = makeQuitEvent();
  app.emit('before-quit', firstQuit);
  app.emit('before-quit', secondQuit);

  assert.equal(firstQuit.prevented, true);
  assert.equal(secondQuit.prevented, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closeCount, 1);
  assert.equal(quitCount, 1);
});
