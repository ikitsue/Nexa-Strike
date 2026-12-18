const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const electronBinary = require('electron');

const signalExitCode = (signal) => {
  const signalNumber = os.constants.signals[signal];
  return Number.isInteger(signalNumber) ? 128 + signalNumber : 1;
};

const launchElectron = ({
  spawnProcess = spawn,
  parentProcess = process,
  executable = electronBinary,
  cwd = path.resolve(__dirname, '..'),
  logger = console,
} = {}) => {
  let child;
  try {
    child = spawnProcess(executable, ['.'], {
      cwd,
      stdio: 'inherit',
      env: {
        ...parentProcess.env,
        NEXASTRIKE_ELECTRON_DEV: '1',
      },
    });
  } catch (error) {
    logger.error('Failed to start Electron:', error);
    parentProcess.exitCode = 1;
    return undefined;
  }

  let settled = false;
  const signalHandlers = new Map();
  const removeSignalHandlers = () => {
    for (const [signal, handler] of signalHandlers) {
      parentProcess.removeListener(signal, handler);
    }
    signalHandlers.clear();
  };

  for (const signal of ['SIGINT', 'SIGTERM']) {
    const handler = () => {
      if (settled) return;
      try {
        child.kill(signal);
      } catch (error) {
        logger.error(`Failed to forward ${signal} to Electron:`, error);
        parentProcess.exitCode = 1;
      }
    };
    signalHandlers.set(signal, handler);
    parentProcess.on(signal, handler);
  }

  child.once('error', (error) => {
    if (settled) return;
    settled = true;
    removeSignalHandlers();
    logger.error('Failed to start Electron:', error);
    parentProcess.exitCode = 1;
  });

  child.once('exit', (code, signal) => {
    if (settled) return;
    settled = true;
    removeSignalHandlers();
    if (signal) {
      logger.error(`Electron exited after receiving ${signal}.`);
    }
    parentProcess.exitCode = signal
      ? signalExitCode(signal)
      : code === null ? 1 : code;
  });

  return child;
};

if (require.main === module) {
  launchElectron();
}

module.exports = { launchElectron };
