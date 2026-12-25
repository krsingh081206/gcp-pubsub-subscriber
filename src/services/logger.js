const winston = require('winston');
const { trace, isSpanContextValid } = require('@opentelemetry/api');
const config = require('../config');

const SEVERITY = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARNING',
  error: 'ERROR',
};

// Adds Cloud Logging severity and, when a valid span is active, trace correlation fields.
const traceFields = winston.format((info) => {
  info.severity = SEVERITY[info.level] || 'DEFAULT';

  const span = trace.getActiveSpan();
  const spanContext = span && span.spanContext();
  if (spanContext && isSpanContextValid(spanContext)) {
    info['logging.googleapis.com/trace'] = `projects/${config.gcp.projectId}/traces/${spanContext.traceId}`;
    info['logging.googleapis.com/spanId'] = spanContext.spanId;
    info['logging.googleapis.com/trace_sampled'] = (spanContext.traceFlags & 1) === 1;
  }
  return info;
});

const logger = winston.createLogger({
  level: config.logLevel,
  format: winston.format.combine(traceFields(), winston.format.timestamp(), winston.format.json()),
  transports: [new winston.transports.Console()],
  exitOnError: false,
});

logger.stream = {
  write: (message) => logger.info(message.trim()),
};

module.exports = logger;
