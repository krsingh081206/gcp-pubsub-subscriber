// Must be first: starts OpenTelemetry before pg / pubsub are loaded.
const { shutdownTelemetryBounded } = require('./services/telemetry');
const logger = require('./services/logger');
const { safeError } = require('./services/logSafe');
const { connectDatabase, closeDatabase } = require('./services/database');
const { startSubscriber, stopSubscriber } = require('./services/pubsub');

let shuttingDown = false;

const shutdown = async (signal) => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  logger.info(`${signal} signal received. Shutting down gracefully.`);

  try {
    await stopSubscriber();
    await closeDatabase();
  } catch (error) {
    logger.error('Graceful shutdown failed.', safeError(error));
    try {
      await shutdownTelemetryBounded();
    } catch (telemetryError) {
      logger.error('Telemetry shutdown failed.', safeError(telemetryError));
    }
    process.exit(1);
    return;
  }

  try {
    await shutdownTelemetryBounded();
  } catch (telemetryError) {
    logger.error('Telemetry shutdown failed.', safeError(telemetryError));
  }
  process.exit(0);
};

const start = async () => {
  try {
    await connectDatabase();
    startSubscriber();
  } catch (error) {
    logger.error('Application failed to start.', { error: error.message, stack: error.stack });
    process.exit(1);
  }
};

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});

process.on('SIGINT', () => {
  shutdown('SIGINT');
});

process.on('unhandledRejection', (error) => {
  logger.error('Unhandled promise rejection.', { error: error?.message, stack: error?.stack });
});

process.on('uncaughtException', async (error) => {
  logger.error('Uncaught exception.', safeError(error));
  try {
    await shutdownTelemetryBounded();
  } catch (telemetryError) {
    logger.error('Telemetry shutdown failed.', safeError(telemetryError));
  }
  process.exit(1);
});

start();
