import { readFileSync, readdirSync } from 'node:fs';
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

	it('gives every row a file, a proof and an ADR', () => {
		for (const [, where, proof, adr] of rows) {
			expect(linkTargets(where!).length).toBeGreaterThan(0);
			expect(linkTargets(proof!).length).toBeGreaterThan(0);
			expect(linkTargets(adr!).length).toBeGreaterThan(0);
			for (const href of linkTargets(adr!)) expect(href).toMatch(/^docs\/adr\/\d{4}-[a-z0-9-]+\.md$/);
		}
	});

	it('proves each technology with a test, a script or the CI job, never with a source file', () => {
		for (const [, , proof] of rows) {
			for (const href of linkTargets(proof!)) {
				expect(href).toMatch(/(\.spec\.tsx?|\.test\.tsx?|\.sh|^\.github\/workflows\/ci\.yml)$/);
			}
		}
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
});
