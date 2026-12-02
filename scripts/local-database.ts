// Local-only guard for scripts that write to PostgreSQL. It checks the connection pg will really open, not the
// URL's hostname: a query parameter such as `?host=prod-db.internal` overrides the hostname in pg.
import type { ClientConfig } from 'pg';
import { parse } from 'pg-connection-string';

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);
/** Query parameters that point the connection somewhere else than the URL says (libpq and pg spellings). */
const REDIRECTING_PARAMETERS: ReadonlySet<string> = new Set(['host', 'hostaddr', 'service', 'socket', 'db']);

/**
 * The pg client config for a database on this machine. The config returned is the one that must be used to connect,
 * so what was checked is what is opened. Throws for a remote host, a unix socket, an empty host (pg would read
 * `PGHOST`), and for any redirecting query parameter.
 */
export function localDatabaseConfig(databaseUrl: string): ClientConfig {
	let url: URL;
	try {
		url = new URL(databaseUrl);
	} catch {
		throw new Error('DATABASE_URL is not a URL.');
	}
	if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
		throw new Error('DATABASE_URL must be a postgresql:// URL.');
	}
	for (const key of url.searchParams.keys()) {
		if (REDIRECTING_PARAMETERS.has(key.toLowerCase())) {
			throw new Error(`Refusing a DATABASE_URL whose '${key}' parameter redirects the connection.`);
		}
	}
	const config = parse(databaseUrl);
	if (!config.host || !LOCAL_HOSTS.has(config.host.toLowerCase())) {
		throw new Error('Refusing to use a database that is not on this machine.');
	}
	return {
		host: config.host,
		port: config.port ? Number(config.port) : undefined,
		user: config.user,
		password: config.password,
		database: config.database ?? undefined,
	};
}
