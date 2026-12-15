import { useLocale } from '~/i18n';

const SEVERITIES = {
	critical: 'severityCritical',
	warning: 'severityWarning',
	advisory: 'severityAdvisory',
	normal: 'severityNormal',
} as const;
const TILE_STATES = {
	live: 'stateLive',
	buffering: 'stateBuffering',
	reconnecting: 'stateReconnecting',
	offline: 'stateOffline',
	unauthorized: 'stateUnauthorized',
} as const;
const VITALS = {
	hr: 'vitalHr',
	spo2: 'vitalSpo2',
	bp: 'vitalBp',
	rr: 'vitalRr',
	temp: 'vitalTemp',
} as const;

export type Severity = keyof typeof SEVERITIES;
export type TileState = keyof typeof TILE_STATES;
export type Vital = keyof typeof VITALS;

/** An Alert severity: a coloured badge with a shape (triangle, diamond, square) and a text label. */
export function SeverityMark({ severity }: { severity: Severity }) {
	const { t } = useLocale();
	return <span className={`mark mark-severity mark-${severity}`}>{t[SEVERITIES[severity]]}</span>;
}

/** A tile state: a shape (dot, dashed ring, hatched square) and a text label. Buffering shares the reconnecting ring. */
export function TileStateMark({ state }: { state: TileState }) {
	const { t } = useLocale();
	return <span className={`mark mark-${state}`}>{t[TILE_STATES[state]]}</span>;
}

/** A vital series swatch. The colour is a marker only; the label is the vital's name. */
export function VitalMark({ vital }: { vital: Vital }) {
	const { t } = useLocale();
	return (
		<span className="mark mark-vital" style={{ '--vital': `var(--color-vital-${vital})` } as React.CSSProperties}>
			{t[VITALS[vital]]}
		</span>
	);
}

export const severities = Object.keys(SEVERITIES) as Severity[];
export const tileStates = Object.keys(TILE_STATES) as TileState[];
export const vitals = Object.keys(VITALS) as Vital[];
