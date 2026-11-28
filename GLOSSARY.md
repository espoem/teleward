# Glossary

The domain language of teleward. Code, APIs, events, UI text, and docs use these terms with these meanings. Each term names its bounded context. Terms are added by the slice that introduces them.

## Shared

- **Domain event**: a fact that happened inside one bounded context, with an id, a type, the time it occurred, and its data. Published to other contexts through the outbox as a CloudEvent.
- **Bounded context**: one of Identity, Scheduling, Clinical, Monitoring, and Directory. Each owns its model, its tables, and its events.
