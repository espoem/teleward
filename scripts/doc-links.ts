// Checks that every relative link in the committed Markdown points at a file or directory that exists, so the README
// coverage matrix cannot rot. Offline by design: absolute URLs are listed, never fetched.
// `node scripts/doc-links.ts` exits 1 and prints each broken link. Anchors (`#section`) are not resolved.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import MarkdownIt from 'markdown-it';

export interface BrokenLink {
	file: string;
	href: string;
}

const markdown = new MarkdownIt();

/** Every link target in one Markdown text, from inline links, images and reference definitions. */
export function linkTargets(text: string): string[] {
	const targets: string[] = [];
	const visit = (tokens: ReturnType<typeof markdown.parse>) => {
		for (const token of tokens) {
			const href = token.attrGet('href') ?? token.attrGet('src');
			if (typeof href === 'string') targets.push(href);
			if (token.children) visit(token.children);
		}
	};
	visit(markdown.parse(text, {}));
	return targets;
}

/** A target that names a path in the repository: not a URL, not a bare anchor, not a mail link. */
export function isRelativePath(href: string): boolean {
	return !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('//') && !href.startsWith('#') && href !== '';
}

/** The path with its percent escapes decoded, or undefined when they are malformed (`100%.md`): that link is broken. */
function decodePath(path: string): string | undefined {
	try {
		return decodeURIComponent(path);
	} catch {
		return undefined;
	}
}

/** The relative links of `file` (a path under `root`) whose target does not exist. */
export function brokenLinks(root: string, file: string): BrokenLink[] {
	const text = readFileSync(join(root, file), 'utf8');
	return linkTargets(text)
		.filter(isRelativePath)
		.filter((href) => {
			const path = decodePath(href.split(/[?#]/, 1)[0]!);
			return path === undefined || !existsSync(resolve(root, dirname(file), path));
		})
		.map((href) => ({ file, href }));
}

/** The tracked Markdown files that are ours to check: vendored agent skills belong to third parties. */
export function trackedMarkdown(root: string): string[] {
	return execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' })
		.split('\0')
		.filter((file) => file !== '' && !/^\.(agents|claude|codex)\//.test(file) && existsSync(join(root, file)));
}

if (process.argv[1]?.endsWith('doc-links.ts')) {
	const root = resolve(import.meta.dirname, '..');
	const broken = trackedMarkdown(root).flatMap((file) => brokenLinks(root, file));
	for (const { file, href } of broken) console.error(`${file}: broken link ${href}`);
	if (broken.length > 0) process.exitCode = 1;
	else console.log(`all relative links in ${trackedMarkdown(root).length} Markdown files resolve`);
}
