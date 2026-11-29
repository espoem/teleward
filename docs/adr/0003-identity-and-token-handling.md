# 3. Identity and token handling

- Status: accepted
- Date: 2026-11-29

## Context

teleward signs users in through Amazon Cognito (floci emulates it locally) and authorizes FHIR requests with SMART on FHIR scopes. The browser app is a public client, so it cannot hold a client secret. Clinicians need a second factor. Tokens must not be persisted where script can read them later.

## Decision

- **Authorization-code flow with PKCE, in the browser.** `apps/web` uses `oauth4webapi` for the code verifier and S256 challenge, the state and nonce, the authorization response check, and the code exchange. It validates the ID token claims (issuer, audience, nonce, expiry). There is no hand-written PKCE or token parsing. The client is public: no secret, `oauth.None()` at the token endpoint.
- **Tokens live in memory only.** The access token and the role read from the ID token sit in a module-level variable in `apps/web/app/auth.ts`. Nothing is written to `localStorage` or `sessionStorage`; the Playwright suite asserts both are empty after sign-in and after sign-out. The refresh token is not kept: the SPA never reads it, so it is dropped after the exchange.
- **The redirect round trip is the one place that stores anything.** A full-page redirect to the hosted login destroys the page's memory, so the verifier, state and nonce go into `sessionStorage` under one key before the redirect. The callback reads and deletes that key before it contacts the token endpoint, even when validation fails. A verifier alone is useless without the single-use authorization code. React Router's `<ScrollRestoration />` is not used because it writes scroll positions to `sessionStorage`.
- **Trade-off: a reload signs the user out.** Memory does not survive a reload, so the user signs in again; while the Cognito session cookie is valid the hosted login returns a new code without asking for the password (silent re-authentication by redirect). We accept this over storing a refresh token in the browser, which would give any injected script a long-lived credential. A backend-for-frontend that holds the tokens in an HttpOnly cookie is the next step if reload sign-out proves too costly; it needs its own ADR.
- **Sign-out** clears the in-memory session and redirects to the Cognito logout endpoint, which clears the hosted session cookie.
- **Endpoints are configuration, not discovery.** The web app reads the authorization, token and logout endpoints from `VITE_COGNITO_*` variables. floci serves its discovery document and JWKS without CORS headers, so a browser cannot fetch them. The same configuration shape fits a real Cognito domain.
- **The api verifies access tokens with `jose`.** `createRemoteJWKSet` reads the pool's JWKS from the issuer; `jwtVerify` checks the RS256 signature, issuer and expiry. A `zod/mini` schema then requires `token_use = access` and a `client_id` equal to the app client, because Cognito access tokens carry `client_id` instead of `aud`. `requireScope(verify, scope)` answers 401 for a missing, malformed, expired, foreign or ID-type token and 403 for a valid token without the scope. Both are RFC 9457 `application/problem+json`, with `WWW-Authenticate` set. `GET /fhir/Patient` returns an empty searchset Bundle and requires `user/*.read`.
- **Groups map to SMART scopes through a pre-token-generation Lambda.** Cognito grants scopes per app client, not per group, so a Lambda trigger writes the `scope` claim from the user's group. Doctor and nurse receive `openid email user/*.read launch fhirUser`. Patient receives `openid email patient/*.read launch fhirUser`: clinicians read across patients (`user/*`), a patient reads only their own record (`patient/*`), so the patient token gets 403 on the patient search. The resource server `teleward` declares `patient/*.read`, `user/*.read`, `launch`, `openid` and `fhirUser`.
- **MFA: pool `OPTIONAL`, enforced per user.** Cognito sets MFA per pool, never per group. A pool set to `ON` would also demand TOTP from patients, so the pool is `OPTIONAL` and `scripts/cognito-bootstrap.ts` enrolls a TOTP device and sets it as the preferred factor for each doctor and nurse. The patient has none.

## What floci does (2.5.0, verified 2026-11-29)

- Cognito API sign-in enforces MFA. With the pool `ON` and a user without a device, `InitiateAuth` returns `MFA_SETUP`. With the pool `OPTIONAL` and a user whose preferred factor is TOTP, `AdminInitiateAuth` returns `SOFTWARE_TOKEN_MFA` and no tokens until `AdminRespondToAuthChallenge` receives a valid code; a wrong code is rejected. `apps/web-e2e/tests/mfa.spec.ts` proves this for doctor and nurse, and that the patient gets tokens directly.
- The hosted login (`/cognito-idp/login`) does not ask for the second factor: it issues an authorization code after the password alone, both for a user whose TOTP preference is set and, with the pool `ON`, for a user who has no device at all. The browser sign-in therefore cannot exercise MFA on floci. Real Cognito's managed login does prompt, so the clinician browser flow is only proven against real Cognito once a deploy ticket runs it there.
- The access token carries `cognito:groups`, `client_id`, `token_use` and a `scope` claim, but no `amr` claim, so the api cannot check that MFA happened.
- The pre-token-generation trigger runs in a Lambda container and its `scope` override reaches the access and ID tokens. The override also removes `aws.cognito.signin.user.admin`, which `AssociateSoftwareToken` needs, so the bootstrap detaches the trigger while it enrolls devices and attaches it afterwards.
- The OIDC discovery document and JWKS respond without CORS headers; the token endpoint answers CORS preflights for the web origin.
- `CreateResourceServer` on an existing identifier fails with `ResourceConflictException` (real Cognito reports `InvalidParameterException`), so the bootstrap describes first. `AdminCreateUser` on an existing email fails with `AliasExistsException` as well as `UsernameExistsException`.

## Differences from real Cognito to handle at deploy

- The pre-token trigger in real Cognito must be the V2 event (Essentials or Plus tier) and set `claimsAndScopeOverrideDetails.accessTokenGeneration`; floci runs the V1 `claimsOverrideDetails` shape. Resource-server scopes appear in tokens as `teleward/user/*.read`, so the V2 trigger must also emit the bare SMART names, or the api must accept the prefix.
- The managed login prompts for TOTP, and `amr` handling must be re-checked there.
- The authorization, token and logout endpoints sit on the pool's domain (`https://<domain>/oauth2/authorize`, `/oauth2/token`, `/logout`).

## Consequences

- A reload or a new tab signs the user out; the hosted session usually makes the next sign-in quick.
- The api fails to start without `COGNITO_ISSUER` and `COGNITO_CLIENT_ID` (a `zod/mini` schema in `access-token.ts` rejects the environment).
- Adding a scope means updating the resource server and the Lambda in `scripts/cognito-bootstrap.ts`, and the route's `requireScope` call.
- MFA for clinicians is a per-user setting that bootstrap and the user-provisioning flow must keep applying; nothing in the pool or the api forces it. Gap G-06 tracks this.
