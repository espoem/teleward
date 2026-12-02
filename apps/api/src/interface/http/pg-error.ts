/** The PostgreSQL error inside whatever drizzle wrapped around it (`cause` chain, at most four deep). */
export function pgError(error: unknown): { code?: string; constraint?: string } | undefined {
	for (let current = error, depth = 0; typeof current === 'object' && current !== null && depth < 4; depth++) {
		if ('code' in current && typeof current.code === 'string') return current as { code: string; constraint?: string };
		current = 'cause' in current ? current.cause : undefined;
	}
	return undefined;
}
