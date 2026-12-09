import { readFileSync, readdirSync } from 'node:fs';
import { codeTokens } from './code-tokens.ts';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitFiles, linkTargets } from './doc-links.ts';

const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** The cells of every row of the first Markdown table whose header row starts with `firstHeader`. */
function tableRows(text: string, firstHeader: string): string[][] {
	const lines = text.split('\n');
	const start = lines.findIndex((line) => line.startsWith(`| ${firstHeader}`));
	if (start === -1) throw new Error(`no table starting with ${firstHeader}`);
	const rows: string[][] = [];
	for (const line of lines.slice(start + 2)) {
		if (!line.startsWith('|')) break;
		rows.push(
			line
				.slice(1, -1)
				.split(/ \| /)
				.map((cell) => cell.trim()),
		);
	}
	return rows;
}

/** A pattern for the code of a file: `code` for identifiers and imports, `literal` for string values. */
interface Use {
	code?: RegExp;
	literal?: RegExp;
}

/**
 * What each matrix row has to show, so the table cannot cite a file or an ADR that is not about the technology:
 * `where` must be used in the code of at least one linked source file (an identifier or an import, never a comment),
 * `adr` must appear in the linked ADR (a row with no ADR says "none"), and `proof` must be used in the code of at
 * least one linked test.
 */
const EVIDENCE: Record<string, { where: Use; adr?: RegExp; proof?: Use }> = {
	'React 19': { where: { code: /^react$/ }, proof: { code: /^(render|renderToString)$/ } },
	'Redux Toolkit': {
		where: { code: /^(createSlice|configureStore)$/ },
		adr: /@reduxjs\/toolkit/,
		proof: { code: /^(streamsReducer|createAppStore)$/ },
	},
	'redux-saga': {
		where: { code: /^(redux-saga|takeEvery)$/ },
		adr: /saga/i,
		proof: { code: /^(createAppStore|eventChannel|createSagaMiddleware)$/ },
	},
	'React Router 8': {
		where: { code: /^@react-router\/dev\/routes$/ },
		adr: /React Router/,
		proof: { code: /^(createRoutesStub|createMemoryRouter|MemoryRouter)$/ },
	},
	'TypeScript 7': { where: { code: /^"strict": true,?$/ }, adr: /TypeScript 7/ },
	'MSE SourceBuffer': {
		where: { code: /^addSourceBuffer$/ },
		adr: /SourceBuffer/,
		proof: { code: /^(addSourceBuffer|MediaSource)$/ },
	},
	WebSockets: { where: { code: /^WebSocketServer$/ }, adr: /WebSocket/, proof: { code: /^(ws|WebSocket)$/ } },
	'Server-Sent Events': {
		where: { literal: /^text\/event-stream$/ },
		adr: /Server-Sent|SSE/,
		proof: { literal: /^text\/event-stream/ },
	},
	'Multi-camera video grid': { where: { code: /^BedTile$/ }, adr: /grid/i, proof: { literal: /^data-focused$/ } },
	'Express 5': { where: { code: /^express$/ }, proof: { code: /^createApiServer$/ } },
	GraphQL: { where: { code: /^(graphql-yoga|createYoga)$/ }, adr: /GraphQL/, proof: { code: /^graphql$/ } },
	'PostgreSQL 18.7': {
		where: { code: /^drizzle-orm\/pg-core$/ },
		adr: /PostgreSQL/,
		proof: { code: /^(pg|Pool|createDatabase)$/ },
	},
	'FHIR R4': { where: { code: /^(sendFhir|sendOutcome)$/ }, adr: /FHIR/, proof: { literal: /fhir/i } },
	Monorepo: { where: { code: /^"namedInputs": \{$|^packages:$/ }, adr: /Nx/ },
	Containers: {
		where: { code: /^(FROM |services:$)/ },
		adr: /Dockerfile|container/i,
		proof: { code: /docker|podman/i },
	},
	Kubernetes: { where: { code: /^apiVersion: v2$/ }, adr: /Kubernetes|Helm/, proof: { code: /^checkPolicies$/ } },
	'TanStack AI': {
		where: { code: /^@tanstack\/ai/ },
		adr: /TanStack/,
		proof: { code: /^(chatParamsFromRequestBody|@tanstack\/ai.*)$/ },
	},
	'React Hook Form': { where: { code: /^useForm$/ }, proof: { code: /^(getByLabelText|getByRole|userEvent)$/ } },
	'Zod (': { where: { code: /^zod\/mini$/ }, adr: /zod\/mini/, proof: { code: /^(parse|safeParse|zod\/mini)$/ } },
	SEO: {
		where: { code: /^(providerJsonLd|SitemapStream)$/ },
		adr: /SEO|JSON-LD|sitemap/i,
		proof: { code: /^(providerJsonLd|listJsonLd|serializeJsonLd)$/ },
	},
	'Web Vitals': {
		where: { code: /^web-vitals\/attribution$/ },
		adr: /Web Vitals/,
		proof: { code: /^(WEB_VITALS|recordVital)$/ },
	},
	'AWS ECS Express Mode': {
		where: { code: /^CfnExpressGatewayService$/ },
		adr: /Express Mode/,
		proof: { literal: /ExpressGatewayService/ },
	},
	'AWS Lambda': {
		where: { code: /^(SQSEvent|aws-lambda)$/ },
		adr: /Lambda/,
		proof: { code: /^(SQSEvent|SQSBatchResponse)$/ },
	},
	OpenTelemetry: {
		where: { code: /^@opentelemetry\// },
		adr: /OpenTelemetry|OTel/,
		proof: { code: /^(trace|SpanKind|propagation)$/ },
	},
	'Clean Architecture': {
		where: { code: /^(SchedulingStore|compareWaiting)$/ },
		adr: /layers/i,
		proof: { literal: /waiting-room\/call-next/ },
	},
	'Event-driven architecture': {
		where: { code: /^outbox$/ },
		adr: /outbox/i,
		proof: { code: /^(appendToOutbox|PutEventsCommand)$/ },
	},
};

/** True when the code of one of `files` (comments removed) matches `use`. */
function usedIn(use: Use, files: { path: string; text: string }[]): boolean {
	return files.some(({ path, text }) => {
		const tokens = codeTokens(path, text);
		return (
			(use.code !== undefined && tokens.code.some((token) => use.code!.test(token))) ||
			(use.literal !== undefined && tokens.literals.some((token) => use.literal!.test(token)))
		);
	});
}

const filesOf = (cell: string) => linkTargets(cell).map((path) => ({ path, text: read(path) }));
/** The same files with the code removed: one comment line is all that is left. */
const gutted = (files: { path: string; text: string }[]) =>
	files.map(({ path }) => ({ path, text: /\.(json|ya?ml)$|Dockerfile/.test(path) ? '# gutted\n' : '// gutted\n' }));

describe('the README coverage matrix', () => {
	const rows = tableRows(read('README.md'), 'Technology');

	// The teleward-owned entries of the must-have list in the spec (the proxyloom ones are checked below).
	const required = [
		'React',
		'Redux Toolkit',
		'redux-saga',
		'React Router',
		'TypeScript',
		'MSE SourceBuffer',
		'WebSockets',
		'Server-Sent Events',
		'Multi-camera video grid',
		'Express',
		'GraphQL',
		'PostgreSQL',
		'FHIR',
		'Monorepo',
		'Containers',
		'Kubernetes',
		'TanStack AI',
		'React Hook Form',
		'Zod',
		'SEO',
		'Web Vitals',
		'AWS ECS Express Mode',
		'AWS Lambda',
		'OpenTelemetry',
		'Clean Architecture',
		'Event-driven architecture',
	];

	it.each(required)('has a row for %s', (name) => {
		expect(rows.some(([technology]) => technology!.startsWith(name))).toBe(true);
	});

	it('names every row in the evidence table of this test, and no row is missing from it', () => {
		const keys = Object.keys(EVIDENCE);
		const named = rows.map(([technology]) => keys.find((key) => technology!.startsWith(key)));
		expect(named.filter((key) => key === undefined)).toEqual([]);
		expect(new Set(named).size).toBe(keys.length);
	});

	it('gives every row a file, a proof and an ADR link (or says there is none)', () => {
		for (const [, where, proof, adr] of rows) {
			expect(linkTargets(where!).length).toBeGreaterThan(0);
			expect(linkTargets(proof!).length).toBeGreaterThan(0);
			expect(adr!.startsWith('none') || linkTargets(adr!).length > 0).toBe(true);
		}
	});

	it('cites an ADR only when it names the technology, and the link points at an ADR', () => {
		const problems: string[] = [];
		for (const [technology, , , adr] of rows) {
			const rule = Object.entries(EVIDENCE).find(([key]) => technology!.startsWith(key))![1];
			if (adr!.startsWith('none')) {
				if (rule.adr) problems.push(`${technology}: the row says none but a pattern names an ADR`);
				continue;
			}
			for (const href of linkTargets(adr!)) {
				if (!/^docs\/adr\/\d{4}-[a-z0-9-]+\.md$/.test(href)) problems.push(`${technology}: ${href} is not an ADR`);
				else if (!rule.adr?.test(read(href))) problems.push(`${technology}: ${href} does not mention it`);
			}
		}
		expect(problems).toEqual([]);
	});

	it('links source files that use the technology in code and tests that exist and are about it', () => {
		const problems: string[] = [];
		for (const [technology, where, proof] of rows) {
			const rule = Object.entries(EVIDENCE).find(([key]) => technology!.startsWith(key))![1];
			if (!usedIn(rule.where, filesOf(where!))) problems.push(`${technology}: no linked file uses it in code`);
			const proofs = linkTargets(proof!);
			for (const href of proofs) {
				if (!/(\.spec\.tsx?|\.test\.tsx?|\.sh|^\.github\/workflows\/ci\.yml)$/.test(href))
					problems.push(`${technology}: ${href} is not a test`);
			}
			const tests = proofs.filter((href) => !href.startsWith('.github/')).map((path) => ({ path, text: read(path) }));
			if (rule.proof && !usedIn(rule.proof, tests)) problems.push(`${technology}: no linked test uses it in code`);
		}
		expect(problems).toEqual([]);
	});

	it('fails a row whose linked files are reduced to a comment, so a mention is not use', () => {
		const survivors: string[] = [];
		for (const [technology, where, proof] of rows) {
			const rule = Object.entries(EVIDENCE).find(([key]) => technology!.startsWith(key))![1];
			if (usedIn(rule.where, gutted(filesOf(where!)))) survivors.push(`${technology}: where`);
			const tests = filesOf(proof!).filter(({ path }) => !path.startsWith('.github/'));
			if (rule.proof && usedIn(rule.proof, gutted(tests))) survivors.push(`${technology}: proof`);
		}
		expect(survivors).toEqual([]);
	});

	it('does not take a technology named only in a comment or a string for use of it', () => {
		const text = "// WebSocketServer from 'ws'\nconst note = 'WebSocketServer';\nexport const x = 1;\n";
		expect(usedIn({ code: /^(WebSocketServer|ws)$/ }, [{ path: 'a.ts', text }])).toBe(false);
		expect(usedIn({ code: /^WebSocketServer$/ }, [{ path: 'a.ts', text: 'new WebSocketServer({});' }])).toBe(true);
		expect(usedIn({ code: /^ws$/ }, [{ path: 'a.ts', text: "import { WebSocket } from 'ws';" }])).toBe(true);
		expect(usedIn({ code: /^FROM / }, [{ path: 'x.Dockerfile', text: '# FROM node\n' }])).toBe(false);
		expect(usedIn({ code: /^FROM / }, [{ path: 'x.Dockerfile', text: 'FROM node:26 # base\n' }])).toBe(true);
	});

	it('sends the proxyloom technologies to the proxyloom repository and claims no file for them', () => {
		const readme = read('README.md');
		const section = readme.slice(readme.indexOf('### Owned by proxyloom'), readme.indexOf('## Measured numbers'));
		expect(linkTargets(section)).toContain('https://github.com/espoem/proxyloom');
		for (const name of ['FastAPI', 'Pydantic', 'Apify Actor', 'rotating HTTP proxy']) expect(section).toContain(name);
		for (const [technology] of rows) expect(technology).not.toMatch(/FastAPI|Pydantic|Apify|proxy/i);
	});
});

describe('the ADR index', () => {
	const files = readdirSync(join(root, 'docs/adr')).filter((name) => /^\d{4}-.+\.md$/.test(name));
	const index = tableRows(read('docs/adr/README.md'), 'ADR');

	it('lists every ADR file once, from 0001 without a gap', () => {
		expect(index.map(([adr]) => linkTargets(adr!)[0])).toEqual(files.toSorted());
		expect(files[0]).toMatch(/^0001-/);
		expect(files.toSorted().map((name) => Number(name.slice(0, 4)))).toEqual(files.map((_, i) => i + 1));
	});

	it('shows the status and title each ADR states', () => {
		for (const [adr, title, status] of index) {
			const file = linkTargets(adr!)[0]!;
			const text = read(`docs/adr/${file}`);
			const stated = /^- Status: (.+)$/m.exec(text)?.[1] ?? /^## Status\s+(.+?)\.?$/m.exec(text)?.[1];
			expect(status).toBe(stated!.trim().replace(/\.$/, '').toLowerCase());
			expect(text.split('\n')[0]).toContain(title!);
		}
	});
});

describe('the glossary', () => {
	const glossary = read('GLOSSARY.md');
	const terms = [...glossary.matchAll(/^- \*\*(.+?)\*\*/gm)].map(([, term]) => term!);

	it('defines each term once', () => {
		expect(terms.filter((term, i) => terms.indexOf(term) !== i)).toEqual([]);
	});

	it('has no section named after a ticket number', () => {
		expect(glossary).not.toMatch(/^## .*\(ticket \d+\)/m);
	});

	it('has no dead term: each is used in the code or the docs outside the glossary', () => {
		const sources = gitFiles(root)
			.filter((file) => /\.(ts|tsx|md|json|graphql|sql|ya?ml|css)$/.test(file) && file !== 'GLOSSARY.md')
			.filter((file) => !/^(\.agents|\.claude|\.codex)\//.test(file) && !/lock/.test(file))
			.map((file) => read(file).toLowerCase())
			.join('\n');
		const dead = terms.filter((term) => {
			const variants = term
				.replace(/\(([^)]*)\)/g, '/$1/')
				.split('/')
				.map((variant) => variant.trim().toLowerCase())
				.filter(Boolean);
			return !variants.some((variant) => sources.includes(variant));
		});
		expect(dead).toEqual([]);
	});
});
