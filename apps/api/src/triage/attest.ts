import type { StreamChunk } from '@tanstack/ai';
import * as z from 'zod/mini';
import { ASSIGN_URGENCY_TOOL, AssignUrgencyInput, TRIAGE_PROPOSAL_EVENT } from '@teleward/scheduling-protocol';
import type { ProposalSigner } from './proposal.js';

export interface AttestContext {
	signer: ProposalSigner;
	/** The Appointment of the conversation: a call for any other is not signed. */
	appointmentId: string;
	subject: string;
	/** The urgency the Appointment has now; the proposal is signed against it. */
	currentUrgency: number;
	model: string;
	now(): Date;
}

/**
 * Passes the model's stream through and, right after each well-formed `assignUrgency` call, adds a `triage-proposal`
 * event with the server's signature over it (ADR 0014). A call that does not parse, or names another Appointment, gets
 * none, so the page cannot offer it and the tool would refuse it anyway.
 */
export async function* attestProposals(
	stream: AsyncIterable<StreamChunk>,
	context: AttestContext,
): AsyncGenerator<StreamChunk, void, undefined> {
	const names = new Map<string, string>();
	for await (const chunk of stream) {
		yield chunk;
		const { toolCallId, toolCallName, input } = chunk as {
			toolCallId?: string;
			toolCallName?: string;
			input?: unknown;
		};
		if (chunk.type === 'TOOL_CALL_START' && toolCallId && toolCallName) names.set(toolCallId, toolCallName);
		if (chunk.type !== 'TOOL_CALL_END' || !toolCallId || names.get(toolCallId) !== ASSIGN_URGENCY_TOOL) continue;
		const call = z.safeParse(AssignUrgencyInput, input);
		if (!call.success || call.data.appointmentId.toLowerCase() !== context.appointmentId) continue;
		const token = await context.signer.issue(
			{
				appointmentId: context.appointmentId,
				urgency: call.data.urgency,
				current: context.currentUrgency,
				rationale: call.data.rationale,
				subject: context.subject,
				model: context.model,
			},
			context.now(),
		);
		yield {
			type: 'CUSTOM',
			name: TRIAGE_PROPOSAL_EVENT,
			value: { toolCallId, token },
			timestamp: Date.now(),
		} as StreamChunk;
	}
}
