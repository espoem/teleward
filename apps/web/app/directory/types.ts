import * as z from 'zod/mini';

const nullableText = z.nullable(z.string());

export const DirectoryProviderSchema = z.object({
	id: z.string(),
	naturalKey: z.string(),
	name: z.string(),
	legalName: nullableText,
	providerType: z.string(),
	specialties: z.array(z.string()),
	careForms: z.array(z.string()),
	address: z.object({
		region: z.string(),
		district: z.string(),
		municipality: z.string(),
		postalCode: z.string(),
		street: nullableText,
		houseNumber: nullableText,
		countryCode: z.string(),
	}),
	geo: z.nullable(z.object({ latitude: z.number(), longitude: z.number() })),
	contacts: z.object({ phone: nullableText, email: nullableText, website: nullableText }),
	attribution: z.object({
		sourceName: z.string(),
		sourceUrl: nullableText,
		licence: z.string(),
		retrievedAt: z.string(),
		// Optional so a web build that ships before its API still loads. Only an https notice link is accepted;
		// anything else fails the page load like any other bad field.
		acknowledgement: z.optional(
			z.nullable(z.object({ creditedTo: z.string(), licence: z.string(), noticeUrl: z.url({ protocol: /^https$/ }) })),
		),
	}),
});

export const DirectoryPageSchema = z.object({
	items: z.array(DirectoryProviderSchema),
	total: z.int(),
	nextCursor: nullableText,
});

export const IdPageSchema = z.object({
	items: z.array(z.object({ id: z.string(), updatedAt: z.string() })),
	nextCursor: nullableText,
});

export type DirectoryProvider = z.infer<typeof DirectoryProviderSchema>;
export type DirectoryPage = z.infer<typeof DirectoryPageSchema>;
export type IdPage = z.infer<typeof IdPageSchema>;
