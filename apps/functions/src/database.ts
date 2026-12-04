import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { Pool } from 'pg';
import { getConfig, type ConsumerConfig } from './directory-consumer/config.js';

/** The one SSM read the password needs; injected so a test never reaches AWS. */
export type ReadPassword = (parameterName: string) => Promise<string>;

const readFromSsm: ReadPassword = async (parameterName) => {
	const { Parameter } = await new SSMClient({}).send(
		new GetParameterCommand({ Name: parameterName, WithDecryption: true }),
	);
	if (!Parameter?.Value) throw new Error('The database password parameter is empty');
	return Parameter.Value;
};

/**
 * The pool of a Lambda function. With DATABASE_URL it is that URL; otherwise node-postgres reads PGHOST, PGUSER,
 * PGDATABASE and PGSSLMODE itself and the password comes from the SSM parameter named by DB_PASSWORD_PARAMETER (or
 * PGPASSWORD when the environment has it).
 */
export async function createPool(
	config: ConsumerConfig = getConfig(),
	readPassword: ReadPassword = readFromSsm,
): Promise<Pool> {
	if (config.DATABASE_URL) return new Pool({ connectionString: config.DATABASE_URL, max: 2 });
	const password =
		process.env['PGPASSWORD'] ??
		(config.DB_PASSWORD_PARAMETER ? await readPassword(config.DB_PASSWORD_PARAMETER) : undefined);
	return new Pool({ password, max: 2 });
}
