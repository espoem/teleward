#!/usr/bin/env bash
# Proves the built api image carries its SQL migrations where getMigrationsFolder() looks for them: it runs the
# image's own compiled function, then checks that the folder it names holds every migration of the source tree and
# that drizzle can read them. Without it the api starts, AUTO_MIGRATE finds nothing, and every query fails.
# Usage: scripts/api-image-migrations.sh IMAGE      (build it with: docker build -f deploy/api.Dockerfile ...)
set -euo pipefail

image="${1:?usage: api-image-migrations.sh IMAGE}"
engine="${CONTAINER_ENGINE:-docker}"
source_dir="$(dirname "$0")/../apps/api/src/infrastructure/persistence/migrations"
expected="$(find "${source_dir}" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
[[ "${expected}" -gt 0 ]] || {
	echo "no migrations in the source tree"
	exit 1
}

# The image's entry point is node, so the module is the image's dist, not the source.
actual="$("${engine}" run --rm --entrypoint node "${image}" --input-type=module -e "
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
const { getMigrationsFolder } = await import('/app/dist/infrastructure/persistence/database.js');
const folder = getMigrationsFolder();
if (!existsSync(folder)) throw new Error('getMigrationsFolder() names a folder the image lacks: ' + folder);
const dirs = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory());
for (const dir of dirs) if (!existsSync(join(folder, dir.name, 'migration.sql'))) throw new Error(dir.name + ' has no migration.sql');
console.log(readMigrationFiles({ migrationsFolder: folder }).length);
")"

if [[ "${actual}" != "${expected}" ]]; then
	echo "the image resolves ${actual} migrations, the source tree has ${expected}" >&2
	exit 1
fi
echo "api image resolves its migrations folder: ${actual} migrations"
