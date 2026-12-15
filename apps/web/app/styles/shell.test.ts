import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { colorsNamed } from 'culori';
import { parse as parseCss } from 'postcss';
import { describe, expect, it } from 'vitest';

// "Tokens only": outside tokens.css, no stylesheet may hold a colour, a length, a duration or any other number
// unless an ALLOWLIST entry names that exact declaration and says why. Media-query conditions are exempt:
// custom properties cannot be used in them.
const dir = import.meta.dirname;
const stylesheets = readdirSync(dir).filter((name) => name.endsWith('.css') && name !== 'tokens.css');

interface Allowed {
	declaration: string;
	reason: string;
	/** The only stylesheets the entry covers. Without it the declaration is allowed in every stylesheet. */
	files?: string[];
}

const ALLOWLIST: Allowed[] = [
	{ declaration: 'min-height: 100dvh', reason: 'the app frame fills the dynamic viewport' },
	{ declaration: 'height: 100dvh', reason: 'the sticky rail is exactly one viewport tall' },
	{ declaration: 'text-size-adjust: 100%', reason: 'a keyword-like value that stops mobile text inflation' },
	{ declaration: '-webkit-text-size-adjust: 100%', reason: 'the same, for WebKit' },
	{
		declaration: 'grid-template-columns: var(--size-rail) minmax(0, 1fr)',
		reason: 'fixed rail, flexible page; 1fr is a track share',
	},
	{ declaration: 'grid-template-columns: minmax(0, 1fr)', reason: 'single flexible track' },
	{
		declaration: 'grid-template-columns: repeat(2, minmax(0, 1fr))',
		reason: 'two equal menu columns on narrow screens',
	},
	{
		declaration: 'grid-template-columns: repeat(auto-fit, minmax(var(--size-column), 1fr))',
		reason: 'responsive legend columns',
	},
	{
		declaration: 'grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--size-tile)), 1fr))',
		reason: 'responsive wrapping Bed grid so 5+ tiles never crush into one row or overflow',
		files: ['tile.css'],
	},
	{ declaration: 'margin: calc(var(--border-width) * -1)', reason: 'sr-only: negative hairline margin' },
	{ declaration: 'clip-path: inset(50%)', reason: 'sr-only clipping geometry' },
	{ declaration: 'clip-path: polygon(50% 0, 100% 100%, 0 100%)', reason: 'critical triangle shape' },
	{ declaration: 'clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%)', reason: 'warning diamond shape' },
	{
		declaration: 'clip-path: polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)',
		reason: 'patient webcam hexagon shape',
	},
	{
		declaration:
			'background: repeating-linear-gradient(45deg, var(--color-state-offline) 0 25%, var(--color-hatch) 25% 50%)',
		reason: 'offline hatch geometry (angle and stop shares)',
	},
	{ declaration: 'aspect-ratio: 16 / 9', reason: 'the 360p Rendition is 640x360, so the video well is 16:9' },
	{ declaration: 'opacity: 1', reason: 'the shown 720p video is fully opaque; 0 is the hidden state' },
	{ declaration: 'grid-column: 1 / -1', reason: 'the Bed in Focus and the hint span every grid column' },
	{ declaration: 'flex-basis: 100%', reason: 'the Bed grid takes the whole rack row' },
	{ declaration: 'grid-row: 1', reason: 'the Bed in Focus takes the first grid row' },
	{
		declaration: 'width: 100%',
		reason: 'the unavailable menu button fills its list item like the links; a tile fills its cell',
		files: ['shell.css', 'tile.css'],
	},
];

const COLOUR_FUNCTION = /\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;
const NUMBER = /(?<![\w.#-])-?(?:\d+\.\d+|\d+|\.\d+)[a-z%]*/gi;
const NAMED = new Set(Object.keys(colorsNamed));

const normalise = (text: string) => text.replaceAll(/\s+/g, ' ').trim();

/** Findings in one stylesheet's source: each is a declaration that holds a literal and is not allowlisted. */
export function literals(source: string, used = new Set<string>(), file?: string): string[] {
	const found: string[] = [];
	parseCss(source).walkDecls((decl) => {
		const declaration = normalise(`${decl.prop}: ${decl.value}`);
		const allowed = ALLOWLIST.find(
			(entry) =>
				entry.declaration === declaration && (!entry.files || (file !== undefined && entry.files.includes(file))),
		);
		if (allowed) {
			used.add(allowed.declaration);
			return;
		}
		if (decl.prop.startsWith('--')) {
			// A custom property in a component stylesheet may only alias a token.
			if (!/^var\(--[\w-]+\)$/.test(decl.value.trim())) found.push(declaration);
			return;
		}
		const value = decl.value.replaceAll(/var\(--[\w-]+\)/g, '');
		const words = value.toLowerCase().match(/[a-z]+/g) ?? [];
		const numbers = [...value.matchAll(NUMBER)].map((match) => match[0]).filter((text) => text !== '0');
		if (COLOUR_FUNCTION.test(value) || HEX.test(value) || words.some((word) => NAMED.has(word)) || numbers.length > 0) {
			found.push(declaration);
		}
	});
	return found;
}

describe('shell stylesheets use tokens only', () => {
	it('finds the stylesheets', () => {
		expect(stylesheets).toEqual(['app.css', 'base.css', 'scheduling.css', 'shell.css', 'tile.css', 'triage.css']);
	});

	const used = new Set<string>();

	it.each(stylesheets)('%s has no literal outside the allowlist', (file) => {
		expect(literals(readFileSync(join(dir, file), 'utf8'), used, file)).toEqual([]);
	});

	it('has no stale allowlist entry', () => {
		expect(ALLOWLIST.map((entry) => entry.declaration).filter((declaration) => !used.has(declaration))).toEqual([]);
	});

	it('every var() reads a declared token', () => {
		const declared = new Set(
			[...readFileSync(join(dir, 'tokens.css'), 'utf8').matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]),
		);
		const undeclared: string[] = [];
		for (const file of stylesheets) {
			const source = readFileSync(join(dir, file), 'utf8');
			// A component stylesheet may alias a token into a local custom property (declared with var()), nothing else.
			const local = new Set([...source.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]));
			for (const match of source.matchAll(/var\((--[\w-]+)/g)) {
				if (!declared.has(match[1]!) && !local.has(match[1]!) && match[1] !== '--vital') undeclared.push(match[1]!);
			}
		}
		expect(undeclared).toEqual([]);
	});

	it('disabled and current states never share a hover rule: hover styles apply to real links only', () => {
		const source = readFileSync(join(dir, 'shell.css'), 'utf8');
		const hovers: string[] = [];
		parseCss(source).walkRules((rule) => {
			if (rule.selector.includes(':hover') && rule.selector.includes('nav-item')) hovers.push(rule.selector);
		});
		expect(hovers.length).toBeGreaterThan(0);
		expect(hovers.every((selector) => selector.split(',').every((part) => part.trim().startsWith('a.nav-item')))).toBe(
			true,
		);
	});
});

describe('a file-scoped allowlist entry', () => {
	it('does not cover the same declaration in another stylesheet', () => {
		expect(literals('a { width: 100% }', new Set(), 'shell.css')).toEqual([]);
		expect(literals('a { width: 100% }', new Set(), 'scheduling.css')).toEqual(['width: 100%']);
		expect(literals('a { width: 100% }')).toEqual(['width: 100%']);
	});
});

describe('literals()', () => {
	it.each([
		['a { color: red }', 'a named colour'],
		['a { color: #fff }', 'a hex colour'],
		['a { color: rgb(0 0 0) }', 'a colour function'],
		['a { margin: 4px }', 'a length'],
		['a { margin: 2dvh }', 'a viewport unit'],
		['a { transform: rotate(45deg) }', 'an angle'],
		['a { width: 50% }', 'a percentage'],
		['a { grid-template-columns: 1fr 2fr }', 'a track share'],
		['a { transition: color 120ms }', 'a duration'],
		['a { line-height: 1.4 }', 'a unitless number'],
		['a { --local: 4px }', 'a local custom property that is not a token alias'],
	])('catches %s (%s)', (source) => {
		expect(literals(source)).toHaveLength(1);
	});

	it.each([
		'a { margin: 0; padding: var(--space-2) var(--space-4) }',
		'a { color: var(--color-ink); background: transparent; border: 0 }',
		'a { --local: var(--color-ink) }',
		'a { min-height: 100dvh }',
	])('lets through %s', (source) => {
		expect(literals(source)).toEqual([]);
	});
});

const shapes = () => {
	const found = new Map<string, string>();
	parseCss(readFileSync(join(dir, 'shell.css'), 'utf8')).walkRules((rule) => {
		const body = normalise(rule.nodes.map((node) => node.toString()).join(';'));
		for (const selector of rule.selectors) {
			const match = /^\.(mark-[\w-]+)::before$/.exec(selector);
			if (match) found.set(match[1]!, `${found.get(match[1]!) ?? ''}${body}`);
		}
	});
	return found;
};

describe('state marks', () => {
	// Shape plus label carries a state, never colour alone, so two states that can sit side by side need different shapes.
	it.each([
		['waiting for the patient', 'mark-waiting', 'mark-reconnecting'],
		['waiting for the patient', 'mark-waiting', 'mark-buffering'],
		['no camera', 'mark-webcam-no-camera', 'mark-webcam-unsupported'],
		['asking for the camera', 'mark-webcam-requesting', 'mark-webcam-interrupted'],
	])('%s differs in shape from its neighbour', (_name, one, other) => {
		const all = shapes();
		expect(all.get(one)).toBeDefined();
		expect(all.get(one)).not.toBe(all.get(other));
	});
});

const declsOf = (file: string, selector: string) => {
	const found = new Map<string, string>();
	parseCss(readFileSync(join(dir, file), 'utf8')).walkRules((rule) => {
		if (!rule.selectors.includes(selector)) return;
		rule.walkDecls((decl) => {
			found.set(decl.prop, normalise(decl.value));
		});
	});
	return found;
};

describe('tile and rack overflow containment', () => {
	it('enforces responsive wrapping and overflow containment for 5+ tiles in .bed-grid, .tile, .tile-head and .rack', () => {
		const grid = declsOf('tile.css', '.bed-grid');
		expect(grid.get('grid-template-columns')).toContain('auto-fill');
		expect(grid.get('grid-template-columns')).toContain('min(100%, var(--size-tile))');
		expect(grid.get('min-width')).toBe('0');

		const tile = declsOf('tile.css', '.tile');
		expect(tile.get('min-width')).toBe('0');
		expect(tile.get('overflow')).toBe('hidden');

		const head = declsOf('tile.css', '.tile-head');
		expect(head.get('flex-wrap')).toBe('wrap');
		expect(head.get('min-width')).toBe('0');

		const rack = declsOf('shell.css', '.rack');
		expect(rack.get('min-width')).toBe('0');
		expect(rack.get('overflow')).toBe('hidden');
	});
});
