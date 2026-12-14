const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { listenOnLoopback } = require('./start-dev');

test('start-dev binds explicitly to the loopback interface', async () => {
  const server = http.createServer((_request, response) => response.end('ok'));
  try {
    await listenOnLoopback(server, 0);
    assert.equal(server.address().address, '127.0.0.1');
  } finally {
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  }
});
