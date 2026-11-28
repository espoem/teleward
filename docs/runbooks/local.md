# Local runbook

Everything here runs on macOS with Podman and on Linux with Podman or Docker. Commands that name `podman` work unchanged with `docker`.

## 1. Toolchain

```sh
mise install          # Node, pnpm, Docker Compose, hk, linters, pinned in mise.toml
mise exec -- node -v  # v26.13.1
```

`mise.toml` sets `PODMAN_COMPOSE_PROVIDER=docker-compose`, so `podman compose` runs the pinned Docker Compose 5.8.1, the same implementation CI uses.

## 2. GitHub Packages token

GitHub Packages requires a token for every install, public packages included. Use a classic personal access token with only `read:packages`.

1. Store it in the Keychain: `security add-generic-password -a "$USER" -s github-packages-read -w` (paste the token at the prompt).
2. `cp mise.local.toml.example mise.local.toml && mise trust`. The file is git-ignored and reads the token from the Keychain each time mise loads the environment.
3. Check: `mise exec -- sh -c 'test -n "$NODE_AUTH_TOKEN" && test -n "$pnpm_config__auth" && echo token loaded'`.

On Linux without a Keychain, replace the `exec(...)` template with your secret store's command (for example `pass show github/packages-read`). Never write the token into `.npmrc`: pnpm 12 ignores credentials there.

## 3. Install and check

```sh
pnpm install
hk install --mise     # pre-commit (linters, formatters) and commit-msg (commitlint) hooks
pnpm check            # nx run-many -t lint typecheck test build
pnpm affected         # only the projects a change touches (base: main)
hk check --all        # the linters CI runs
hk fix --all          # apply formatter fixes
```

## 4. floci probe

floci emulates the AWS services the stack uses. The probe starts nothing by itself; run floci first:

```sh
podman run -d --name floci -p 4566:4566 -p 7001-7010:7001-7010 -u root \
 --security-opt label=disable \
 -v /run/podman/podman.sock:/var/run/docker.sock docker.io/floci/floci:2.5.0
AWS_ENDPOINT_URL=http://localhost:4566 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
 AWS_DEFAULT_REGION=eu-north-1 scripts/floci-probe.sh
podman rm -f floci $(podman ps -aq --filter name=floci-aws)
```

The socket path is the one inside the Podman machine; with Docker use `/var/run/docker.sock`. `--security-opt label=disable` is needed under SELinux (the Podman machine) and has no effect elsewhere. Unset `AWS_PROFILE` if your shell sets one, or the CLI looks for that profile.
