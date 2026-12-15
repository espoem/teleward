import { Link, NavLink } from 'react-router';
import { LOCALES, useLocale, type Messages } from '~/i18n';
import type { Role } from '~/auth';
import type { AlertView } from '~/monitoring/monitoring-slice';
import { isClinician, menuFor } from './menu';
import { SeverityMark } from './status-mark';

export interface ShellProps {
	role: Role;
	email: string | undefined;
	/** Alerts nobody acknowledged yet, for the menu badge. */
	alertCount: number;
	/** Unacknowledged Critical alerts — always surfaced in the persistent top strip (V1-B invariant). */
	criticalAlerts?: readonly AlertView[];
	/** Direct 1-click acknowledgement handler for the persistent Critical alert strip. */
	onAcknowledgeAlert?: (id: string) => void;
	onSignOut: () => void;
	children: React.ReactNode;
}

const ROLE_LABEL = { doctor: 'roleDoctor', nurse: 'roleNurse', patient: 'rolePatient' } as const;

/** The role line text. Any value outside the three known roles reads "unknown role", never "undefined". */
function roleLine(t: Messages, role: string): string {
	return t.role(Object.hasOwn(ROLE_LABEL, role) ? t[ROLE_LABEL[role as Role]] : t.roleUnknown);
}

function Identity({ role, email, onSignOut }: Pick<ShellProps, 'role' | 'email' | 'onSignOut'>) {
	const { t } = useLocale();
	return (
		<>
			{email ? <p className="rail-user">{email}</p> : <p className="rail-user">{t.userUnknown}</p>}
			<p className="rail-role">{roleLine(t, role)}</p>
			<button type="button" className="btn" onClick={onSignOut}>
				{t.signOut}
			</button>
		</>
	);
}

function LanguageSwitch() {
	const { locale, setLocale, t } = useLocale();
	return (
		<label className="field">
			{t.language}
			<select value={locale} onChange={(event) => setLocale(LOCALES.find((l) => l === event.target.value) ?? 'en')}>
				{LOCALES.map((code) => (
					<option key={code} value={code}>
						{code.toUpperCase()}
					</option>
				))}
			</select>
		</label>
	);
}

/** What a signed-in user without a clinician role sees: no menu, no data, only the way out. */
function NoAccess({ role, email, onSignOut }: Pick<ShellProps, 'role' | 'email' | 'onSignOut'>) {
	const { t } = useLocale();
	return (
		<main className="notice">
			<h1>{t.noAccessTitle}</h1>
			<p>{t.noAccessBody}</p>
			<p className="notice-meta">{roleLine(t, role)}</p>
			{email ? <p className="notice-meta">{email}</p> : null}
			<LanguageSwitch />
			<button type="button" className="btn btn-primary" onClick={onSignOut}>
				{t.signOut}
			</button>
		</main>
	);
}

/**
 * The signed-in shell: graphite rail with the role-aware menu, the user and role, and sign-out around the page.
 * A patient gets the rail without a menu (the booking pages are their whole area); any other role outside doctor and
 * nurse gets the notice instead (fails closed, docs/adr/0003).
 */
export function Shell({
	role,
	email,
	alertCount,
	criticalAlerts = [],
	onAcknowledgeAlert,
	onSignOut,
	children,
}: ShellProps) {
	const { locale, t } = useLocale();
	if (!isClinician(role) && role !== 'patient') return <NoAccess role={role} email={email} onSignOut={onSignOut} />;
	const items = menuFor(role);
	const topCritical = isClinician(role) ? criticalAlerts[0] : undefined;
	const reading = topCritical
		? `${topCritical.code} ${topCritical.value}${topCritical.unit ? ` ${topCritical.unit}` : ''}`
		: '';
	const raisedAt = topCritical ? new Date(topCritical.createdAt).toLocaleTimeString(locale) : '';
	return (
		<div className="shell">
			<div className="rail">
				<p className="rail-brand">{t.appName}</p>
				{items.length > 0 ? (
					<nav aria-label={t.navLabel}>
						<ul className="rail-list">
							{items.map((item) => {
								const badge =
									item.id === 'alerts' && alertCount > 0 ? (
										<>
											<span className="count" aria-hidden="true">
												{alertCount}
											</span>
											<span className="sr-only">{t.alertCount(alertCount)}</span>
										</>
									) : null;
								return (
									<li key={item.id}>
										{item.to ? (
											<NavLink to={item.to} end className="nav-item">
												{t[item.label]}
												{badge}
											</NavLink>
										) : (
											<button type="button" aria-disabled="true" className="nav-item nav-item-unavailable">
												<span>
													{t[item.label]}
													<span className="nav-note">{t.navUnavailable}</span>
												</span>
												{badge}
											</button>
										)}
									</li>
								);
							})}
						</ul>
					</nav>
				) : null}
				<div className="rail-me">
					<LanguageSwitch />
					<Identity role={role} email={email} onSignOut={onSignOut} />
				</div>
			</div>
			<main className="page">
				{topCritical ? (
					<aside className="critical-strip" role="alert" aria-label={t.criticalBannerLabel}>
						<div className="critical-strip-main">
							<SeverityMark severity="critical" />
							<span className="critical-strip-reading">{reading}</span>
							<span className="alert-meta">{raisedAt}</span>
							{criticalAlerts.length > 1 ? (
								<span className="critical-strip-more">{t.criticalBannerMore(criticalAlerts.length - 1)}</span>
							) : null}
						</div>
						<div className="critical-strip-actions">
							{onAcknowledgeAlert ? (
								<button
									type="button"
									className="btn btn-primary"
									aria-label={t.acknowledgeLabel(reading)}
									onClick={() => onAcknowledgeAlert(topCritical.id)}
								>
									{t.acknowledge}
								</button>
							) : null}
							<Link to="/signed-in/alerts" className="btn entry-link">
								{t.criticalBannerViewAll}
							</Link>
						</div>
					</aside>
				) : null}
				{children}
			</main>
		</div>
	);
}
