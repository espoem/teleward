# ADR 0008: Public directory and contract consumer

## Status

Accepted.

## Context

The public Directory is a server-rendered, bilingual (cs/en) view of healthcare providers. Its read model is built from `provider.upserted` events emitted by proxyloom, consumed through the `@espoem/proxyloom-contracts` package published to GitHub Packages.

## Decision

- Consume `@espoem/proxyloom-contracts` from GitHub Packages (scope mapping in `.npmrc`, token injected only on the install step).
- The directory consumer Lambda validates every event with Ajv2020 against `provider.upserted.v1` and upserts into `directory_providers` keyed by `natural_key`, ignoring redeliveries whose `content_hash` is unchanged.
- SSR pages live in the web app under `:lang/directory`, with canonical, hreflang, schema.org `MedicalClinic` JSON-LD, `sitemap.xml`, and `robots.txt`.
- NRPZS CC BY 4.0 and EMA attribution are rendered on every Directory page.
- Example events are committed at `apps/functions/directory-consumer/examples/provider.upserted/` for proxyloom's consumer-contracts check (proxyloom sets `CONSUMER_EXAMPLES_REQUIRED: "true"`).

## Consequences

- Web SSR requires a `DIRECTORY_API_URL` to reach the api read endpoints.
- The read model table stores the full provider record plus attribution.
