import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { startNodeTelemetry } from '@teleward/runtime/telemetry';

startNodeTelemetry('teleward-api', [new HttpInstrumentation(), new ExpressInstrumentation(), new PgInstrumentation()]);
