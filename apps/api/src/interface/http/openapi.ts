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

/** The FHIR resources; every one has the same interactions. */
const FHIR_RESOURCES = ['Patient', 'Encounter', 'Observation', 'Appointment'] as const;

const schedulingResponses = {
	'401': problemResponse('No valid access token'),
	'403': problemResponse('Missing scope, or the token is not linked to a Patient or a Station'),
	'429': problemResponse('Rate limit exceeded'),
};

const appointmentIdParameter = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const stationIdParameter = { name: 'stationId', in: 'path', required: true, schema: { type: 'string' } };
const lastEventId = {
	name: 'Last-Event-ID',
	in: 'header',
	schema: { type: 'string' },
	description: 'The sequence number of the last event received; the stream replays what came after it.',
};
const eventStream = {
	description: 'A text/event-stream',
	content: { 'text/event-stream': { schema: { type: 'string' } } },
};

/** Booking, the patient WaitingRoom, the clinician WaitingRoom and call next (RFC 9457 errors). */
function schedulingPaths(): Record<string, unknown> {
	return {
		'/appointments': {
			post: {
				summary: 'Book a Slot for the patient of the token (patient/Appointment.*)',
				security: bearer,
				requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
				responses: {
					'201': { description: 'Booked; Location of the FHIR Appointment' },
					'400': problemResponse('Invalid request; `errors` names the failing fields, never their values'),
					'409': problemResponse('The Slot is already taken'),
					...schedulingResponses,
				},
			},
		},
		'/appointments/{id}/waiting-room': {
			post: {
				summary: 'Arrive and join the WaitingRoom of the Station (patient/Appointment.*, own Appointment)',
				security: bearer,
				parameters: [appointmentIdParameter],
				responses: {
					'200': { description: 'The patient is waiting; their position' },
					'404': problemResponse("Not found, or not the caller's Appointment"),
					'409': problemResponse('The Appointment cannot move to arrived, or the WaitingRoom is full'),
					...schedulingResponses,
				},
			},
			get: {
				summary: 'Where the patient stands now (patient/Appointment.*, own Appointment)',
				security: bearer,
				parameters: [appointmentIdParameter],
				responses: {
					'200': { description: 'Snapshot with `seq` to resume the stream from' },
					'404': problemResponse('Not found'),
					...schedulingResponses,
				},
			},
		},
		'/appointments/{id}/waiting-room/events': {
			get: {
				summary: 'Live position of the patient as Server-Sent Events: position, called, left',
				security: bearer,
				parameters: [appointmentIdParameter, lastEventId],
				responses: {
					'200': eventStream,
					'400': problemResponse('Last-Event-ID is not a sequence number this api sent'),
					'404': problemResponse('Not found'),
					'503': problemResponse('Too many open streams; Retry-After says when to retry'),
					...schedulingResponses,
				},
			},
		},
		'/stations/{stationId}/waiting-room': {
			get: {
				summary: "The Station's queue in calling order (user/Appointment.*, own Station)",
				security: bearer,
				parameters: [stationIdParameter],
				responses: {
					'200': { description: 'Snapshot with `seq` to resume the stream from' },
					'404': problemResponse('Not found'),
					...schedulingResponses,
				},
			},
		},
		'/stations/{stationId}/waiting-room/events': {
			get: {
				summary: "The Station's queue as Server-Sent Events: queue, called, left",
				security: bearer,
				parameters: [stationIdParameter, lastEventId],
				responses: {
					'200': eventStream,
					'400': problemResponse('Last-Event-ID is not a sequence number this api sent'),
					'404': problemResponse('Not found'),
					'503': problemResponse('Too many open streams; Retry-After says when to retry'),
					...schedulingResponses,
				},
			},
		},
		'/stations/{stationId}/consultations': {
			get: {
				summary:
					"The Station's consultations in progress, one patient webcam tile each (user/Appointment.*, own Station)",
				security: bearer,
				parameters: [stationIdParameter],
				responses: {
					'200': { description: 'The in-progress Encounters of the Station, oldest first' },
					'404': problemResponse('Not found'),
					...schedulingResponses,
				},
			},
		},
		'/consultations/{encounterId}/media-access': {
			get: {
				summary:
					'May the caller use this consultation webcam Stream, and as what: patient uploads, clinician of the Station watches (patient/Appointment.* or user/Appointment.*)',
				security: bearer,
				parameters: [{ name: 'encounterId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
				responses: {
					'200': { description: 'The role the caller has for this in-progress Encounter' },
					'404': problemResponse("No such consultation, not in progress, or not the caller's"),
					...schedulingResponses,
				},
			},
		},
		'/stations/{stationId}/waiting-room/call-next': {
			post: {
				summary:
					'Call the next patient: fulfils their Appointment and opens an Encounter (user/Appointment.*, own Station)',
				security: bearer,
				parameters: [stationIdParameter],
				responses: {
					'200': { description: 'The patient called and the Encounter opened' },
					'204': { description: 'Nobody is waiting' },
					'404': problemResponse('Not found'),
					...schedulingResponses,
				},
			},
		},
	};
}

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
		const searchParameters =
			type === 'Appointment'
				? [
						{ name: 'patient', in: 'query', schema: { type: 'string' }, description: 'Patient/<id> or <id>.' },
						{
							name: 'date',
							in: 'query',
							schema: { type: 'string' },
							description: 'Start of the Slot: eq, gt, lt, ge or le and a date or dateTime; at most two.',
						},
						{
							name: 'status',
							in: 'query',
							schema: { type: 'string' },
							description: 'proposed, booked, arrived, fulfilled, cancelled or noshow; a comma separates alternatives.',
						},
					]
				: [];
		paths[`/fhir/${type}`] = {
			get: {
				summary: `Search ${type} resources (user/*.read or patient/*.read)`,
				security: bearer,
				parameters: [
					...searchParameters,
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
					...(type === 'Appointment' ? { '409': outcomeResponse('The Slot is already taken') } : {}),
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
			...schedulingPaths(),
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
