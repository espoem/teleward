import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseCss } from 'postcss';
import { describe, expect, it } from 'vitest';

// "Tokens only": outside tokens.css, no stylesheet may hold a colour literal or a length/time literal.
// Media-query conditions are exempt: custom properties cannot be used in them.
const stylesheets = readdirSync(import.meta.dirname).filter((name) => name.endsWith('.css') && name !== 'tokens.css');
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i;
const SIZE = /(?<![\w-])-?\d*\.?\d+(?:px|rem|em|ch|ex|vw|vh|pt|ms)\b|(?<![\w.-])\d*\.?\d+s\b/i;

function literals(file: string) {
	const found: string[] = [];
	parseCss(readFileSync(join(import.meta.dirname, file), 'utf8')).walkDecls((decl) => {
		const withoutFunctions = decl.value.replace(/var\(--[\w-]+\)/g, '');
		if (COLOUR.test(withoutFunctions) || SIZE.test(withoutFunctions))
			found.push(
				`${decl.parent && 'selector' in decl.parent ? decl.parent.selector : ''} { ${decl.prop}: ${decl.value} }`,
			);
	});
	return found;
}

describe('shell stylesheets use tokens only', () => {
	it('finds the stylesheets', () => {
		expect(stylesheets).toEqual(['app.css', 'base.css', 'shell.css']);
	});

	it.each(stylesheets)('%s has no colour, length or duration literal', (file) => {
		expect(literals(file)).toEqual([]);
	});

	it('every var() reads a declared token', () => {
		const declared = new Set(
			[...readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8').matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]),
		);
		const used = new Set<string>();
		for (const file of stylesheets) {
			for (const match of readFileSync(join(import.meta.dirname, file), 'utf8').matchAll(/var\((--[\w-]+)/g))
				used.add(match[1]!);
		}
		// `--vital` is set inline by VitalMark; every other custom property must come from tokens.css.
		expect([...used].filter((name) => !declared.has(name) && name !== '--vital')).toEqual([]);
	});

	it('the detector would catch a literal (self-test)', () => {
		const sample = parseCss('a { color: #fff; margin: 4px; transition: color 120ms; border: 0 }');
		const values: string[] = [];
		sample.walkDecls((decl) => {
			values.push(decl.value);
		});
		expect(values.filter((value) => COLOUR.test(value) || SIZE.test(value))).toEqual(['#fff', '4px', 'color 120ms']);
	});
});
