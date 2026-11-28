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
- **release-please**: the tool that opens release pull requests, versions the product, and creates tags and GitHub Releases from Conventional Commits.
- **Renovate**: the self-hosted dependency update bot that proposes upgrades through pull requests.
- **BuildKit secret**: a secret mounted only during a Docker build step, never stored as an image layer or environment variable.
- **SBOM (Software Bill of Materials)**: a machine-readable inventory of the components in a release image, here in CycloneDX JSON.
- **Build provenance**: a signed attestation describing how an artifact was built, verified with `gh attestation verify`.
- **CodeQL**: static analysis that scans TypeScript and GitHub Actions workflows for security issues.
- **Trivy**: vulnerability and misconfiguration scanner used for the filesystem and the built image.
- **gitleaks**: secret scanner that detects credentials committed to the repository.
- **dependency review**: a pull-request check that blocks high-severity vulnerabilities and denied licences in changed dependencies.
