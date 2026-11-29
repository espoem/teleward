# Glossary

The domain language of teleward. Code, APIs, events, UI text, and docs use these terms with these meanings. Each term names its bounded context. Terms are added by the slice that introduces them.

## Shared

- **Domain event**: a fact that happened inside one bounded context, with an id, a type, the time it occurred, and its data. Published to other contexts through the outbox as a CloudEvent.
- **Bounded context**: one of Identity, Scheduling, Clinical, Monitoring, and Directory. Each owns its model, its tables, and its events.
- **Outbox**: a transactional table in the relational store holding domain events written atomically with aggregate state changes, polled or streamed to an event broker.
- **Migration**: a version-controlled SQL script that deterministically evolves the relational database schema from one revision to the next.

## Identity

- **User**: an authenticated principal with an email and role (doctor, nurse, patient) permitted to interact with the platform.
- **User pool**: the Cognito user directory holding users, groups, MFA configuration and app clients.
- **App client**: a Cognito registration for one application. The web app is a public app client: no secret, authorization-code flow with PKCE.
- **Group / role**: a Cognito group (doctor, nurse, patient) mapped to a role that controls which SMART scopes and data a user may access.
- **Access token**: the short-lived JWT (RS256) issued by Cognito that the api verifies to authorize a request. It carries `client_id`, `token_use=access`, `cognito:groups` and the SMART scopes in `scope`. The web app keeps it in memory only.
- **ID token**: the JWT carrying identity claims (email, groups) used by the web to display the signed-in user's role.
- **PKCE**: Proof Key for Code Exchange; the S256 challenge/verifier pair that lets a public SPA client use the authorization-code flow without a client secret.
- **MFA (TOTP)**: a second sign-in factor, a time-based one-time code from an authenticator app. Doctors and nurses are enrolled; patients are not.
- **SMART scope**: an OAuth scope following SMART on FHIR (e.g. `patient/*.read`, `user/*.read`, `launch`, `openid`, `fhirUser`) granting least-privilege access to FHIR resources.

## Scheduling

- **Appointment**: a scheduled encounter between a patient and a clinician at a specific time.

## Clinical

- **Patient**: a person receiving medical care or tele-ICU monitoring.

## Monitoring

- **ICU Station**: one intensive care unit at a hospital, the group of Beds a remote clinician watches together.
- **Bed**: a physical or virtual patient care location within an ICU Station equipped with sensors and camera streams.

## Directory

- **Provider**: a registered healthcare practitioner or medical organization indexed for public search and care coordination.
