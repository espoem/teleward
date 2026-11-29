import * as z from 'zod/mini';
import { ProblemDetails } from './problem.js';

// The OpenAPI 3.1 document for everything the api serves. The ProblemDetails component is generated from the
// zod schema the error handlers validate against, so the contract and the code cannot drift.

const problemSchema = (() => {
	const { $schema: _draft, ...schema } = z.toJSONSchema(ProblemDetails, { io: 'output' });
	return schema;
})();

const problemResponse = (description: string) => ({
	description,
	content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/ProblemDetails' } } },
});

const outcomeResponse = (description: string) => ({
	description,
	content: { 'application/fhir+json': { schema: { $ref: '#/components/schemas/OperationOutcome' } } },
});

const bearer = [{ bearerAuth: [] }];

/** Every /fhir operation can answer these before it reaches its own logic. */
const gateResponses = {
	'401': outcomeResponse('No valid access token'),
	'403': outcomeResponse('Missing scope, or no Patient linked to the token'),
	'429': outcomeResponse('Rate limit exceeded'),
};

/** The three FHIR resources; every one has the same interactions. */
const FHIR_RESOURCES = ['Patient', 'Encounter', 'Observation'] as const;

function fhirPaths(): Record<string, unknown> {
	const paths: Record<string, unknown> = {
		'/fhir/metadata': {
			get: {
				summary: 'FHIR CapabilityStatement',
				security: bearer,
				responses: { '200': { description: 'CapabilityStatement' }, ...gateResponses },
			},
		},
	};
	const idParameter = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
	for (const type of FHIR_RESOURCES) {
		paths[`/fhir/${type}`] = {
			get: {
				summary: `Search ${type} resources (user/*.read or patient/*.read)`,
				security: bearer,
				parameters: [
					{ name: '_count', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
					{
						name: '_cursor',
						in: 'query',
						schema: { type: 'string' },
						description: 'Opaque; taken from the Bundle next link.',
					},
				],
				responses: {
					'200': { description: 'A searchset Bundle, newest first' },
					'400': outcomeResponse('Invalid search parameters'),
					...gateResponses,
				},
			},
			post: {
				summary: `Create a ${type} (user/*.write)`,
				security: bearer,
				requestBody: { required: true, content: { 'application/fhir+json': { schema: { type: 'object' } } } },
				responses: {
					'201': { description: 'Created; Location and ETag headers' },
					'400': outcomeResponse('Invalid resource, an id in the body, or an unknown reference'),
					...gateResponses,
				},
			},
		};
		paths[`/fhir/${type}/{id}`] = {
			get: {
				summary: `Read a ${type}`,
				security: bearer,
				parameters: [idParameter],
				responses: {
					'200': { description: 'The resource; ETag header' },
					'404': outcomeResponse('Not found'),
					...gateResponses,
				},
			},
			put: {
				summary: `Update a ${type} (user/*.write)`,
				security: bearer,
				parameters: [
					idParameter,
					{
						name: 'If-Match',
						in: 'header',
						required: true,
						schema: { type: 'string' },
						description: 'The ETag of the version replaced, a list of ETags or *.',
					},
				],
				requestBody: { required: true, content: { 'application/fhir+json': { schema: { type: 'object' } } } },
				responses: {
					'200': { description: 'Updated; new ETag header' },
					'400': outcomeResponse('Invalid resource or If-Match'),
					'404': outcomeResponse('Not found'),
					'412': outcomeResponse('If-Match does not match the current version'),
					'428': outcomeResponse('If-Match is required'),
					...gateResponses,
				},
			},
		};
	}
	return paths;
}

export function openApiDocument(): unknown {
	return {
		openapi: '3.1.0',
		info: { title: 'teleward api', version: '0.1.0' },
		paths: {
			'/health': {
				get: {
					summary: 'Liveness and database check',
					responses: { '200': { description: 'Service is healthy' }, '503': { description: 'Service is degraded' } },
				},
			},
			'/openapi.json': {
				get: { summary: 'This document', responses: { '200': { description: 'OpenAPI 3.1 document' } } },
			},
			'/graphql': {
				post: {
					summary: 'Relay connections for the dashboard lists (user/*.read or patient/*.read)',
					description:
						'Production accepts persisted operations only: send `extensions.persistedQuery` with the sha256Hash of a registered document. Introspection is off.',
					security: bearer,
					requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
					responses: {
						'200': { description: 'GraphQL response; errors travel in the body' },
						'401': problemResponse('No valid access token'),
						'403': problemResponse('Missing scope'),
						'429': problemResponse('Rate limit exceeded'),
					},
				},
			},
			...fhirPaths(),
		},
		components: {
			securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
			schemas: {
				ProblemDetails: problemSchema,
				OperationOutcome: {
					type: 'object',
					required: ['resourceType', 'issue'],
					properties: {
						resourceType: { const: 'OperationOutcome' },
						issue: { type: 'array', items: { type: 'object', required: ['severity', 'code'] } },
					},
				},
			},
		},
	};
}
