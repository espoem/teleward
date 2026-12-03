import { useChat } from '@tanstack/ai-react';
import {
	ProposalEvent,
	TRIAGE_CASE_PREFIX,
	TRIAGE_PROPOSAL_EVENT,
	type QuotaCode,
} from '@teleward/scheduling-protocol';
import { useMemo, useRef, useState } from 'react';
import * as z from 'zod/mini';
import { getSession } from '~/auth';
import { useLocale } from '~/i18n';
import { assignUrgencyTool, recentObservationsTool, ToolOutcome } from './tool-definition';
import { triageConnection, type TriageConnectionDeps } from './triage-connection';
import {
	actionText,
	proposalDirection,
	TriageActions,
	TriageNotice,
	TriageProposal,
	TriageWorking,
	type DoneAction,
	type TriageProblem,
} from './triage-parts';

const TOOLS = [assignUrgencyTool, recentObservationsTool] as const;

const MAX_QUESTION = 2000;

interface Part {
	type: string;
	id?: string;
	name?: string;
	state?: string;
	content?: string;
	toolCallId?: string;
	approval?: { approved?: boolean };
}

/** The tool calls of the conversation as the clinician reads them. A result that is not the expected shape is a refusal. */
function actionsOf(parts: readonly Part[]): DoneAction[] {
	const outcomes = new Map<string, ToolOutcome | null>();
	for (const part of parts) {
		if (part.type !== 'tool-result' || !part.toolCallId || typeof part.content !== 'string') continue;
		let value: unknown;
		try {
			value = JSON.parse(part.content);
		} catch {
			value = undefined;
		}
		const parsed = z.safeParse(ToolOutcome, value);
		outcomes.set(part.toolCallId, parsed.success ? parsed.data : null);
	}
	const actions: DoneAction[] = [];
	for (const part of parts) {
		if (part.type !== 'tool-call' || !part.id) continue;
		const outcome = outcomes.get(part.id);
		if (part.name === 'assignUrgency') {
			if (part.approval?.approved === false) actions.push({ id: part.id, kind: 'assign-declined' });
			else if (outcome === undefined) actions.push({ id: part.id, kind: 'assign-waiting' });
			else if (outcome?.status === 'applied' && outcome.urgency) {
				actions.push({ id: part.id, kind: 'assign-applied', urgency: outcome.urgency });
			} else actions.push({ id: part.id, kind: 'assign-refused' });
		} else if (part.name === 'recentObservations' && outcome !== undefined) {
			actions.push({ id: part.id, kind: outcome?.status === 'ok' ? 'observations' : 'observations-refused' });
		}
	}
	return actions;
}

export interface TriagePanelProps {
	appointmentId: string;
	patientName: string;
	/** The urgency the Appointment has now, so a proposal can be read against it. */
	currentUrgency: number;
	onClose: () => void;
	/** Tests inject the transport; production uses the page's own fetch and the signed-in token. */
	deps?: Partial<Pick<TriageConnectionDeps, 'fetchClient' | 'apiBase' | 'accessToken'>>;
}

/**
 * The triage assistant of one WaitingRoom entry. The answer streams into a polite live region; the assistant's proposed
 * urgency waits for the clinician's Apply (the server writes it only then), and the quota states of the api show as a
 * shape and words. The conversation lives in this component and ends with it: nothing is kept in storage.
 */
export function TriagePanel({ appointmentId, patientName, currentUrgency, onClose, deps }: TriagePanelProps) {
	const { t } = useLocale();
	const [quota, setQuota] = useState<QuotaCode | 'stale' | undefined>();
	const askRef = useRef<HTMLButtonElement>(null);
	const [question, setQuestion] = useState(t.triageDefaultQuestion);
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
	// The server signs each proposal and sends the token in a custom event; Apply sends the latest one back.
	const [signed, setSigned] = useState<ReadonlySet<string>>(new Set());
	const latestToken = useRef<string | undefined>(undefined);
	const connection = useMemo(
		() =>
			triageConnection(appointmentId, {
				apiBase: deps?.apiBase ?? '',
				accessToken: deps?.accessToken ?? (() => getSession()?.accessToken),
				onQuota: setQuota,
				proposalToken: () => latestToken.current,
				...(deps?.fetchClient ? { fetchClient: deps.fetchClient } : {}),
			}),
		[appointmentId, deps?.apiBase, deps?.accessToken, deps?.fetchClient],
	);
	const chat = useChat({
		connection,
		threadId: `triage-${appointmentId}`,
		tools: TOOLS,
		onCustomEvent: (name, data) => {
			if (name !== TRIAGE_PROPOSAL_EVENT) return;
			const event = z.safeParse(ProposalEvent, data);
			if (!event.success) return;
			latestToken.current = event.data.token;
			setSigned((seen) => new Set(seen).add(event.data.toolCallId));
		},
	});

	const turns = chat.messages.flatMap((message) => {
		if (message.role !== 'user' && message.role !== 'assistant') return [];
		const text = message.parts
			.filter((part) => part.type === 'text')
			.map((part) => (part as { content: string }).content)
			.join('');
		// The server's case message comes back in the stream; the clinician sees their own words only.
		return text === '' || text.startsWith(TRIAGE_CASE_PREFIX) ? [] : [{ id: message.id, role: message.role, text }];
	});
	const actions = actionsOf(chat.messages.flatMap((message) => message.parts as unknown as Part[]));
	const approval = (chat.interrupts as unknown as readonly ApprovalInterrupt[]).find(
		(interrupt) =>
			interrupt.kind === 'tool-approval' && interrupt.toolName === 'assignUrgency' && !dismissed.has(interrupt.id),
	);
	const proposed = approval ? ProposalArgs.safeParse(approval.originalArgs) : undefined;
	const problem: TriageProblem | undefined = quota ?? (chat.error ? 'failed' : undefined);
	const working = chat.isLoading;
	const lastAction = actions.at(-1);
	// What a screen reader is told, in a polite region that exists from the first render (a region added together with
	// its text is often not announced): that the assistant works, that a proposal waits, or what the last tool did.
	const status = working
		? t.triageWorking
		: approval && proposed?.success
			? t.triageAnnounceProposal(
					proposed.data.urgency,
					currentUrgency,
					proposalDirection(t, proposed.data.urgency, currentUrgency),
				)
			: lastAction
				? actionText(t, lastAction)
				: '';

	return (
		<section className="triage" aria-labelledby={`triage-title-${appointmentId}`}>
			<header className="triage-head">
				<h3 id={`triage-title-${appointmentId}`}>{t.triageTitle(patientName)}</h3>
				<button type="button" className="btn" onClick={onClose}>
					{t.triageClose}
				</button>
			</header>
			<p className="field-hint">{t.triageIntro}</p>
			<div role="status" aria-live="polite" className="sr-only" data-testid="triage-status">
				{status}
			</div>
			<div
				className="triage-log"
				aria-live="polite"
				aria-busy={working}
				aria-label={t.triageAnswerLabel}
				data-testid="triage-answer"
			>
				{turns.map((turn) => (
					<p key={turn.id} className={`triage-turn triage-${turn.role}`}>
						<span className="queue-label">{turn.role === 'user' ? t.triageYou : t.triageAssistant}</span>
						<br />
						{/* Model text is plain text: React escapes it, and it is never parsed as markup. */}
						<span className="triage-text">{turn.text}</span>
					</p>
				))}
			</div>
			{working ? <TriageWorking /> : null}
			{problem ? <TriageNotice problem={problem} /> : null}
			{approval && proposed?.success ? (
				<TriageProposal
					id={`${appointmentId}-${approval.toolCallId}`}
					urgency={proposed.data.urgency}
					current={currentUrgency}
					signed={signed.has(approval.toolCallId)}
					rationale={proposed.data.rationale}
					returnFocusTo={askRef}
					onApply={() => approval.resolveInterrupt(true)}
					onDismiss={() => {
						approval.resolveInterrupt(false);
						setDismissed((seen) => new Set(seen).add(approval.id));
					}}
				/>
			) : null}
			<TriageActions actions={actions} />
			<form
				className="form"
				onSubmit={(event) => {
					event.preventDefault();
					if (!working && question.trim() !== '') void chat.sendMessage(question.trim());
				}}
			>
				<div className="form-field">
					<label htmlFor={`triage-question-${appointmentId}`}>{t.triageQuestionLabel}</label>
					<textarea
						id={`triage-question-${appointmentId}`}
						value={question}
						maxLength={MAX_QUESTION}
						rows={2}
						onChange={(event) => setQuestion(event.target.value)}
					/>
				</div>
				<p className="triage-actions">
					<button type="submit" ref={askRef} className="btn btn-primary" aria-disabled={working}>
						{t.triageSend}
					</button>
					{working ? (
						<button type="button" className="btn" onClick={() => chat.stop()}>
							{t.triageStop}
						</button>
					) : null}
				</p>
			</form>
		</section>
	);
}

const ProposalArgs = z.object({
	urgency: z.int().check(z.minimum(1), z.maximum(5)),
	rationale: z.string().check(z.maxLength(500)),
});

interface ApprovalInterrupt {
	id: string;
	kind: string;
	toolName: string;
	toolCallId: string;
	originalArgs: unknown;
	resolveInterrupt(approved: boolean): void;
}
