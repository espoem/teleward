import { localDatabaseConfig } from './local-database.ts';

describe('localDatabaseConfig', () => {
	it.each([
		['postgresql://u:p@localhost:5432/db', 'localhost', 5432],
		['postgres://u:p@127.0.0.1:55432/db', '127.0.0.1', 55432],
		['postgresql://u:p@[::1]:5432/db', '::1', 5432],
		['postgresql://u:p@LOCALHOST/db?application_name=seed', 'localhost', undefined],
	])('accepts %s and connects to the host it checked', (url, host, port) => {
		const config = localDatabaseConfig(url);
		expect(config.host?.toLowerCase()).toBe(host);
		expect(config.port).toBe(port);
	});

	it('connects with the credentials and database of the URL', () => {
		expect(localDatabaseConfig('postgresql://teleward:s3cret@localhost:5432/teleward')).toMatchObject({
			user: 'teleward',
			password: 's3cret',
			database: 'teleward',
		});
	});

	it.each([
		['a remote host', 'postgresql://u:p@db.example.com/db'],
		['a look-alike host', 'postgresql://u:p@localhost.evil.test/db'],
		['a loopback prefix', 'postgresql://u:p@127.0.0.1.evil.test/db'],
		['userinfo that names localhost', 'postgresql://localhost:5432@db.example.com/db'],
		['userinfo localhost with a remote host after it', 'postgresql://u:p@localhost@db.example.com/db'],
		['a host query parameter', 'postgresql://u:p@localhost:5432/db?host=prod-db.internal'],
		['an upper-case HOST query parameter', 'postgresql://u:p@localhost:5432/db?HOST=prod-db.internal'],
		['a hostaddr query parameter', 'postgresql://u:p@localhost:5432/db?hostaddr=10.0.0.5'],
		['a service query parameter', 'postgresql://u:p@localhost:5432/db?service=prod'],
		['an empty host query parameter', 'postgresql://u:p@localhost:5432/db?host='],
		['a unix socket host in the query', 'postgresql://u:p@localhost/db?host=/var/run/postgresql'],
		['a percent-encoded socket path as the host', 'postgresql://%2Fvar%2Frun%2Fpostgresql/db'],
		['a socket: URL', 'socket:/var/run/postgresql?db=teleward'],
		['an empty host (pg would read PGHOST)', 'postgresql:///db'],
		['an IPv6 literal that is not loopback', 'postgresql://u:p@[2001:db8::1]:5432/db'],
		['an IPv4-mapped loopback literal', 'postgresql://u:p@[::ffff:127.0.0.1]:5432/db'],
		['an unspecified address', 'postgresql://u:p@0.0.0.0:5432/db'],
		['a second host', 'postgresql://localhost:5432,db.example.com:5432/db'],
		['another scheme', 'http://localhost/db'],
		['not a URL', 'not a url'],
		['an empty string', ''],
	])('refuses %s', (_name, url) => {
		expect(() => localDatabaseConfig(url)).toThrow(/not a URL|must be a postgresql|redirects|not on this machine/);
	});

	it('does not echo the password in an error', () => {
		const message = (() => {
			try {
				localDatabaseConfig('postgresql://u:hunter2@db.example.com/db');
				return '';
			} catch (error) {
				return String(error);
			}
		})();
		expect(message).toMatch(/not on this machine/);
		expect(message).not.toContain('hunter2');
	});
});
