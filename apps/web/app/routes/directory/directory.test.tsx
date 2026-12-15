import { renderToString } from 'react-dom/server';
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { practice, provider, XSS_NAME } from '~/directory/fixtures';
import { LocaleProvider } from '~/i18n';
import DirectoryDetail, { ErrorBoundary as DetailError, loader as detailLoader, meta as detailMeta } from './detail';
import DirectoryIndex, { ErrorBoundary as IndexError, loader as indexLoader, meta as indexMeta } from './index';

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Server-renders a route the way the framework does: loader, then the route (or its ErrorBoundary). */
async function render(
	path: string,
	url: string,
	route: { Component: unknown; ErrorBoundary: unknown; loader: unknown },
	lang: 'en' | 'cs' = 'en',
) {
	const handler = createStaticHandler([
		{
			path,
			Component: route.Component as never,
			ErrorBoundary: route.ErrorBoundary as never,
			loader: route.loader as never,
		},
	]);
	const context = await handler.query(new Request(url));
	if (context instanceof Response) throw context;
	const router = createStaticRouter(handler.dataRoutes, context);
	const html = renderToString(
		<LocaleProvider initialLocale={lang}>
			<StaticRouterProvider router={router} context={context} hydrate={false} />
		</LocaleProvider>,
	);
	return { html, status: context.statusCode, context };
}

const detailRoute = { Component: DirectoryDetail, ErrorBoundary: DetailError, loader: detailLoader };
const indexRoute = { Component: DirectoryIndex, ErrorBoundary: IndexError, loader: indexLoader };

describe('detail page, server-rendered', () => {
	it('renders exactly one JSON-LD script even when the name tries to close it', async () => {
		vi.stubGlobal('fetch', async () => json({ ...provider, name: XSS_NAME }));
		const { html, status } = await render(
			':lang/directory/:id',
			`http://localhost:5173/en/directory/${provider.id}`,
			detailRoute,
		);
		expect(status).toBe(200);
		expect(html.match(/<script/g)).toHaveLength(1);
		expect(html.match(/application\/ld\+json/g)).toHaveLength(1);
		const body = html.slice(html.indexOf('<script'), html.indexOf('</script>'));
		expect(body).not.toContain('</script');
		expect(body).toContain('\\u003c/script\\u003e');
		// The visible heading is escaped by React, never raw markup.
		expect(html).not.toContain('<script>alert');
	});

	it('emits a Physician next to the MedicalClinic for a practitioner practice', async () => {
		vi.stubGlobal('fetch', async () => json(practice));
		const { html } = await render(
			':lang/directory/:id',
			`http://localhost:5173/en/directory/${practice.id}`,
			detailRoute,
		);
		expect(html).toContain('"@type":"MedicalClinic"');
		expect(html).toContain('"@type":"Physician"');
	});

	it('shows the NRPZS and EMA attribution and the provider data in Czech', async () => {
		vi.stubGlobal('fetch', async () => json(provider));
		const { html } = await render(
			':lang/directory/:id',
			`http://localhost:5173/cs/directory/${provider.id}`,
			detailRoute,
			'cs',
		);
		expect(html).toContain('CC BY 4.0');
		expect(html).toContain('EMA');
		expect(html).toContain('Obory');
		expect(html).toContain('V Úvalu 84');
	});

	it("links the record's own licence notice when the record carries one", async () => {
		vi.stubGlobal('fetch', async () => json(provider));
		const { html } = await render(
			':lang/directory/:id',
			`http://localhost:5173/en/directory/${provider.id}`,
			detailRoute,
		);
		expect(html).toContain('This record: © ÚZIS ČR, licence');
		expect(html).toContain(
			'<a href="https://creativecommons.org/licenses/by/4.0/" rel="license noopener noreferrer">CC BY 4.0</a>',
		);
	});

	it('shows no record notice for a record from contracts 0.1.0', async () => {
		vi.stubGlobal('fetch', async () =>
			json({ ...provider, attribution: { ...provider.attribution, acknowledgement: null } }),
		);
		const { html } = await render(
			':lang/directory/:id',
			`http://localhost:5173/en/directory/${provider.id}`,
			detailRoute,
		);
		expect(html).not.toContain('This record:');
		expect(html).toContain('CC BY 4.0');
	});

	it.each(['javascript:alert(1)', 'http://creativecommons.org/licenses/by/4.0/'])(
		'refuses the notice link %s: the page shows the unavailable notice, never the link',
		async (noticeUrl) => {
			const hostile = { ...provider.attribution.acknowledgement, noticeUrl };
			vi.stubGlobal('fetch', async () =>
				json({ ...provider, attribution: { ...provider.attribution, acknowledgement: hostile } }),
			);
			const { html } = await render(
				':lang/directory/:id',
				`http://localhost:5173/en/directory/${provider.id}`,
				detailRoute,
			);
			expect(html).toContain('The directory is unavailable');
			expect(html).not.toContain(noticeUrl);
		},
	);

	it('is a real 404 with no canonical for a missing provider, and still shows the attribution', async () => {
		vi.stubGlobal('fetch', async () => json({ title: 'Not Found', status: 404 }, 404));
		const { html, status, context } = await render(
			':lang/directory/:id',
			'http://localhost:5173/en/directory/00000000-0000-4000-8000-000000000000',
			detailRoute,
		);
		expect(status).toBe(404);
		expect(html).toContain('Provider not found');
		expect(html).toContain('CC BY 4.0');
		expect(html).not.toContain('application/ld+json');
		const meta = detailMeta({ loaderData: undefined, params: { lang: 'en', id: 'x' } } as never);
		expect(JSON.stringify(meta)).not.toContain('canonical');
		expect(context.errors).toBeTruthy();
	});

	it('is a 404 for a language that is not cs or en', async () => {
		vi.stubGlobal('fetch', async () => json(provider));
		const { status } = await render(
			':lang/directory/:id',
			`http://localhost:5173/fr/directory/${provider.id}`,
			detailRoute,
		);
		expect(status).toBe(404);
	});

	it('answers 503 when the api is unreachable instead of rendering an empty page', async () => {
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('fetch failed');
		});
		const { html, status } = await render(
			':lang/directory/:id',
			`http://localhost:5173/en/directory/${provider.id}`,
			detailRoute,
		);
		expect(status).toBe(503);
		expect(html).toContain('The directory is unavailable');
	});

	it('builds canonical and hreflang from the loader data', async () => {
		vi.stubGlobal('fetch', async () => json(provider));
		const handler = createStaticHandler([{ path: ':lang/directory/:id', loader: detailLoader as never }]);
		const context = await handler.query(new Request(`http://localhost:5173/cs/directory/${provider.id}`));
		if (context instanceof Response) throw context;
		const loaderData = Object.values(context.loaderData)[0];
		const meta = detailMeta({ loaderData, params: { lang: 'cs', id: provider.id } } as never);
		expect(meta).toContainEqual({
			tagName: 'link',
			rel: 'canonical',
			href: `http://localhost:5173/cs/directory/${provider.id}`,
		});
		expect(meta).toContainEqual({
			tagName: 'link',
			rel: 'alternate',
			hrefLang: 'en',
			href: `http://localhost:5173/en/directory/${provider.id}`,
		});
	});
});

describe('list page, server-rendered', () => {
	const page = {
		items: [provider, { ...provider, id: '33333333-3333-4333-8333-333333333333', name: XSS_NAME }],
		total: 120,
		nextCursor: 'abc',
	};

	it('renders one JSON-LD script, the true total, links and the next page link', async () => {
		vi.stubGlobal('fetch', async () => json(page));
		const { html } = await render(':lang/directory', 'http://localhost:5173/en/directory?q=motol', indexRoute);
		expect(html.match(/<script/g)).toHaveLength(1);
		expect(html).toContain('Providers found: 120');
		expect(html).toContain(`/en/directory/${provider.id}`);
		expect(html).toContain('after=abc');
		expect(html).toContain('CC BY 4.0');
	});

	it('passes the filters to the api and rejects an oversized query with 400', async () => {
		const seen: string[] = [];
		vi.stubGlobal('fetch', async (url: URL) => {
			seen.push(String(url));
			return json(page);
		});
		await render(
			':lang/directory',
			'http://localhost:5173/en/directory?q=motol&specialty=pediatrie&municipality=Praha',
			indexRoute,
		);
		expect(seen[0]).toContain('search=motol');
		expect(seen[0]).toContain('specialty=pediatrie');
		expect(seen[0]).toContain('municipality=Praha');
		const { status } = await render(
			':lang/directory',
			`http://localhost:5173/en/directory?q=${'a'.repeat(101)}`,
			indexRoute,
		);
		expect(status).toBe(400);
		expect(seen).toHaveLength(1);
	});

	it.each([
		['a C0 control', 'q=%01'],
		['a DEL', 'municipality=a%7Fb'],
		['a C1 control (NEL)', 'specialty=a%C2%85b'],
		['a trailing newline', 'q=abc%0A'],
		['a whitespace-only query', 'q=%20%20'],
		['a whitespace-only municipality', 'municipality=%09'],
	])('rejects %s with 400 before it calls the api', async (_label, query) => {
		const fetchSpy = vi.fn<typeof fetch>(async () => json(page));
		vi.stubGlobal('fetch', fetchSpy);
		const { status } = await render(':lang/directory', `http://localhost:5173/en/directory?${query}`, indexRoute);
		expect(status).toBe(400);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('still accepts an empty filter, which is what a submitted empty form sends', async () => {
		vi.stubGlobal('fetch', async () => json(page));
		const { status } = await render(
			':lang/directory',
			'http://localhost:5173/en/directory?q=&specialty=&municipality=',
			indexRoute,
		);
		expect(status).toBe(200);
	});

	it('sets canonical and hreflang for the list in both locales', () => {
		const meta = indexMeta({ loaderData: { baseUrl: 'https://teleward.test' }, params: { lang: 'cs' } } as never);
		expect(meta).toContainEqual({ tagName: 'link', rel: 'canonical', href: 'https://teleward.test/cs/directory' });
		expect(meta).toContainEqual({
			tagName: 'link',
			rel: 'alternate',
			hrefLang: 'en',
			href: 'https://teleward.test/en/directory',
		});
	});

	it('renders accessible search, navigation, sign-in entry, and NRPZS attribution landmarks', async () => {
		vi.stubGlobal('fetch', async () => json(page));
		const { html, status } = await render(':lang/directory', 'http://localhost:5173/en/directory', indexRoute);
		expect(status).toBe(200);
		expect(html).toContain('role="search"');
		expect(html).toContain('aria-label="Directory navigation"');
		expect(html).toContain('href="/"');
		expect(html).toContain('Clinician &amp; patient sign in');
		expect(html).toContain('CC BY 4.0');
	});

	it('refuses non-http(s) provider website schemes on the detail page', async () => {
		vi.stubGlobal('fetch', async () =>
			json({ ...provider, contacts: { ...provider.contacts, website: 'javascript:alert(1)' } }),
		);
		const { html, status } = await render(
			':lang/directory/:id',
			`http://localhost:5173/en/directory/${provider.id}`,
			detailRoute,
		);
		expect(status).toBe(200);
		expect(html).not.toContain('href="javascript:');
	});
});
