import { toolDefinition, type JSONSchema } from '@tanstack/ai';
import {
	ASSIGN_URGENCY_TOOL,
	AssignUrgencyInput,
	RECENT_OBSERVATIONS_TOOL,
	RecentObservationsInput,
	toolJsonSchema,
} from '@teleward/scheduling-protocol';
import * as z from 'zod/mini';

/**
 * The tools as the dashboard knows them: only names and inputs, because the server runs them. Declaring
 * `assignUrgency` with `needsApproval` is what makes TanStack AI hand its pause to the page as a typed approval.
 */
export const assignUrgencyTool = toolDefinition({
	name: ASSIGN_URGENCY_TOOL,
	description: 'Propose the triage urgency of the Appointment in focus.',
	inputSchema: toolJsonSchema(AssignUrgencyInput) as JSONSchema,
	needsApproval: true,
});

export const recentObservationsTool = toolDefinition({
	name: RECENT_OBSERVATIONS_TOOL,
	description: 'Read the most recent Observations of the Patient in focus.',
	inputSchema: toolJsonSchema(RecentObservationsInput) as JSONSchema,
});

/** What a server tool answered, read defensively: the stream is data, and anything unexpected shows as a refusal. */
export const ToolOutcome = z.object({
	status: z.enum(['applied', 'refused', 'ok']),
	urgency: z.optional(z.int().check(z.minimum(1), z.maximum(5))),
});
export type ToolOutcome = z.infer<typeof ToolOutcome>;
