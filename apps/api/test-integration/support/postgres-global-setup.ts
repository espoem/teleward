import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
	export interface ProvidedContext {
		/** Admin connection string of the one PostgreSQL every suite shares; each suite makes its own database. */
		postgresUri: string;
	}
}

/**
 * One PostgreSQL 18.7 container for the whole run. Starting one per suite made eleven containers pull and boot at
 * once, which timed out on a cold image. A suite gets its own database in it (`createTestDatabase`).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	const container = await new PostgreSqlContainer('docker.io/library/postgres:18.7-alpine')
		.withDatabase('postgres')
		.withUsername('teleward')
		.withPassword('teleward_test_password')
		// Every suite opens pools against its own database.
		.withCommand(['postgres', '-c', 'max_connections=400', '-c', 'fsync=off'])
		.start();
	project.provide('postgresUri', container.getConnectionUri());
	return async () => {
		await container.stop();
	};
}
