import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { inject } from 'vitest';

export interface TestDatabase {
	/** Connection string of a database no other suite touches. */
	connectionUri: string;
	/** Name of the database. */
	name: string;
	/** Drops the database, closing connections still open to it. */
	drop(): Promise<void>;
}

async function admin<T>(run: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ connectionString: inject('postgresUri') });
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

/** A new empty database in the shared PostgreSQL (see postgres-global-setup.ts). */
export async function createTestDatabase(prefix = 'suite'): Promise<TestDatabase> {
	const name = `${prefix}_${randomUUID().replaceAll('-', '')}`;
	await admin((client) => client.query(`CREATE DATABASE ${name}`));
	const url = new URL(inject('postgresUri'));
	url.pathname = `/${name}`;
	return {
		connectionUri: url.toString(),
		name,
		drop: () => admin((client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)).then(() => undefined),
	};
}
