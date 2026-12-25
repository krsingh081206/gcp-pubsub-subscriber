const { NodeSDK } = require('@opentelemetry/sdk-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-grpc');
const { Resource } = require('@opentelemetry/resources');
const { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } = require('@opentelemetry/semantic-conventions');
const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');
const { trace, context, SpanStatusCode } = require('@opentelemetry/api');
const config = require('../config');
const { version } = require('../../package.json');

const SHUTDOWN_TIMEOUT_MS = 5000;
const TRACER_NAME = 'order-subscriber';

// Returns the started NodeSDK, or null when disabled or when init failed.
function initTelemetry() {
  if (config.otel.sdkDisabled) return null;
  try {
    const sdk = new NodeSDK({
      resource: new Resource({
        [ATTR_SERVICE_NAME]: config.otel.serviceName,
        [ATTR_SERVICE_VERSION]: version,
      }),
      // No arguments: the endpoint comes from OTEL_EXPORTER_OTLP_* variables.
      traceExporter: new OTLPTraceExporter(),
      instrumentations: [new PgInstrumentation({ enhancedDatabaseReporting: false })],
    });
    sdk.start();
    return sdk;
  } catch (err) {
    console.error('OTel init failed; continuing without tracing', err);
    return null;
  }
}

const otelSdk = initTelemetry();

// Record only exception type/code. The message text is never recorded (may contain PII).
function recordError(span, err) {
  try {
    const attrs = {};
    const type = err && (err.name || (err.constructor && err.constructor.name));
    if (type) attrs['exception.type'] = String(type);
    if (err && err.code !== undefined && err.code !== null) attrs['exception.code'] = String(err.code);
    span.setAttributes(attrs);
    span.setStatus({ code: SpanStatusCode.ERROR });
  } catch (_) {
    // tracing must never alter the caller's error
  }
}

function endSpan(span) {
  try {
    span.end();
  } catch (_) {
    // ignore
  }
}

// Runs fn inside a child span of the active context. Supports sync and async fn.
function withSpan(name, attrs, fn) {
  if (!otelSdk) return fn();

  const span = trace.getTracer(TRACER_NAME).startSpan(name, { attributes: attrs || {} });
  const ctx = trace.setSpan(context.active(), span);

  let result;
  try {
    result = context.with(ctx, fn);
  } catch (err) {
    recordError(span, err);
    endSpan(span);
    throw err;
  }

  if (result && typeof result.then === 'function') {
    return Promise.resolve(result).then(
      (value) => {
        endSpan(span);
        return value;
      },
      (err) => {
        recordError(span, err);
        endSpan(span);
        throw err;
      },
    );
  }

  endSpan(span);
  return result;
}

async function shutdownTelemetry() {
  if (!otelSdk) return;
  await otelSdk.shutdown();
}

// Never rejects; settles within SHUTDOWN_TIMEOUT_MS; always clears its timer.
async function shutdownTelemetryBounded() {
  if (!otelSdk) return;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
  });
  try {
    await Promise.race([shutdownTelemetry(), timeout]);
  } catch (err) {
    console.error('OTel shutdown failed', err);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { initTelemetry, withSpan, shutdownTelemetry, shutdownTelemetryBounded };
