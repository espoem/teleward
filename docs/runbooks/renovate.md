# Renovate runbook

## Secrets the owner must create

- `RENOVATE_TOKEN`: a GitHub token Renovate uses to open pull requests (already a repository secret).
- `RENOVATE_GITHUB_PACKAGES_TOKEN`: a classic personal access token with only `read:packages`, used to read `@espoem/*` from `npm.pkg.github.com`. Create it under GitHub Settings -> Developer settings -> Personal access tokens (classic).

## Run manually

Trigger `.github/workflows/renovate.yml` from the Actions tab or:

```sh
gh workflow run renovate.yml
```

## Validate the config

```sh
npx --yes renovate@45.4.0 renovate-config-validator renovate.json5
```

The command must exit 0. Run it after every edit to `renovate.json5`.
