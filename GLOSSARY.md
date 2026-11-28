# Glossary

The domain language of teleward. Code, APIs, events, UI text, and docs use these terms with these meanings. Each term names its bounded context. Terms are added by the slice that introduces them.

## Shared

- **Domain event**: a fact that happened inside one bounded context, with an id, a type, the time it occurred, and its data. Published to other contexts through the outbox as a CloudEvent.
- **Bounded context**: one of Identity, Scheduling, Clinical, Monitoring, and Directory. Each owns its model, its tables, and its events.
- **Outbox**: a transactional table in the relational store holding domain events written atomically with aggregate state changes, polled or streamed to an event broker.
- **Migration**: a version-controlled SQL script that deterministically evolves the relational database schema from one revision to the next.

## Identity

- **User**: an authenticated principal with an email and role (doctor, nurse, patient) permitted to interact with the platform.

## Scheduling

- **Appointment**: a scheduled encounter between a patient and a clinician at a specific time.

## Clinical

- **Patient**: a person receiving medical care or tele-ICU monitoring.

## Monitoring

- **ICU Station**: one intensive care unit at a hospital, the group of Beds a remote clinician watches together.
- **Bed**: a physical or virtual patient care location within an ICU Station equipped with sensors and camera streams.

## Directory

- **Provider**: a registered healthcare practitioner or medical organization indexed for public search and care coordination.
