import { Readable } from 'node:stream';
import { SitemapIndexStream, SitemapStream, streamToPromise, type SitemapItemLoose } from 'sitemap';
import { LOCALES } from '~/i18n';
import { directoryPath } from './seo';
import type { IdPage } from './types';

/** The sitemap protocol allows 50 000 URLs per file. */
export const MAX_URLS_PER_FILE = 50_000;

export interface SitemapSource {
	/** Number of providers in the directory. */
	total(): Promise<number>;
	/** Provider ids and change times in a stable order, one page after the cursor. */
	ids(after?: string): Promise<IdPage>;
}

export interface SitemapOptions {
	baseUrl: string;
	source: SitemapSource;
	/** Injectable so a test can reach the index branch with a handful of providers. */
	maxUrlsPerFile?: number;
}

const toXml = async (
	stream: SitemapStream | SitemapIndexStream,
	items: (SitemapItemLoose | { url: string; lastmod?: string })[],
) => (await streamToPromise(Readable.from(items).pipe(stream))).toString('utf8');

function providerEntry(baseUrl: string, id: string, lastmod: string): SitemapItemLoose[] {
	const links = [
		...LOCALES.map((locale) => ({ lang: locale, url: `${baseUrl}${directoryPath(locale, id)}` })),
		{ lang: 'x-default', url: `${baseUrl}${directoryPath('en', id)}` },
	];
	// Every language version lists all alternates, itself included, as hreflang requires.
	return LOCALES.map((locale) => ({ url: `${baseUrl}${directoryPath(locale, id)}`, lastmod, links }));
}

function listEntries(baseUrl: string): SitemapItemLoose[] {
	const links = [
		...LOCALES.map((locale) => ({ lang: locale, url: `${baseUrl}${directoryPath(locale)}` })),
		{ lang: 'x-default', url: `${baseUrl}${directoryPath('en')}` },
	];
	return LOCALES.map((locale) => ({ url: `${baseUrl}${directoryPath(locale)}`, links }));
}

/** Providers per file: every provider yields one URL per locale, and the first file also carries the list pages. */
export function providersPerFile(maxUrlsPerFile: number): number {
	return Math.max(1, Math.floor((maxUrlsPerFile - LOCALES.length) / LOCALES.length));
}

async function providersPage(source: SitemapSource, skip: number, take: number) {
	const collected: IdPage['items'] = [];
	let cursor: string | undefined;
	let toSkip = skip;
	do {
		const page = await source.ids(cursor);
		for (const item of page.items) {
			if (toSkip > 0) toSkip -= 1;
			else if (collected.length < take) collected.push(item);
		}
		cursor = collected.length >= take ? undefined : (page.nextCursor ?? undefined);
	} while (cursor);
	return collected;
}

const sitemapStream = (baseUrl: string) =>
	new SitemapStream({ hostname: baseUrl, xmlns: { news: false, video: false, image: false, xhtml: true } });

/** /sitemap.xml: one urlset when it fits, otherwise an index of /sitemap/<n> files. */
export async function buildSitemapRoot({
	baseUrl,
	source,
	maxUrlsPerFile = MAX_URLS_PER_FILE,
}: SitemapOptions): Promise<string> {
	const perFile = providersPerFile(maxUrlsPerFile);
	const files = Math.max(1, Math.ceil((await source.total()) / perFile));
	if (files === 1) return buildSitemapFile({ baseUrl, source, maxUrlsPerFile }, 1);
	const index = Array.from({ length: files }, (_, position) => ({ url: `${baseUrl}/sitemap/${position + 1}` }));
	return toXml(new SitemapIndexStream(), index);
}

/** One numbered sitemap file (1-based). */
export async function buildSitemapFile(
	{ baseUrl, source, maxUrlsPerFile = MAX_URLS_PER_FILE }: SitemapOptions,
	page: number,
): Promise<string> {
	const perFile = providersPerFile(maxUrlsPerFile);
	const providers = await providersPage(source, (page - 1) * perFile, perFile);
	const items = [
		...(page === 1 ? listEntries(baseUrl) : []),
		...providers.flatMap((provider) => providerEntry(baseUrl, provider.id, provider.updatedAt)),
	];
	return toXml(sitemapStream(baseUrl), items);
}

export function sitemapNotFound(page: number, total: number, maxUrlsPerFile = MAX_URLS_PER_FILE): boolean {
	const files = Math.max(1, Math.ceil(total / providersPerFile(maxUrlsPerFile)));
	return !Number.isInteger(page) || page < 1 || page > files;
}
