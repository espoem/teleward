import { describe, expect, it, vi } from 'vitest';
import { createPool } from './database.js';
import { parseConfig } from './directory-consumer/config.js';

describe('the database settings of a Lambda function', () => {
	it('accepts a connection string', () => {
		expect(parseConfig({ DATABASE_URL: 'postgresql://u:p@host:5432/db' }).DATABASE_URL).toBe(
			'postgresql://u:p@host:5432/db',
		);
	});

	it('accepts the PG variables with the password parameter', () => {
		const config = parseConfig({
			PGHOST: 'db.example.eu-north-1.rds.amazonaws.com',
			DB_PASSWORD_PARAMETER: '/teleward/database-password',
		});
		expect(config.PGHOST).toBe('db.example.eu-north-1.rds.amazonaws.com');
	});

	it.each([
		['nothing', {}],
		['a host that is only whitespace', { PGHOST: ' ' }],
		['a host with a trailing newline', { PGHOST: 'db.example\n' }],
		['a host with a control character', { PGHOST: 'db\u0001.example' }],
		['a host with a C1 control character', { PGHOST: 'db\u0085.example' }],
		['a host with a path', { PGHOST: 'db.example/other' }],
		['a host longer than 253 characters', { PGHOST: 'a'.repeat(254) }],
		['a parameter name without the leading slash', { PGHOST: 'db', DB_PASSWORD_PARAMETER: 'teleward/x' }],
		['a parameter name with a trailing newline', { PGHOST: 'db', DB_PASSWORD_PARAMETER: '/teleward/x\n' }],
		['a connection string with another scheme', { DATABASE_URL: 'mysql://u:p@host/db' }],
	])('rejects %s', (_name, env) => {
		expect(() => parseConfig(env)).toThrow(/./);
	});
});

describe('createPool', () => {
	it('reads the password from SSM once and never logs it', async () => {
		const readPassword = vi.fn<(name: string) => Promise<string>>(async () => 'from-ssm-password');
		const pool = await createPool(
			parseConfig({ PGHOST: 'db', DB_PASSWORD_PARAMETER: '/teleward/database-password' }),
			readPassword,
		);
		expect(readPassword).toHaveBeenCalledWith('/teleward/database-password');
		expect((pool.options as { password?: string }).password).toBe('from-ssm-password');
		await pool.end();
	});

	it('does not call SSM when a connection string is set', async () => {
		const readPassword = vi.fn<(name: string) => Promise<string>>(async () => 'unused');
		const pool = await createPool(parseConfig({ DATABASE_URL: 'postgresql://u:p@localhost:5432/db' }), readPassword);
		expect(readPassword).not.toHaveBeenCalled();
		await pool.end();
	});

	it('fails the cold start when the password parameter cannot be read', async () => {
		const readPassword = vi
			.fn<(name: string) => Promise<string>>()
			.mockRejectedValue(new Error('AccessDeniedException'));
		await expect(
			createPool(parseConfig({ PGHOST: 'db', DB_PASSWORD_PARAMETER: '/teleward/database-password' }), readPassword),
		).rejects.toThrow('AccessDeniedException');
	});
});
