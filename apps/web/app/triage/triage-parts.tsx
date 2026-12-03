import type { QuotaCode } from '@teleward/scheduling-protocol';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useLocale, type Messages } from '~/i18n';

/** What the panel can be told is wrong: a quota state of the api, or a run that stopped. */
export type TriageProblem = QuotaCode | 'failed' | 'stale';

const PROBLEM_TEXT = {
	minute: ['triageQuotaMinuteTitle', 'triageQuotaMinuteBody'],
	daily: ['triageQuotaDailyTitle', 'triageQuotaDailyBody'],
	provider: ['triageQuotaProviderTitle', 'triageQuotaProviderBody'],
	unavailable: ['triageUnavailableTitle', 'triageUnavailableBody'],
	off: ['triageOffTitle', 'triageOffBody'],
	failed: ['triageFailedTitle', 'triageFailedBody'],
	stale: ['triageStaleTitle', 'triageStaleBody'],
} as const satisfies Record<TriageProblem, readonly [keyof Messages, keyof Messages]>;

/**
 * Why the assistant gave no answer, as a shape and a title with a sentence under it. A used-up quota (ours per
 * minute, ours per day, or the free models') is the warning diamond; an assistant that is off or down is the hatched
 * square; a run that broke is the critical triangle. The word always says it too.
 */
export function TriageNotice({ problem }: { problem: TriageProblem }) {
	const { t } = useLocale();
	const [title, body] = PROBLEM_TEXT[problem];
	const exhausted = problem === 'minute' || problem === 'daily' || problem === 'provider' || problem === 'stale';
	const shape = exhausted
		? 'mark-severity mark-warning'
		: problem === 'failed'
			? 'mark-critical mark-severity'
			: 'mark-offline';
	return (
		<div role="alert" className="triage-notice" data-problem={problem}>
			<p className={`mark ${shape}`}>{t[title]}</p>
			<p>{t[body]}</p>
		</div>
	);
}

/** The assistant is working: the dashed ring of a state in progress, and the word. */
export function TriageWorking() {
	const { t } = useLocale();
	// The word is announced by the status region of the panel; this one is for the eyes.
	return (
		<span className="mark mark-reconnecting" aria-hidden="true">
			{t.triageWorking}
		</span>
	);
}

export interface ProposalProps {
	/** Makes the heading's id unique when two panels are open. */
	id: string;
	urgency: number;
	/** The urgency the Appointment has now. */
	current: number;
	/** The server vouched for this proposal. Without that the page offers no Apply: the server would refuse it. */
	signed: boolean;
	rationale: string;
	onApply: () => void;
	onDismiss: () => void;
	/** Where focus goes once the clinician has answered: the card disappears, and focus must not fall to the page. */
	returnFocusTo?: RefObject<HTMLElement | null>;
}

/** The sentence that says which way a proposal moves the patient: the words of both the card and its announcement. */
export function proposalDirection(t: Messages, urgency: number, current: number): string {
	if (urgency > current) return t.triageProposalLower;
	return urgency < current ? t.triageProposalHigher : t.triageProposalSame;
}

/**
 * The assistant's proposed urgency, next to the one in force. It is written only when the clinician presses Apply.
 * Urgency 1 is the most urgent, so a larger number is a downgrade: it gets the warning diamond, an assertive
 * announcement, and a checkbox that has to be ticked before Apply works, since a patient's words or an Observation can
 * talk the model into lowering a priority. The heading takes focus when the card appears.
 */
export function TriageProposal({
	id,
	urgency,
	current,
	signed,
	rationale,
	onApply,
	onDismiss,
	returnFocusTo,
}: ProposalProps) {
	const { t } = useLocale();
	const [confirmed, setConfirmed] = useState(false);
	const headingRef = useRef<HTMLHeadingElement>(null);
	useEffect(() => headingRef.current?.focus(), []);
	const downgrade = urgency > current;
	const heading = `triage-proposal-title-${id}`;
	const answer = (action: () => void) => () => {
		action();
		returnFocusTo?.current?.focus();
	};
	return (
		<section
			className="triage-proposal"
			aria-labelledby={heading}
			data-direction={downgrade ? 'lower' : urgency < current ? 'higher' : 'same'}
		>
			<h4 id={heading} ref={headingRef} tabIndex={-1}>
				{t.triageProposalTitle}
			</h4>
			<p className="triage-proposal-value" data-testid="triage-proposal-value">
				{t.triageProposalValue(urgency)}
			</p>
			<p data-testid="triage-proposal-current">{t.triageProposalCurrent(current)}</p>
			{downgrade ? (
				<p role="alert" className="mark mark-severity mark-warning" data-testid="triage-proposal-direction">
					{proposalDirection(t, urgency, current)}
				</p>
			) : (
				<p data-testid="triage-proposal-direction">{proposalDirection(t, urgency, current)}</p>
			)}
			<p>
				<span className="queue-label">{t.triageRationale}</span>
				<br />
				{rationale}
			</p>
			{signed ? null : <p role="alert">{t.triageProposalUnsigned}</p>}
			{signed && downgrade ? (
				<label className="triage-confirm">
					<input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />{' '}
					{t.triageDowngradeConfirm(current, urgency)}
				</label>
			) : null}
			<p className="triage-actions">
				{signed ? (
					<button
						type="button"
						className="btn btn-primary"
						disabled={downgrade && !confirmed}
						onClick={answer(onApply)}
					>
						{t.triageApply}
					</button>
				) : null}
				<button type="button" className="btn" onClick={answer(onDismiss)}>
					{t.triageDismiss}
				</button>
			</p>
		</section>
	);
}

/** One thing a server tool did, as the clinician reads it. */
export type DoneAction =
	| { id: string; kind: 'assign-waiting' }
	| { id: string; kind: 'assign-applied'; urgency: number }
	| { id: string; kind: 'assign-declined' }
	| { id: string; kind: 'assign-refused' }
	| { id: string; kind: 'observations' }
	| { id: string; kind: 'observations-refused' };

export function actionText(t: Messages, action: DoneAction): string {
	switch (action.kind) {
		case 'assign-waiting':
			return t.triageDidAssignWaiting;
		case 'assign-applied':
			return t.triageDidAssignApplied(action.urgency);
		case 'assign-declined':
			return t.triageDidAssignDeclined;
		case 'assign-refused':
			return t.triageDidAssignRefused;
		case 'observations':
			return t.triageDidObservations;
		case 'observations-refused':
			return t.triageDidObservationsRefused;
	}
}

/** The tool calls of the conversation, so a suggestion can be traced to what was read and written. */
export function TriageActions({ actions }: { actions: readonly DoneAction[] }) {
	const { t } = useLocale();
	if (actions.length === 0) return null;
	return (
		<section aria-labelledby="triage-did-title">
			<h4 id="triage-did-title">{t.triageDidTitle}</h4>
			<ul className="triage-did">
				{actions.map((action) => (
					<li key={action.id} data-kind={action.kind}>
						{actionText(t, action)}
					</li>
				))}
			</ul>
		</section>
	);
}
