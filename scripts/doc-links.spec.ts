import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { brokenLinks, isRelativePath, linkTargets, trackedMarkdown } from './doc-links.ts';

const root = resolve(import.meta.dirname, '..');

/** The fastest of three scans, so a busy machine does not fail a timing test. */
const fastest = (input: string) =>
	Math.min(
		...Array.from({ length: 3 }, () => {
			const started = performance.now();
			linkTargets(input);
			return performance.now() - started;
		}),
	);

describe('linkTargets', () => {
	it('finds inline links, images, reference definitions and autolinks', () => {
		const text = ['[a](docs/a.md) ![i](img/x.png)', '', '[ref]: docs/ref.md', '', '<https://example.com/x>'].join('\n');
		expect(linkTargets(text)).toEqual(expect.arrayContaining(['docs/a.md', 'img/x.png', 'https://example.com/x']));
	});

	it('ignores link-like text inside code', () => {
		expect(linkTargets('`[a](missing.md)`\n\n```\n[b](missing.md)\n```')).toEqual([]);
	});
});

describe('isRelativePath', () => {
	it.each(['https://x.test/a', 'mailto:a@b.test', '//cdn.test/x', '#anchor', ''])('skips %j', (href) => {
		expect(isRelativePath(href)).toBe(false);
	});
	it.each(['a.md', './a.md', '../a.md#top', 'docs/a%20b.md'])('checks %j', (href) => {
		expect(isRelativePath(href)).toBe(true);
	});
});

describe('brokenLinks', () => {
	const dir = mkdtempSync(join(tmpdir(), 'doc-links-'));
	mkdirSync(join(dir, 'docs'));
	writeFileSync(join(dir, 'docs', 'real.md'), '# real\n');
	writeFileSync(
		join(dir, 'docs', 'page.md'),
		'[ok](real.md) [up](../docs/real.md#x) [dir](../docs) [gone](missing.md) [web](https://x.test/y)\n',
	);

	it('reports a link with a malformed percent escape as broken instead of throwing', () => {
		writeFileSync(join(dir, 'docs', 'bad.md'), '[a](100%.md) [b](%E0%A4%A.md)\n');
		expect(brokenLinks(dir, 'docs/bad.md')).toHaveLength(2);
	});

	it('scans 50k link-like characters in under 500 ms (about 10 ms idle; the margin is for a loaded CI worker), and unbalanced brackets cost no more than linear time', () => {
		expect(fastest(`[${'a'.repeat(50_000)}](${'b'.repeat(50_000)}`)).toBeLessThan(500);
		expect(fastest('(a)'.repeat(16_000))).toBeLessThan(500);
		// Doubling the brackets must not quadruple the time (the 400 ms floor keeps a busy machine out of the ratio).
		expect(fastest('['.repeat(40_000))).toBeLessThan(Math.max(400, 3 * fastest('['.repeat(20_000))));
	});

	it('reports only the targets that do not exist, resolved from the linking file', () => {
		expect(brokenLinks(dir, 'docs/page.md')).toEqual([{ file: 'docs/page.md', href: 'missing.md' }]);
	});
});

describe('the repository documentation', () => {
	it('has no broken relative link (README coverage matrix, ADRs, runbooks, glossary)', () => {
		const files = trackedMarkdown(root);
		expect(files).toContain('README.md');
		expect(files.flatMap((file) => brokenLinks(root, file))).toEqual([]);
	});
});
