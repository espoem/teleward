import type { APIRequestContext, APIResponse } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { bookAndArrive } from '../support/scheduling.ts';

// The booking helper takes another Slot only when the api says this Slot is taken. Any other answer is a bug to see.
const answer = (status: number, body: unknown): APIResponse =>
	({
		status: () => status,
		json: async () => body,
		text: async () => JSON.stringify(body),
		ok: () => status < 300,
	}) as APIResponse;
const SLOT_TAKEN = {
	type: 'about:blank',
	title: 'Conflict',
	status: 409,
	errors: [{ field: 'start', code: 'slot-taken' }],
};

/** A request context that answers each POST in turn and counts them. */
function scripted(answers: APIResponse[]) {
	const seen: string[] = [];
	const request = {
		post: async (url: string) => {
			seen.push(url);
			return answers.shift() ?? answer(500, {});
		},
	} as unknown as APIRequestContext;
	return { request, seen };
}

test('takes another Slot after a slot-taken conflict', async () => {
	const id = '019b0f3c-3a2b-7c4d-8e5f-0123456789aa';
	const { request, seen } = scripted([answer(409, SLOT_TAKEN), answer(201, { id }), answer(204, {})]);
	expect(await bookAndArrive(request, 'token')).toBe(id);
	expect(seen).toHaveLength(3);
});

for (const [name, reply] of [
	['a 409 for another reason', answer(409, { type: 'about:blank', title: 'Conflict', status: 409, errors: [] })],
	[
		'a 409 that is not JSON',
		{ ...answer(409, {}), json: async () => Promise.reject(new Error('not json')) } as APIResponse,
	],
	['a 422', answer(422, {})],
	['a 500', answer(500, {})],
] as const) {
	test(`fails at once on ${name}`, async () => {
		const { request, seen } = scripted([reply, answer(201, { id: '019b0f3c-3a2b-7c4d-8e5f-0123456789aa' })]);
		await expect(bookAndArrive(request, 'token')).rejects.toThrow('booking answered');
		expect(seen).toHaveLength(1);
	});
}
