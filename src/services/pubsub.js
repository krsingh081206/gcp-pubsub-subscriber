const { PubSub } = require('@google-cloud/pubsub');
const {
  trace,
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
} = require('@opentelemetry/api');
const config = require('../config');
const logger = require('./logger');
const { withSpan } = require('./telemetry');
const { summarizeMessage, safeError } = require('./logSafe');
const { processOrder } = require('../controllers/orderController');

const pubSubClient = new PubSub({
  projectId: config.gcp.projectId,
  enableOpenTelemetryTracing: true,
});
const subscription = pubSubClient.subscription(config.gcp.subscriptionId, {
  flowControl: config.gcp.flowControl,
});

const tracer = trace.getTracer('order-subscriber');

// Pub/Sub carries the W3C headers as `googclient_<name>` attributes.
const ATTRIBUTE_PREFIX = 'googclient_';
const attributeGetter = {
  keys: (carrier) =>
    Object.keys(carrier)
      .filter((key) => key.startsWith(ATTRIBUTE_PREFIX))
      .map((key) => key.slice(ATTRIBUTE_PREFIX.length)),
  get: (carrier, key) => carrier[`${ATTRIBUTE_PREFIX}${key}`],
};

// Never throws; falls back to a root context.
const getParentContext = (message) => {
  try {
    if (message.parentSpan) {
      return trace.setSpan(ROOT_CONTEXT, message.parentSpan);
    }
    return propagation.extract(ROOT_CONTEXT, message.attributes || {}, attributeGetter);
  } catch (err) {
    return ROOT_CONTEXT;
  }
};

// Records only the error type and code. The message text may contain PII.
const recordFailure = (span, error) => {
  try {
    const attributes = { 'order.outcome': 'failed' };
    const type = error && (error.name || (error.constructor && error.constructor.name));
    if (type) attributes['exception.type'] = String(type);
    if (error && error.code !== undefined && error.code !== null) {
      attributes['exception.code'] = String(error.code);
    }
    span.setAttributes(attributes);
    span.setStatus({ code: SpanStatusCode.ERROR });
  } catch (err) {
    // tracing must never affect message handling
  }
};

const ackWithSpan = (message) =>
  withSpan('order.ack', { 'messaging.gcp_pubsub.result': 'ack' }, () => message.ack());

const nackWithSpan = (message) =>
  withSpan('order.nack', { 'messaging.gcp_pubsub.result': 'nack' }, () => message.nack());

const messageHandler = async (message) => {
  const parentCtx = getParentContext(message);
  const span = tracer.startSpan(
    'order.process',
    {
      kind: SpanKind.INTERNAL,
      attributes: {
        'messaging.system': 'gcp_pubsub',
        'messaging.destination.name': config.gcp.subscriptionId,
        'messaging.message.id': message.id,
      },
    },
    parentCtx,
  );

  await context.with(trace.setSpan(parentCtx, span), async () => {
    try {
      const messageData = JSON.parse(message.data.toString());
      logger.info(`Received message ${message.id}.`, summarizeMessage(message, messageData));

      await processOrder(messageData);

      ackWithSpan(message);
      logger.info(`Acked message ${message.id}.`);
    } catch (error) {
      recordFailure(span, error);
      logger.error(
        `Error processing message ${message.id}.`,
        safeError(error, { messageId: message.id }),
      );
      try {
        nackWithSpan(message);
        logger.info(`Nacked message ${message.id}.`);
      } catch (nackError) {
        logger.error(
          `Failed to nack message ${message.id}.`,
          safeError(nackError, { messageId: message.id }),
        );
      }
    } finally {
      span.end();
    }
  });
};

const startSubscriber = () => {
  subscription.on('message', messageHandler);
  subscription.on('error', (error) => {
    logger.error('Received error from Pub/Sub subscription.', safeError(error));
  });

  logger.info(`Listening for messages on subscription: ${subscription.name}`, {
    flowControl: config.gcp.flowControl,
  });
};

const stopSubscriber = async () => {
  if (subscription) {
    logger.info('Closing Pub/Sub subscription...');
    await subscription.close();
    logger.info('Pub/Sub subscription closed.');
  }
};

module.exports = {
  startSubscriber,
  stopSubscriber,
};
