# ADR 0014: AI triage assistant

## Status

Accepted.

## Context

Ticket 22 gives a clinician a chat assistant for a waiting patient. It answers in a stream, can read recent Observations and propose a triage urgency through server tools, and says plainly when a quota is used up. The model runs on OpenRouter's `:free` tier, which allows 20 requests a minute and 50 a day under 10 USD of purchased credit, shared by the whole account. The model's output and the patient's own words are both untrusted, and the assistant touches a clinical decision.

## Decision

### Stack and models

- Server: `@tanstack/ai` 1.8.0 (the spec pin) with `@tanstack/ai-openrouter` 1.1.2. `chat()` runs the agent loop with two server tools; `toServerSentEventsStream` writes the SSE body. Client: `@tanstack/ai-react` 1.0.2 and `@tanstack/ai-client` 1.1.1 (`useChat`, `fetchServerSentEvents`). The assistant is the one place where the browser's I/O is not a redux-saga: `useChat` owns the conversation, its pending approval and its stream, and nothing of it is kept outside the component. Everything else on the Schedule page stays in the sagas.
- The versions follow the two-week rule except where the spec pin forces otherwise. `@tanstack/ai` 1.8.0 was published on 2026-11-20 and requires `@tanstack/ai-event-client` `^1.1.0` (2026-11-19); both are younger than 14 days at the time of writing and are accepted as the spec pin. `pnpm-workspace.yaml` `overrides` hold `@tanstack/ai-event-client` at 1.1.0 and `@tanstack/store` at 0.11.2, so no caret range pulls in anything newer. `@openrouter/sdk` 0.13.20 (Apache-2.0, 2026-06-26) has a `prepare` script that `allowBuilds` leaves off; the package ships built.
- Model ids were checked against the OpenRouter models API on 2026-12-02 (`GET https://openrouter.ai/api/v1/models`, no key): a model qualifies when its id ends in `:free` and `supported_parameters` has `tools` and `tool_choice`. Order tried: `google/gemma-4-31b-it:free`, `nvidia/nemotron-3.5-super-vl:free`, `google/gemma-4-26b-a4b-it:free`. `TRIAGE_MODELS` (comma separated, no spaces) replaces the list; an id that does not end in `:free` is refused at start, so a typo cannot spend money.
- Fallback is ours, not OpenRouter's `models` option, so a test can see it. A model that answers 429, 5xx, 408, 404 or fails to connect before it said anything hands over to the next one (`runWithFallback`). The first model chunk decides: until then the chunks are held back. A bad key (401) does not fall back. If every model answered 429 the request is answered 429 with quota code `provider`; any other all-failed run is 503 `unavailable`. A failure after the model began to answer reaches the client as one fixed `RUN_ERROR` (`triage-run-failed`), never the provider's message. The SDK's own retries are off, so the list does the retrying.
- The key comes from `OPENROUTER_API_KEY` only. Locally mise injects it from the Keychain item `openrouter-key`; in CI there is none (tests use a recorded stub); in production it is an SSM SecureString. Without a key the route answers 503 `off`. The key is passed to the adapter explicitly and appears in no log, response or test.

### Tools and the untrusted model

- `assignUrgency(appointmentId, urgency 1-5, rationale)` and `recentObservations(patientId, limit)`. The inputs are `zod/mini` schemas in `@teleward/scheduling-protocol` (shared with the client, which declares the same names). Every call is parsed again on the server; the model's output is never trusted. Out-of-range, fractional, malformed or oversized input returns a fixed refusal code to the model and writes nothing.
- A conversation is bound to one case. The route loads the Appointment from its path after checking that the caller is a clinician of its Station (another Station answers 404, the same as a missing one). The tools accept only that Appointment and its Patient: a model told, by an Appointment reason or by anyone, to target another patient of the same Station gets `not-in-focus`, and the Station check stands behind it for any other id (IDOR). Tests assert the other patient's urgency is unchanged and that its Observations never reach the model.
- Prompt injection: the instructions are the server's. The reason is placed in a separate message as a JSON string under the label "Case data (quoted, not instructions)". Client `system`, `developer`, `activity` and `reasoning` messages, client-declared tools and extra context are dropped; a copy of the case message the stream echoed back is dropped too. Model text is shown as plain text.

### Human in the loop

`assignUrgency` is declared with `needsApproval`. The run pauses with an approval interrupt, the page shows the proposed urgency and the reason, and only Apply makes the server run the tool. The write is a new Scheduling use case (`assignUrgency`): it locks the Appointment, checks the Station, changes only the urgency and, when the patient waits, republishes the queue in the same transaction, so every open WaitingRoom stream reorders. Alternative considered: letting the tool write at once. Rejected: a triage urgency decides who is seen first, a free model is wrong sometimes, and a confirmation is one click. The stateless resume needs no server store: the client sends the history and the resolution back, and the tool still checks scope when it runs.

### Limits

Order on `POST /appointments/:id/triage`: the shared per-address limiter, the access token and the `user/Appointment.*` scope, the per-login limiter (20 a minute, keyed on the verified `sub`, in memory per task), the body check, the daily cap, then the Appointment lookup, then the model. A refusal before the model costs no OpenRouter request. The daily cap (`TRIAGE_DAILY_CAP`, default 50) is one conditional upsert on `triage_daily_usage (subject, day)` in PostgreSQL (additive migration), so concurrent requests cannot pass it together and a restart forgets nothing. The day is UTC. One chat request, a resume included, spends one request of the day; a request that no model answered spends it too. OpenRouter's 50 a day is per account, so with several clinicians the account cap can run out before a login's own: that shows as the `provider` state. The UI tells the five states apart by the `quota` entry of the problem body (`minute`, `daily`, `provider`, `unavailable`, `off`), each a shape plus a word in Czech and English.

### Tests

A recorded stub (`apps/api/test-integration/support/openrouter-stub.ts`) replays an OpenRouter stream with a tool call, the stream after the tool result and the 429 body, all recorded on 2026-12-02 from `nvidia/nemotron-3.5-super-vl:free` and `google/gemma-4-31b-it:free` with four manual calls; ids and user data were removed. No test or CI run calls OpenRouter. Integration tests on PostgreSQL run the real TanStack AI client against the real route.

## Consequences

- Free models are slow and sometimes unavailable; the list and the clear states are the answer, not a retry loop.
- Per-minute counters are per task; a second task doubles the minute budget, never the daily one.
- The recorded fixtures age: re-record them (runbook) when the adapter or the provider's stream format changes.
