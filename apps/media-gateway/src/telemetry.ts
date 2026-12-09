import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { startNodeTelemetry } from '@teleward/runtime/telemetry';

startNodeTelemetry('teleward-media-gateway', [new HttpInstrumentation()]);
