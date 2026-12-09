import type { Response } from 'express';
import { accessTokenOf } from './access-token.js';

describe('accessTokenOf', () => {
	it('throws for a route that is not behind requireScope, so it fails closed with a 500', () => {
		expect(() => accessTokenOf({ locals: {} } as unknown as Response)).toThrow('requireScope');
		expect(() => accessTokenOf({ locals: { accessToken: 'x' } } as unknown as Response)).toThrow('requireScope');
	});
});
