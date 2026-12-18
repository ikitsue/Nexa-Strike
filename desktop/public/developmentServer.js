const DEVELOPMENT_PORTS = Object.freeze([3000, 3001, 3002, 3003, 3004, 3005, 3006]);
const LOOPBACK_HOST = '127.0.0.1';

const startOwnedViteServer = async ({
  createServer,
  configFile,
  root,
  ports = DEVELOPMENT_PORTS,
}) => {
  if (typeof createServer !== 'function') {
    throw new TypeError('A Vite createServer function is required');
  }
  if (!Array.isArray(ports) || ports.length === 0
    || ports.some((port) => !Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new TypeError('At least one valid development port is required');
  }

  for (let index = 0; index < ports.length; index += 1) {
    let server;
    try {
      server = await createServer({
        configFile,
        root,
        server: {
          host: LOOPBACK_HOST,
          port: ports[index],
          strictPort: true,
        },
      });

      await server.listen();
      const address = server.httpServer.address();
      if (!address
        || typeof address === 'string'
        || address.address !== LOOPBACK_HOST
        || !Number.isInteger(address.port)
        || address.port < 1
        || address.port > 65535) {
        throw new Error('Vite did not bind to the expected loopback address');
      }

      return {
        server,
        url: `http://${LOOPBACK_HOST}:${address.port}/`,
      };
    } catch (error) {
      if (server) {
        try {
          await server.close();
        } catch (closeError) {
          throw new AggregateError(
            [error, closeError],
            'Vite failed to start and its server could not be closed',
          );
        }
      }

      const portIsOccupied = error.code === 'EADDRINUSE'
        || error.message === `Port ${ports[index]} is already in use`;
      if (portIsOccupied && index < ports.length - 1) {
        continue;
      }
      throw error;
    }
  }

  throw new Error('No available loopback development port was found');
};

const monitorDevelopmentServer = (server, onUnexpectedStop) => {
  let stopping = false;
  let closePromise;

  server.httpServer.once('close', () => {
    if (!stopping) onUnexpectedStop();
  });

  return () => {
    if (!closePromise) {
      stopping = true;
      closePromise = Promise.resolve().then(() => server.close());
    }
    return closePromise;
  };
};

const registerAppServerShutdown = (app, closeServers, reportError) => {
  let closePromise;
  let shutdownComplete = false;

  app.on('before-quit', (event) => {
    if (shutdownComplete) return;
    event.preventDefault();
    if (closePromise) return;

    closePromise = Promise.resolve()
      .then(closeServers)
      .then(() => {
        shutdownComplete = true;
        app.quit();
      })
      .catch((error) => {
        reportError(error);
        shutdownComplete = true;
        app.quit();
      });
  });
};

module.exports = {
  DEVELOPMENT_PORTS,
  LOOPBACK_HOST,
  monitorDevelopmentServer,
  registerAppServerShutdown,
  startOwnedViteServer,
};
