import { buildSchema, parse, validate } from 'graphql';
import { complexityLimit } from './graphql-limits.js';

const schema = buildSchema(`
	type Node { id: ID!  child: Node }
	type Query { node: Node }
`);

const errorsFor = (query: string, limits = { maxDepth: 4, maxFields: 10 }) =>
	validate(schema, parse(query), [complexityLimit(limits)]).map((error) => error.message);

describe('complexityLimit', () => {
	it('passes an operation within both limits', () => {
		expect(errorsFor('{ node { child { id } } }')).toEqual([]);
	});

	it('rejects an operation nested too deeply', () => {
		expect(errorsFor('{ node { child { child { child { id } } } } }')).toEqual([
			'The operation is nested deeper than 4 levels.',
		]);
	});

	it('counts depth through inline fragments and named fragments', () => {
		const deep = '{ node { child { child { child { id } } } } }';
		expect(errorsFor(`{ ... on Query { node { child { child { child { id } } } } } }`)).toHaveLength(1);
		expect(errorsFor('{ ...F } fragment F on Query { node { child { child { child { id } } } } }')).toHaveLength(1);
		expect(deep).toBeTruthy();
	});

	it('rejects an operation that selects too many fields, aliases included', () => {
		const aliases = Array.from({ length: 12 }, (_value, index) => `a${index}: node { id }`).join(' ');
		expect(errorsFor(`{ ${aliases} }`)).toEqual(['The operation selects more than 10 fields.']);
	});

	it('stays fast on a fragment chain that doubles at every level', () => {
		const levels = 40;
		const fragments = Array.from(
			{ length: levels },
			(_value, index) => `fragment F${index} on Node { ...F${index + 1} ...F${index + 1} }`,
		).join('\n');
		const query = `{ node { ...F0 } } ${fragments} fragment F${levels} on Node { id }`;
		const started = performance.now();
		validate(schema, parse(query), [complexityLimit({ maxDepth: 6, maxFields: 60 })]);
		expect(performance.now() - started).toBeLessThan(200);
	});

	it('does not loop on a fragment cycle (another rule reports it)', () => {
		const query = '{ node { ...A } } fragment A on Node { child { ...B } } fragment B on Node { child { ...A } }';
		expect(() => validate(schema, parse(query), [complexityLimit({ maxDepth: 6, maxFields: 60 })])).not.toThrow();
	});
});
