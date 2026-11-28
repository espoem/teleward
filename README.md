# teleward

Tele-ICU monitoring and telemedicine consultation platform.

- Multi-camera bedside video grid with instant focus switching, streamed as fragmented MP4 over WebSocket into Media Source Extensions.
- Live patient queue and alerts over Server-Sent Events.
- FHIR R4-shaped API (Patient, Encounter, Appointment, Observation) over GraphQL and REST, backed by PostgreSQL.
- Runs locally with mise, Podman, and floci; deploys to AWS (ECS Express Mode, Lambda, RDS, Cognito).

Status: under active development.
