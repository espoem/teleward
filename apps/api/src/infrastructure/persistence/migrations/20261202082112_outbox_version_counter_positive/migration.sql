-- Backfill order of 20261130083255_outbox_order_and_bounds, recorded here because applied migrations are immutable:
-- it gave rows written before the counter existed their versions by `ORDER BY created_at, id`. Those rows have no
-- commit order to recover. `created_at` is the time the event was built, before the writer took any lock, and
-- PostgreSQL keeps no commit sequence for ordinary rows (`xmin` wraps and vacuum freezes it, so it is no better).
-- Event time is the closest order available. It differs from commit order only for events of one aggregate built
-- within milliseconds of each other, and only for rows that predate the counter; later rows are in commit order.
--
-- The counter starts at 0 and only goes up, so a stored value below 1 is corrupt.
ALTER TABLE "outbox_aggregate_versions" ADD CONSTRAINT "outbox_aggregate_versions_positive" CHECK ("last_version" >= 1);
