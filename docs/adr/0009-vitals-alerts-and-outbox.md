# ADR 0009: Vitals, Alerts and the Outbox

## Status

Accepted

## Context

Ticket 11 adds live vital-sign Observations over SSE, threshold Alerts, a GraphQL acknowledge mutation, and the outbox path to a notification Lambda.

## Decision

- SSE uses native Express `res.write` framing; `eventsource-parser` is used on the client. `Last-Event-ID` is read from the header and replayed from the durable `monitoring_ward_events` table keyed by `(station_id, seq)`. Heartbeats are sent every 15 seconds. Auth uses the Bearer token in the `Authorization` header, rate-limited before auth.
- Thresholds are a zod/mini-validated typed config (`ThresholdSchema`). Severity is `normal`, `warning` or `critical`, each shown with a token colour, a shape and a text label.
- Acknowledgement runs in a transaction that also appends an outbox row and a ward event.
- The outbox relay publishes CloudEvents to EventBridge in batches of at most 10 and checks `FailedEntryCount`.
- EventBridge routes to SQS with a dead-letter queue (`maxReceiveCount: 3`). The notification Lambda uses `ReportBatchItemFailures` and an idempotent consumer keyed by event id.

## Consequences

- Replay is bounded to the most recent 1000 events per station.
- The Lambda handler is importable for tests and keeps processed event ids in memory.
