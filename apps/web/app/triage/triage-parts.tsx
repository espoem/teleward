import type { QuotaCode } from '@teleward/scheduling-protocol';
import { useLocale, type Messages } from '~/i18n';

/** What the panel can be told is wrong: a quota state of the api, or a run that stopped. */
export type TriageProblem = QuotaCode | 'failed';

const PROBLEM_TEXT = {
	minute: ['triageQuotaMinuteTitle', 'triageQuotaMinuteBody'],
	daily: ['triageQuotaDailyTitle', 'triageQuotaDailyBody'],
	provider: ['triageQuotaProviderTitle', 'triageQuotaProviderBody'],
	unavailable: ['triageUnavailableTitle', 'triageUnavailableBody'],
	off: ['triageOffTitle', 'triageOffBody'],
	failed: ['triageFailedTitle', 'triageFailedBody'],
} as const satisfies Record<TriageProblem, readonly [keyof Messages, keyof Messages]>;

/**
 * Why the assistant gave no answer, as a shape and a title with a sentence under it. A used-up quota (ours per
 * minute, ours per day, or the free models') is the warning diamond; an assistant that is off or down is the hatched
 * square; a run that broke is the critical triangle. The word always says it too.
 */
export function TriageNotice({ problem }: { problem: TriageProblem }) {
	const { t } = useLocale();
	const [title, body] = PROBLEM_TEXT[problem];
	const exhausted = problem === 'minute' || problem === 'daily' || problem === 'provider';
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
	return <span className="mark mark-reconnecting">{t.triageWorking}</span>;
}

export interface ProposalProps {
	urgency: number;
	rationale: string;
	onApply: () => void;
	onDismiss: () => void;
}

/** The assistant's proposed urgency. It is written only when the clinician presses Apply. */
export function TriageProposal({ urgency, rationale, onApply, onDismiss }: ProposalProps) {
	const { t } = useLocale();
	return (
		<section className="triage-proposal" aria-labelledby="triage-proposal-title">
			<h4 id="triage-proposal-title">{t.triageProposalTitle}</h4>
			<p className="triage-proposal-value" data-testid="triage-proposal-value">
				{t.triageProposalValue(urgency)}
			</p>
			<p>
				<span className="queue-label">{t.triageRationale}</span>
				<br />
				{rationale}
			</p>
			<p className="triage-actions">
				<button type="button" className="btn btn-primary" onClick={onApply}>
					{t.triageApply}
				</button>
				<button type="button" className="btn" onClick={onDismiss}>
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

function actionText(t: Messages, action: DoneAction): string {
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
