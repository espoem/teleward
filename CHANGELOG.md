# Changelog

## [0.3.0](https://github.com/espoem/teleward/compare/v0.2.0...v0.3.0) (2027-01-01)


### Features

* **domain,security:** harden invariants, CONTEXT.md, and STRIDE seams ([#91](https://github.com/espoem/teleward/issues/91)) ([0c6f3b8](https://github.com/espoem/teleward/commit/0c6f3b8b3c28eee1218e4a5fd70a4651d3fef34e))
* **infra:** pin AWS deploy invariants from [#45](https://github.com/espoem/teleward/issues/45) ([#73](https://github.com/espoem/teleward/issues/73)) ([92f303a](https://github.com/espoem/teleward/commit/92f303a577b834bc1398fb6acad10dcec103ad83))
* **local:** add one-command local:up stack and idempotent local:seed ([#89](https://github.com/espoem/teleward/issues/89)) ([8cbdc15](https://github.com/espoem/teleward/commit/8cbdc151a21bad0bbc735d6eb22a467149ee48bd))
* **stream-sim:** add distinct visual sources and loop durations per bed ([#93](https://github.com/espoem/teleward/issues/93)) ([21dcedb](https://github.com/espoem/teleward/commit/21dcedb1178db7d99f751ff256d70acb9beac0a2))
* **web:** add dev-only quick sign-in and polish EN/CS switcher ([#95](https://github.com/espoem/teleward/issues/95)) ([714e256](https://github.com/espoem/teleward/commit/714e256ae38ba0128ee9c642e3c96fd372a31229))
* **web:** V1-B Focus-First Night Desk core app, critical alert strip, WS 401/403, and PatientTile fix ([#94](https://github.com/espoem/teleward/issues/94)) ([fd72cd6](https://github.com/espoem/teleward/commit/fd72cd664b4749bc44d6d8bf8440091534e37ae8))
* **web:** V1-B Focus-First Night Desk for login and public directory ([#90](https://github.com/espoem/teleward/issues/90)) ([7c1cd12](https://github.com/espoem/teleward/commit/7c1cd12efc84b6a393755034ee0a1d802a887253))


### Bug Fixes

* **aws:** allow the CloudFormation handler reads and updates the stacks need ([766a4a4](https://github.com/espoem/teleward/commit/766a4a4c9f46db1ce8a17b65bf0fc7e552c870b9))
* **aws:** allow the event source mapping calls Lambda authorizes against any resource ([8c343e3](https://github.com/espoem/teleward/commit/8c343e391048fc7cf3c661c3dd72e93160724db1))
* **aws:** delete the network interfaces Lambda leaves behind when a stack delete fails ([434d564](https://github.com/espoem/teleward/commit/434d56462197b337415d2eeb1219faabc0095128))
* **aws:** delete the network interfaces Lambda leaves behind when a stack delete fails ([73ccd86](https://github.com/espoem/teleward/commit/73ccd86da568726b7a16b4ead3be131e4b147d11))
* **aws:** handler permissions, a teardown after every deploy ([8701544](https://github.com/espoem/teleward/commit/8701544dd1c5e978152b70002cd02d94d41074be))
* **aws:** let CloudFormation retag the project's network resources on each pass ([bba5cb0](https://github.com/espoem/teleward/commit/bba5cb0cefd9b0b040771d8ff5bdb97a502edcca))
* **aws:** let the CDK execution role read its bootstrap version parameter ([4b2cac5](https://github.com/espoem/teleward/commit/4b2cac54979e0f0defb539a50fd623cb417fa93c))
* **aws:** let the CDK execution role read its bootstrap version parameter ([3bccbc4](https://github.com/espoem/teleward/commit/3bccbc4cacbd3398ec5c557e5c0065a437b0fbdd))
* **aws:** let the teardown follow-up skip a stack that is already gone ([b2199cb](https://github.com/espoem/teleward/commit/b2199cb52b2dbcf387db77a258ca299b21ced6ac))
* **aws:** let the teleward teardown list stacks and fail when the script fails ([c589d07](https://github.com/espoem/teleward/commit/c589d07b3cb1f858917e97a133b8d97ddf296ac0))
* **aws:** make room for a new policy version before adding it ([58108ba](https://github.com/espoem/teleward/commit/58108ba0641c7222b3ed6d3c22d33e6812ee194f))
* **aws:** retag project resources, prune policy versions, Express host without scheme ([0b3fbf1](https://github.com/espoem/teleward/commit/0b3fbf1f8d67396a2e42fe1ef60f8b7f7f00cc83))
* **aws:** skip the registry stack while its application stack still stands ([594ee65](https://github.com/espoem/teleward/commit/594ee651fd0dbc35d1382f7d51de4135b391ace1))
* **aws:** skip the registry stack while its application stack still stands ([44f8ed6](https://github.com/espoem/teleward/commit/44f8ed626b910b4da9545d4d886a1cf75d606aec))
* **aws:** tear each deploy down after it ends, not on the late schedule ([abe36e6](https://github.com/espoem/teleward/commit/abe36e689afe7cb4cce18665c97a02cbcb2d15f1))
* **deps:** update fontsource monorepo to v6 ([#97](https://github.com/espoem/teleward/issues/97)) ([fb5bb9f](https://github.com/espoem/teleward/commit/fb5bb9f99ed5dd8559e3cad02761fe1cac3d8fe3))
* **deps:** update ws to 8.23.4 and align renovate minimumReleaseAge ([#98](https://github.com/espoem/teleward/issues/98)) ([0191638](https://github.com/espoem/teleward/commit/01916380378bea85effec6d327b42654a37b195c))
* **e2e:** follow the hosted login to its code form and spend each TOTP window once ([f103918](https://github.com/espoem/teleward/commit/f103918c731179bd8824713c31e3870fc8f9790d))
* **e2e:** follow the hosted login to its code form and spend each TOTP window once ([82b92d6](https://github.com/espoem/teleward/commit/82b92d6a3951e9d16e2c2eec2e770dc4ecead6f8))
* **e2e:** give the TOTP sign-in tests room for the unspent-window wait ([f6ac997](https://github.com/espoem/teleward/commit/f6ac997a08a0b9c500009b59e6ed76580f1da96b))
* **e2e:** give the TOTP sign-in tests room for the unspent-window wait ([550b6a5](https://github.com/espoem/teleward/commit/550b6a5bb1b36bb6eebcc4c395aebfdeedcfd515))
* **infra:** carry the expiry in a stack output, so no pass redeploys the Express services ([f0d9123](https://github.com/espoem/teleward/commit/f0d9123c2a4cff4f4a96f2f2220a716ec4ea6819))
* **infra:** carry the expiry in a stack output, so no pass redeploys the Express services ([d68a33a](https://github.com/espoem/teleward/commit/d68a33a7e631cfdee405d76e3c24d34f02ff3ddb))
* **infra:** keep expires-at off the Express services, whose tags are create-only ([87217e6](https://github.com/espoem/teleward/commit/87217e6205499e0b0e6bcdfab11f7ace3c1569ee))
* **infra:** keep expires-at off the Express services, whose tags are create-only ([61d8257](https://github.com/espoem/teleward/commit/61d825710740ecb81c09a81e8cfed838d464ec0e))
* **scripts:** make the smoke step link under plain Node and gate every workflow script ([3892306](https://github.com/espoem/teleward/commit/3892306999c0a728ab7f6ed29f5bd2169ca00292))
* **scripts:** make the smoke step link under plain Node and gate every workflow script ([883d951](https://github.com/espoem/teleward/commit/883d9517fa1eae2a59f24680375e595fef11eef7))
* **teleward:** route by the Express host without its scheme, and read event source mappings by id ([ca447af](https://github.com/espoem/teleward/commit/ca447af390856ffc5f90d91a38bf8672576065d6))
* **web:** answer a request the browser left, and keep the dev overlay off the e2e pages ([8b9fbb3](https://github.com/espoem/teleward/commit/8b9fbb3b19910d7f694b7c46de84203dfe8fef43))
* **web:** forward the api paths in the web server instead of ALB rules ([c17a5ad](https://github.com/espoem/teleward/commit/c17a5adcc533ad1cdd4b9073765c37e32e31162e))
* **web:** forward the api paths in the web server instead of ALB rules ([29bccc7](https://github.com/espoem/teleward/commit/29bccc702c1ade4d6eec5e1a48fa93ff8666281a))
* **web:** take the public origin from Host on AWS, so the second pass deploys no service ([92f09d2](https://github.com/espoem/teleward/commit/92f09d2ccdf481d4ba9840b6ca2b6b9abd704659))
* **web:** take the public origin from Host on AWS, so the second pass deploys no service ([754ca8c](https://github.com/espoem/teleward/commit/754ca8cd0a1e021e224436381255302f61ba07c8))


### Performance Improvements

* **api:** replace 500ms SSE polling with PostgreSQL LISTEN/NOTIFY ([#77](https://github.com/espoem/teleward/issues/77)) ([d510216](https://github.com/espoem/teleward/commit/d510216fbd173d8ecb171aa605de2840e04b1283))
* **stream-sim:** fan out one ffmpeg encoder per rendition ([#71](https://github.com/espoem/teleward/issues/71)) ([e191bfa](https://github.com/espoem/teleward/commit/e191bfa7c22ad5561446e1b4b5ff6f888bbac03f))
* **test:** deterministic doc-links complexity & faster media/web unit tests ([#72](https://github.com/espoem/teleward/issues/72)) ([7f1fd4f](https://github.com/espoem/teleward/commit/7f1fd4ffc03df465c8c95d4948c5b06772a718b8))
* **test:** deterministic long-line scan check in evidence.spec ([#80](https://github.com/espoem/teleward/issues/80)) ([0b92bd7](https://github.com/espoem/teleward/commit/0b92bd76063a1e74999746b6fdc590c2a325e9d0))

## [0.2.0](https://github.com/espoem/teleward/compare/v0.1.0...v0.2.0) (2026-12-10)


### Features

* **directory:** render the NRPZS acknowledgement from proxyloom contracts 0.2.0 ([e32c84a](https://github.com/espoem/teleward/commit/e32c84ababe35ffe15c83ad58e1d6b569b48d584))
* **directory:** render the NRPZS acknowledgement from proxyloom contracts 0.2.0 ([2118407](https://github.com/espoem/teleward/commit/211840797ba5aec28615a17bc5723f34471617c7))

## 0.1.0 (2026-12-10)


### Features

* **api:** local stack and persistence with Drizzle on PostgreSQL 18.7 ([#3](https://github.com/espoem/teleward/issues/3)) ([b588c63](https://github.com/espoem/teleward/commit/b588c636dcec70a00b9618ec149330b1087564e0))
* **api:** local stack and persistence with Drizzle on PostgreSQL 18.7 ([#3](https://github.com/espoem/teleward/issues/3)) ([79ac879](https://github.com/espoem/teleward/commit/79ac87962ceaaf80722fc2c745300949cd3019ac))
* **api:** serve clinical records over FHIR R4 and GraphQL Relay with SMART scopes ([#9](https://github.com/espoem/teleward/issues/9)) ([372b4ba](https://github.com/espoem/teleward/commit/372b4ba8a877bd2f0e0f6a9f2eae3de393fa56bf))
* **api:** serve clinical records over FHIR R4 and GraphQL Relay with SMART scopes ([#9](https://github.com/espoem/teleward/issues/9)) ([fd6d100](https://github.com/espoem/teleward/commit/fd6d1004ee90d334368a110aa8ceb6c618cd9e71))
* **deploy:** kubernetes helm chart, envoy gateway and network policies ([#18](https://github.com/espoem/teleward/issues/18)) ([37e8153](https://github.com/espoem/teleward/commit/37e81533112e90a2d30fb918d87976a48ffe6a14))
* **deploy:** kubernetes helm chart, envoy gateway and network policies ([#18](https://github.com/espoem/teleward/issues/18)) ([6f31d3e](https://github.com/espoem/teleward/commit/6f31d3e838dded8b6111dfb5ecf72aafba371773))
* **directory:** public provider directory fed by proxyloom contracts with SSR SEO ([#10](https://github.com/espoem/teleward/issues/10)) ([71496f2](https://github.com/espoem/teleward/commit/71496f2484e2dd7aeb245dcf38b4ad14eae563b8))
* **directory:** public provider directory fed by proxyloom contracts with SSR SEO ([#10](https://github.com/espoem/teleward/issues/10)) ([8e0571b](https://github.com/espoem/teleward/commit/8e0571bcd65baced3aa3f4b501e9fc9d618e7a53))
* **functions:** directory consumer continues the proxyloom trace ([#25](https://github.com/espoem/teleward/issues/25)) ([2a87ea7](https://github.com/espoem/teleward/commit/2a87ea7d3a52a5b371762eec503e0b9beea03810))
* **functions:** directory consumer continues the proxyloom trace ([#25](https://github.com/espoem/teleward/issues/25)) ([0a01962](https://github.com/espoem/teleward/commit/0a01962e28ef3eac006506de51ac04cbffcb7531))
* **identity:** add Cognito sign-in with PKCE, SMART scopes and e2e ([#6](https://github.com/espoem/teleward/issues/6)) ([9deab9e](https://github.com/espoem/teleward/commit/9deab9eb9ed46b4c304a01df8e59cdc059b97029))
* **identity:** add Cognito sign-in with PKCE, SMART scopes and e2e ([#6](https://github.com/espoem/teleward/issues/6)) ([55a96f7](https://github.com/espoem/teleward/commit/55a96f7a125ee94da0635134bfa01eb73cbaf83d))
* **infra:** AWS deploy with OIDC roles and ttl teardown ([#24](https://github.com/espoem/teleward/issues/24)) ([d6ff02b](https://github.com/espoem/teleward/commit/d6ff02b4a9f74c4b6fcdc53ed044d8e8d24a0b36))
* **infra:** AWS deploy with OIDC roles and ttl teardown ([#24](https://github.com/espoem/teleward/issues/24)) ([ee2939e](https://github.com/espoem/teleward/commit/ee2939ec2bd1afa75620e3b07a4aec91e182130a))
* **media:** stream one live bed tile over fMP4 WebSocket with MSE playback ([#12](https://github.com/espoem/teleward/issues/12)) ([4ab49e2](https://github.com/espoem/teleward/commit/4ab49e288b064e076c20b64ae02ae201a43f8cbb))
* **media:** stream one live bed tile over fMP4 WebSocket with MSE playback ([#12](https://github.com/espoem/teleward/issues/12)) ([1328bbf](https://github.com/espoem/teleward/commit/1328bbfa62166f20ed8b4648caeb538bfd8e9204))
* **monitoring:** vitals, alerts and outbox ([#14](https://github.com/espoem/teleward/issues/14)) ([fa50dd5](https://github.com/espoem/teleward/commit/fa50dd545f5187279ee0c432421e13e19f3353f5))
* **monitoring:** vitals, alerts and outbox ([#14](https://github.com/espoem/teleward/issues/14)) ([3a55147](https://github.com/espoem/teleward/commit/3a551475c883bb9db7042b4fc84597ba00170972))
* **observability:** web vitals, rum proxy and end-to-end trace ([#21](https://github.com/espoem/teleward/issues/21)) ([26ddb43](https://github.com/espoem/teleward/commit/26ddb43a8a70e7fd1b8a485e98f4f09997286ade))
* **observability:** web vitals, rum proxy and end-to-end trace ([#21](https://github.com/espoem/teleward/issues/21)) ([d2a120f](https://github.com/espoem/teleward/commit/d2a120f243841dcc5090f35c557eda5bb88fa981))
* **scheduling:** booking and waitingroom ([#17](https://github.com/espoem/teleward/issues/17)) ([c13dc7e](https://github.com/espoem/teleward/commit/c13dc7e01c4f03b6bc1dc04fd6f9567c3a353256))
* **scheduling:** booking and waitingroom ([#17](https://github.com/espoem/teleward/issues/17)) ([fb7e283](https://github.com/espoem/teleward/commit/fb7e28313aade4be90cbe5dd0c719c1ffe5290f3))
* **supply-chain:** add release, security, and Renovate workflows ([#5](https://github.com/espoem/teleward/issues/5)) ([c076692](https://github.com/espoem/teleward/commit/c07669241e1515416508ed98145080cfa823034c))
* **supply-chain:** add release, security, and Renovate workflows ([#5](https://github.com/espoem/teleward/issues/5)) ([56e78ec](https://github.com/espoem/teleward/commit/56e78eca0dcdc701e97cd0df9abc0d3b7f6602b4))
* **triage:** ai triage assistant with signed urgency proposals ([#20](https://github.com/espoem/teleward/issues/20)) ([5ce504f](https://github.com/espoem/teleward/commit/5ce504f84ed9ae0bca191bf48740e4933ca02c0c))
* **triage:** ai triage assistant with signed urgency proposals ([#20](https://github.com/espoem/teleward/issues/20)) ([0c9e574](https://github.com/espoem/teleward/commit/0c9e574d9f297de4692522fe11a8f661f91dc64e))
* **web:** add Rack design tokens and the role-aware signed-in shell ([#7](https://github.com/espoem/teleward/issues/7)) ([434d1d8](https://github.com/espoem/teleward/commit/434d1d82ab1f5741dd9c50ae62af94c90ae748a5))
* **web:** add Rack design tokens and the role-aware signed-in shell ([#7](https://github.com/espoem/teleward/issues/7)) ([4433d22](https://github.com/espoem/teleward/commit/4433d22780e42939caed37f2feba05850075ab4f))
* **web:** grid and focus switching ([#15](https://github.com/espoem/teleward/issues/15)) ([169e373](https://github.com/espoem/teleward/commit/169e3734a7493d567db4c26a7f5c282563c0d4fb))
* **web:** grid and focus switching ([#15](https://github.com/espoem/teleward/issues/15)) ([40726d5](https://github.com/espoem/teleward/commit/40726d5f6087610abd1a8517f7eef99d4781befa))
* **web:** patient webcam consultation through media-gateway ([#22](https://github.com/espoem/teleward/issues/22)) ([3ce591d](https://github.com/espoem/teleward/commit/3ce591db39cb5dc18c441253577c3969009de067))
* **web:** patient webcam consultation through media-gateway ([#22](https://github.com/espoem/teleward/issues/22)) ([8966a8f](https://github.com/espoem/teleward/commit/8966a8fd9c262bb3b668e591c17dea941ce3a434))


### Bug Fixes

* address Sourcery review of the workspace scaffold ([#2](https://github.com/espoem/teleward/issues/2)) ([5be6e80](https://github.com/espoem/teleward/commit/5be6e80f22750a93c2798ab7920489d1801c4af9))
* address Sourcery review of the workspace scaffold ([#2](https://github.com/espoem/teleward/issues/2)) ([2a6c308](https://github.com/espoem/teleward/commit/2a6c308b2b745034d2bb90a8374e6e02f9b0e287))
* **api:** address Sourcery review findings for local stack and persistence ([#4](https://github.com/espoem/teleward/issues/4)) ([58e3cc4](https://github.com/espoem/teleward/commit/58e3cc4bafbf2a7fd050dff04ffe0dc4670692a4))
* **api:** address Sourcery review findings for local stack and persistence ([#4](https://github.com/espoem/teleward/issues/4)) ([7a87140](https://github.com/espoem/teleward/commit/7a87140f94ef9a82519f575eb3dfb775c9ec5bd4))
* **aws:** trust the immutable OIDC subject of the repository ([#34](https://github.com/espoem/teleward/issues/34)) ([bd0a0e2](https://github.com/espoem/teleward/commit/bd0a0e21beae08bd0aeeadfe4b7addceb8a09082))
* **ci:** pin cross-spawn 7.1.1 and allow acronym-led commit subjects ([#29](https://github.com/espoem/teleward/issues/29)) ([87cab3c](https://github.com/espoem/teleward/commit/87cab3c1b11b8cd63babed5a9cce34fd0dfb3671))
* **ci:** pin cross-spawn 7.1.1 and allow acronym-led commit subjects ([#29](https://github.com/espoem/teleward/issues/29)) ([6697f35](https://github.com/espoem/teleward/commit/6697f357b6d4b4779b990373b39071908eccdb91))
* **deploy:** upgrade openssl to 3.5.10 in the runtime images ([#23](https://github.com/espoem/teleward/issues/23)) ([56652fa](https://github.com/espoem/teleward/commit/56652fa925cb1549c132de72c2c04e62c6daaa2f))
* **deploy:** upgrade openssl to 3.5.10 in the runtime images ([#23](https://github.com/espoem/teleward/issues/23)) ([7eb8f10](https://github.com/espoem/teleward/commit/7eb8f108648932c94a14a2877bb181c31c2a25bd))
* **release:** start teleward at 0.1.0 and leave the CHANGELOG to release-please ([e46bc29](https://github.com/espoem/teleward/commit/e46bc29dc5bbd23ce556dd7e6e5f5020e116d049))
* **release:** start teleward at 0.1.0 and leave the CHANGELOG to release-please ([#32](https://github.com/espoem/teleward/issues/32)) ([6d9195c](https://github.com/espoem/teleward/commit/6d9195c6273cd7fbc02720df83859ebf92d9b8ac))
