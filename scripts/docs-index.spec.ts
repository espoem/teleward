import { readFileSync, readdirSync } from 'node:fs';
import { gitFiles } from './doc-links.ts';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { linkTargets } from './doc-links.ts';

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

/**
 * What each matrix row has to show, so the table cannot cite a file or an ADR that is not about the technology:
 * `where` must appear in at least one linked source file, `adr` in the linked ADR (a row with no ADR says "none"),
 * and `proof` in at least one linked test.
 */
const EVIDENCE: Record<string, { where: RegExp; adr?: RegExp; proof?: RegExp }> = {
	'React 19': { where: /from 'react'/, proof: /render|screen/ },
	'Redux Toolkit': { where: /@reduxjs\/toolkit/, adr: /@reduxjs\/toolkit/, proof: /Slice|slice|store/ },
	'redux-saga': { where: /redux-saga/, adr: /saga/i, proof: /saga/i },
	'React Router 8': { where: /react-router|RouteConfig/, adr: /React Router/, proof: /route|Route/ },
	'TypeScript 7': { where: /compilerOptions/, adr: /TypeScript 7/ },
	'MSE SourceBuffer': { where: /SourceBuffer/, adr: /SourceBuffer/, proof: /SourceBuffer|MediaSource/ },
	WebSockets: { where: /WebSocket/, adr: /WebSocket/, proof: /WebSocket|ws/ },
	'Server-Sent Events': { where: /text\/event-stream/, adr: /Server-Sent|SSE/, proof: /text\/event-stream/ },
	'Multi-camera video grid': { where: /Tile|grid/i, adr: /grid/i, proof: /grid|Bed/i },
	'Express 5': { where: /from 'express'/, proof: /createApiServer|fetch\(/ },
	GraphQL: { where: /graphql-yoga|createYoga/, adr: /GraphQL/, proof: /graphql/i },
	'PostgreSQL 18.7': { where: /drizzle-orm/, adr: /PostgreSQL/, proof: /postgres|Postgres/ },
	'FHIR R4': { where: /FHIR|fhir/, adr: /FHIR/, proof: /fhir/i },
	Monorepo: { where: /plugins|packages|namedInputs/, adr: /Nx/ },
	Containers: { where: /FROM |services:/, adr: /Dockerfile|container/i, proof: /image|Dockerfile|migrations/i },
	Kubernetes: { where: /apiVersion/, adr: /Kubernetes|Helm/, proof: /helm|kubernetes|policy/i },
	'TanStack AI': { where: /@tanstack\/ai/, adr: /TanStack/, proof: /ChatClient|tanstack|triage/i },
	'React Hook Form': { where: /react-hook-form/, proof: /form|Form/ },
	'Zod (': { where: /zod\/mini/, adr: /zod\/mini/, proof: /zod|parse|Request/ },
	SEO: {
		where: /JSON-LD|ld\+json|canonical|sitemap/i,
		adr: /SEO|JSON-LD|sitemap/i,
		proof: /JSON-LD|canonical|sitemap|robots/i,
	},
	'Web Vitals': { where: /web-vitals|Web Vital|LCP|Vital/, adr: /Web Vitals/, proof: /vital|Vital|rum/ },
	'AWS ECS Express Mode': { where: /ExpressGatewayService/, adr: /Express Mode/, proof: /Express|Gateway/ },
	'AWS Lambda': { where: /handler/i, adr: /Lambda/, proof: /handler/i },
	OpenTelemetry: { where: /@opentelemetry/, adr: /OpenTelemetry|OTel/, proof: /trace|span/i },
	'Clean Architecture': { where: /export/, adr: /layers/i, proof: /Appointment|WaitingRoom|waiting/i },
	'Event-driven architecture': { where: /outbox/i, adr: /outbox/i, proof: /outbox|relay/i },
};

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

	it('links source files that mention the technology and tests that exist and are about it', () => {
		const problems: string[] = [];
		for (const [technology, where, proof] of rows) {
			const rule = Object.entries(EVIDENCE).find(([key]) => technology!.startsWith(key))![1];
			if (!linkTargets(where!).some((href) => rule.where.test(read(href))))
				problems.push(`${technology}: no linked file mentions it`);
			const proofs = linkTargets(proof!);
			for (const href of proofs) {
				if (!/(\.spec\.tsx?|\.test\.tsx?|\.sh|^\.github\/workflows\/ci\.yml)$/.test(href))
					problems.push(`${technology}: ${href} is not a test`);
			}
			const tests = proofs.filter((href) => !href.startsWith('.github/'));
			if (rule.proof && !tests.some((href) => rule.proof!.test(read(href))))
				problems.push(`${technology}: no linked test mentions it`);
		}
		expect(problems).toEqual([]);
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
