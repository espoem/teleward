import * as z from 'zod/mini';
import { openApiDocument } from './openapi.js';
import { problem, ProblemDetails } from './problem.js';

type Document = {
	openapi: string;
	paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, unknown> }> }>>;
	components: { schemas: { ProblemDetails: { required: string[]; properties: Record<string, unknown> } } };
};
const document = openApiDocument() as Document;

describe('openApiDocument', () => {
	it('is OpenAPI 3.1 and describes every surface', () => {
		expect(document.openapi).toBe('3.1.0');
		expect(Object.keys(document.paths)).toEqual(
			expect.arrayContaining([
				'/health',
				'/openapi.json',
				'/graphql',
				'/fhir/metadata',
				'/fhir/Patient',
				'/fhir/Encounter/{id}',
				'/fhir/Observation',
				'/fhir/Appointment',
				'/appointments',
				'/appointments/{id}/waiting-room/events',
				'/stations/{stationId}/waiting-room/call-next',
			]),
		);
	});

	it('generates ProblemDetails from the zod schema the handlers validate against', () => {
		const { ProblemDetails: generated } = document.components.schemas;
		expect(generated).toMatchObject({ type: 'object', properties: { type: { const: 'about:blank' } } });
		expect(generated.required).toEqual(['type', 'title', 'status']);
	});

	it('advertises application/problem+json for REST errors and application/fhir+json under /fhir', () => {
		expect(document.paths['/graphql']!['post']!.responses['401']!.content).toHaveProperty('application/problem+json');
		expect(document.paths['/fhir/Patient']!['get']!.responses['401']!.content).toHaveProperty('application/fhir+json');
		expect(document.paths['/fhir/Patient/{id}']!['put']!.responses['428']).toBeDefined();
		for (const operation of [
			document.paths['/fhir/metadata']!['get']!,
			document.paths['/fhir/Patient']!['get']!,
			document.paths['/fhir/Patient']!['post']!,
			document.paths['/fhir/Encounter/{id}']!['get']!,
			document.paths['/fhir/Observation/{id}']!['put']!,
		]) {
			expect(Object.keys(operation.responses)).toEqual(expect.arrayContaining(['401', '403', '429']));
		}
		expect(document.paths['/fhir/Patient/{id}']!['put']!.responses['412']).toBeDefined();
		expect(document.paths['/appointments']!['post']!.responses['409']!.content).toHaveProperty(
			'application/problem+json',
		);
		expect(document.paths['/fhir/Appointment']!['post']!.responses['409']!.content).toHaveProperty(
			'application/fhir+json',
		);
	});

	it('describes a problem the same way the error handlers build one', () => {
		expect(z.safeParse(ProblemDetails, problem(404)).success).toBe(true);
	});
});
