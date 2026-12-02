import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wcagContrast, parse } from 'culori';
import { parse as parseCss } from 'postcss';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');
const root = parseCss(css);

type Theme = 'light' | 'dark';

/** Splits `light-dark(a, b)` at its single top-level comma, so `rgb(0 0 0 / 1)` style values survive. */
function splitLightDark(value: string): [string, string] | undefined {
	const match = /^light-dark\((.*)\)$/s.exec(value.trim());
	if (!match) return undefined;
	const inner = match[1]!;
	let depth = 0;
	for (let index = 0; index < inner.length; index += 1) {
		const char = inner[index];
		if (char === '(') depth += 1;
		else if (char === ')') depth -= 1;
		else if (char === ',' && depth === 0) return [inner.slice(0, index).trim(), inner.slice(index + 1).trim()];
	}
	throw new Error(`light-dark() needs two arguments: ${value}`);
}

/** Every custom property declared on the bare `:root` rule, by name. */
const declared = new Map<string, string>();
root.walkRules(':root', (rule) => {
	rule.walkDecls(/^--/, (decl) => {
		declared.set(decl.prop, decl.value);
	});
});

/** Resolves one token to a colour string for a theme, following `var(--other)` aliases. */
function colour(name: string, theme: Theme, seen: string[] = []): string {
	const raw = declared.get(name);
	if (raw === undefined) throw new Error(`Token ${name} is not declared in tokens.css`);
	if (seen.includes(name)) throw new Error(`Token alias cycle: ${[...seen, name].join(' -> ')}`);
	const pair = splitLightDark(raw);
	const value = pair ? pair[theme === 'light' ? 0 : 1] : raw;
	const alias = /^var\((--[\w-]+)\)$/.exec(value);
	const resolved = alias ? colour(alias[1]!, theme, [...seen, name]) : value;
	if (!parse(resolved)) throw new Error(`Token ${name} (${theme}) is not a colour: ${resolved}`);
	return resolved;
}

const ratio = (foreground: string, background: string, theme: Theme) =>
	wcagContrast(colour(foreground, theme), colour(background, theme));

const TEXT = 4.5; // WCAG 2.2 SC 1.4.3 (normal text)
const UI = 3; // WCAG 2.2 SC 1.4.11 (UI components, graphical objects)

/** [foreground, background, minimum ratio, what it protects] */
type Pair = readonly [string, string, number, string];

const severities = ['critical', 'warning', 'advisory', 'normal'] as const;
const vitals = ['hr', 'spo2', 'bp', 'rr', 'temp'] as const;
const states = ['live', 'reconnecting', 'offline'] as const;

const pairs: Pair[] = [
	['--color-ink', '--color-ground', TEXT, 'body text on the page'],
	['--color-ink', '--color-surface', TEXT, 'body text on panels'],
	['--color-ink-2', '--color-ground', TEXT, 'secondary text on the page'],
	['--color-ink-2', '--color-surface', TEXT, 'secondary text on panels'],
	['--color-rail-ink', '--color-rail', TEXT, 'rail item text'],
	['--color-rail-ink-2', '--color-rail', TEXT, 'rail secondary text'],
	['--color-rail-ink', '--color-rail-line', TEXT, 'rail item text on hover and current'],
	['--color-rail-ink-2', '--color-rail-line', TEXT, 'rail secondary text on hover and current'],
	['--color-video-ink', '--color-video', TEXT, 'tile labels over the video well'],
	['--color-on-action', '--color-action', TEXT, 'primary button label'],
	['--color-on-action', '--color-action-hover', TEXT, 'primary button label on hover'],
	['--color-on-selection', '--color-selection', TEXT, 'selected text'],
	['--color-action', '--color-surface', UI, 'primary button boundary on panels'],
	['--color-action', '--color-ground', UI, 'primary button boundary on the page'],
	['--color-rail-ink', '--color-rail', UI, 'Alerts count badge border on the rail'],
	['--color-line-strong', '--color-surface', UI, 'control and tile boundary on panels'],
	['--color-line-strong', '--color-ground', UI, 'control boundary on the page'],
	['--color-focus', '--color-surface', UI, 'focus ring on panels'],
	['--color-focus', '--color-ground', UI, 'focus ring on the page'],
	['--color-rail-ink', '--color-rail', UI, 'focus ring on the rail'],
	...severities.flatMap((name): Pair[] => [
		[`--color-severity-${name}-on-fill`, `--color-severity-${name}-fill`, TEXT, `${name} badge label`],
		[`--color-severity-${name}-ink`, '--color-surface', TEXT, `${name} text on panels`],
		[`--color-severity-${name}-ink`, '--color-ground', TEXT, `${name} text on the page`],
		[`--color-severity-${name}-ink`, `--color-severity-${name}-tint`, TEXT, `${name} text on its tint`],
		// The badge fill alone can fail 3:1 (the warning amber is 2.17:1 on white), so badges carry a border in the ink token.
		[`--color-severity-${name}-ink`, '--color-surface', UI, `${name} badge border on panels`],
		[`--color-severity-${name}-ink`, '--color-ground', UI, `${name} badge border on the page`],
		['--color-ink', `--color-severity-${name}-tint`, TEXT, `body text on the ${name} tint`],
		['--color-ink-2', `--color-severity-${name}-tint`, TEXT, `secondary text on the ${name} tint`],
	]),
	...vitals.flatMap((name): Pair[] => [
		[`--color-vital-${name}`, '--color-surface', UI, `${name} marker on panels`],
		[`--color-vital-${name}`, '--color-ground', UI, `${name} marker on the page`],
	]),
	...states.flatMap((name): Pair[] => [
		[`--color-state-${name}`, '--color-video', UI, `${name} mark over the video well`],
		[`--color-state-${name}`, '--color-surface', UI, `${name} tile edge on panels`],
	]),
];

describe('design tokens', () => {
	it('declares one light-dark() pair per theme-dependent colour, and the video well in both themes alike', () => {
		const colours = [...declared].filter(([name]) => name.startsWith('--color-'));
		const fixed = colours.filter(([, value]) => !splitLightDark(value) && !value.startsWith('var('));
		expect(fixed.map(([name]) => name).toSorted()).toEqual([
			'--color-video',
			'--color-video-ink',
			'--color-video-line',
		]);
	});

	describe.each(['light', 'dark'] as const)('%s theme meets WCAG 2.2 AA', (theme) => {
		it.each(pairs)('%s on %s needs %d:1 (%s)', (foreground, background, minimum) => {
			expect(ratio(foreground, background, theme)).toBeGreaterThanOrEqual(minimum);
		});
	});

	it('lets an explicit data-theme override the operating system', () => {
		const schemes = new Map<string, string>();
		root.walkRules((rule) => {
			rule.walkDecls('color-scheme', (decl) => {
				schemes.set(rule.selector, decl.value);
			});
		});
		expect(schemes.get(':root')).toBe('light dark');
		expect(schemes.get(":root[data-theme='light']")).toBe('light');
		expect(schemes.get(":root[data-theme='dark']")).toBe('dark');
	});

	it('uses at most three radii', () => {
		expect([...declared.keys()].filter((name) => name.startsWith('--radius-'))).toHaveLength(3);
	});

	it('shortens movement but not colour changes under prefers-reduced-motion', () => {
		let reduced: Record<string, string> | undefined;
		root.walkAtRules('media', (atRule) => {
			if (!atRule.params.includes('prefers-reduced-motion: reduce')) return;
			reduced = {};
			atRule.walkDecls(/^--/, (decl) => {
				reduced![decl.prop] = decl.value;
			});
		});
		expect(reduced).toEqual({ '--duration-move': '0s', '--duration-emphasis': '0s' });
	});

	it('defines named layers in rising order', () => {
		const layers = ['base', 'raised', 'rail', 'drawer', 'overlay', 'toast'].map((name) =>
			Number(declared.get(`--z-${name}`)),
		);
		expect(layers.every(Number.isInteger)).toBe(true);
		expect(layers).toEqual(layers.toSorted((a, b) => a - b));
		expect(new Set(layers).size).toBe(layers.length);
	});

	it('is documented under its real names: the DESIGN.md frontmatter colours and the --color-* tokens are the same set', () => {
		const design = readFileSync(join(import.meta.dirname, '../../../../DESIGN.md'), 'utf8');
		const colours = /\ncolors:\n([\s\S]*?)\ntypography:/.exec(design)?.[1] ?? '';
		const names = [...colours.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]!);
		expect(names.length).toBeGreaterThan(30);
		expect(names.filter((name) => !declared.has(`--color-${name}`))).toEqual([]);
		const tokens = [...declared.keys()]
			.filter((key) => key.startsWith('--color-'))
			.map((key) => key.slice('--color-'.length));
		expect(tokens.filter((name) => !names.includes(name))).toEqual([]);
	});

	it('sets tabular numerals on the figure faces it declares (the Alerts count)', () => {
		const shell = readFileSync(join(import.meta.dirname, 'shell.css'), 'utf8');
		expect(shell).toMatch(/var\(--font-figure\)[\s\S]{0,80}font-variant-numeric: tabular-nums/);
	});

	// The contrast pairs above only matter if the marks the UI draws use those very tokens.
	it.each(['critical', 'warning', 'advisory', 'normal'] as const)(
		'draws the %s mark with the fill and on-fill tokens whose contrast is checked',
		(severity) => {
			const shell = parseCss(readFileSync(join(import.meta.dirname, 'shell.css'), 'utf8'));
			const used = new Map<string, string>();
			shell.walkRules(`.mark-${severity}`, (rule) => {
				rule.walkDecls((decl) => {
					used.set(decl.prop, decl.value);
				});
			});
			expect(used.get('background')).toBe(`var(--color-severity-${severity}-fill)`);
			expect(used.get('color')).toBe(`var(--color-severity-${severity}-on-fill)`);
			const checked = pairs.map(([foreground, background]) => `${foreground} on ${background}`);
			expect(checked).toContain(`--color-severity-${severity}-on-fill on --color-severity-${severity}-fill`);
		},
	);
});
