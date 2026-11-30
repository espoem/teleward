import { Ajv2020 } from 'ajv/dist/2020.js';
import * as z from 'zod/mini';
import { providerUpsertedV1Schema, type ProviderUpsertedEvent } from './contract.js';
import { isValidIco } from './ico.js';

const dateTime = z.iso.datetime({ offset: true });
const uri = z.url();

/**
 * Rules the published schema leaves open and the read model needs: ids that are not blank, and a
 * version that fits the integer column. Unknown fields are accepted on purpose: the published schemas
 * are tolerant readers (ADR 0002) and the upsert copies named fields only, so extras are never stored.
 */
const ConsumerRules = z.object({
	id: z.string().check(z.regex(/\S/), z.maxLength(256)),
	time: dateTime,
	data: z.object({
		version: z.int().check(z.gte(1), z.lte(2_147_483_647)),
		attribution: z.object({ retrieved_at: dateTime }),
	}),
});

export type ValidationResult = { ok: true; event: ProviderUpsertedEvent } | { ok: false; reason: string };

export function createValidator(): (candidate: unknown) => ValidationResult {
	const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false });
	ajv.addFormat('uri', (value) => z.safeParse(uri, value).success);
	ajv.addFormat('date-time', (value) => z.safeParse(dateTime, value).success);
	ajv.addKeyword({
		keyword: 'x-checksum',
		type: 'string',
		schemaType: 'string',
		// An unknown checksum scheme fails closed instead of being skipped.
		validate: (scheme: string, data: string) => scheme === 'ico-mod11' && isValidIco(data),
	});
	const validate = ajv.compile<ProviderUpsertedEvent>(providerUpsertedV1Schema);
	return (candidate) => {
		if (!validate(candidate)) return { ok: false, reason: 'event does not match the provider.upserted v1 schema' };
		if (!z.safeParse(ConsumerRules, candidate).success) return { ok: false, reason: 'event breaks a consumer rule' };
		return { ok: true, event: candidate };
	};
}
