# Architecture decision records

Every decision that shapes teleward has an ADR here. The status is read from each record; `scripts/docs-index.spec.ts` fails when this index misses a record or shows another status. A record is `accepted` once its slice has merged, and a later record that replaces one marks it `superseded by NNNN`. None has been superseded yet.

| ADR                                                    | Decision                                                          | Status   |
| ------------------------------------------------------ | ----------------------------------------------------------------- | -------- |
| [0001](0001-workspace-and-toolchain.md)                | Workspace and toolchain                                           | accepted |
| [0002](0002-persistence-drizzle-pg18.md)               | Persistence with Drizzle ORM and PostgreSQL 18.7                  | accepted |
| [0003](0003-identity-and-token-handling.md)            | Identity and token handling                                       | accepted |
| [0004](0004-supply-chain-and-release.md)               | Supply chain and release                                          | accepted |
| [0005](0005-visual-world-and-design-tokens.md)         | Visual world and design tokens                                    | accepted |
| [0006](0006-media-path.md)                             | Media path                                                        | accepted |
| [0007](0007-fhir-and-graphql-boundaries.md)            | FHIR and GraphQL boundaries                                       | accepted |
| [0008](0008-public-directory-and-contract-consumer.md) | Public directory and contract consumer                            | accepted |
| [0009](0009-vitals-alerts-and-outbox.md)               | Vitals, Alerts and the outbox                                     | accepted |
| [0010](0010-grid-and-focus-switching.md)               | Grid and Focus switching                                          | accepted |
| [0011](0011-booking-and-waitingroom.md)                | Booking and the WaitingRoom                                       | accepted |
| [0012](0012-kubernetes-and-ecs-express.md)             | Kubernetes and ECS Express                                        | accepted |
| [0013](0013-web-vitals-and-end-to-end-trace.md)        | Web Vitals, Lighthouse budgets and the end-to-end trace           | accepted |
| [0014](0014-ai-triage-assistant.md)                    | AI triage assistant                                               | accepted |
| [0015](0015-patient-webcam-stream.md)                  | Patient webcam stream                                             | accepted |
| [0016](0016-aws-production-deploy.md)                  | AWS production deploy: ECS Express, no NAT, SSM, TTL and teardown | accepted |
| [0017](0017-regenerated-evidence.md)                   | Regenerated evidence                                              | accepted |
| [0018](0018-bounded-contexts-and-layers.md)            | Bounded contexts and their layers                                 | accepted |
| [0019](0019-per-context-protocol-packages.md)          | Per-context protocol packages are the contracts package           | accepted |

The domain terms the records use are defined in the [glossary](../../GLOSSARY.md).
