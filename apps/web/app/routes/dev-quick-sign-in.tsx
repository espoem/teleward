import { signIn } from '~/auth';
import { useLocale } from '~/i18n';

const DEV_PRESETS = [
	{ roleKey: 'roleDoctor', email: 'doctor@teleward.local' },
	{ roleKey: 'roleNurse', email: 'nurse@teleward.local' },
	{ roleKey: 'rolePatient', email: 'patient@teleward.local' },
] as const;

/**
 * Visually separated local-dev quick sign-in panel. Referenced only behind `import.meta.env.DEV` in `home.tsx`
 * so Vite/Rollup dead-code-eliminates this module and all dev role emails from production client bundles.
 */
export function DevQuickSignIn() {
	const { t } = useLocale();
	return (
		<aside className="entry-dev" data-dev-quick-signin="" aria-label={t.homeDevTitle}>
			<header className="entry-dev-head">
				<h2>{t.homeDevTitle}</h2>
				<span className="mark mark-advisory">{t.homeDevBadge}</span>
			</header>
			<p className="entry-dev-note">{t.homeDevNote}</p>
			<div className="entry-dev-actions">
				{DEV_PRESETS.map((preset) => {
					const roleLabel = t[preset.roleKey];
					return (
						<button
							key={preset.email}
							type="button"
							className="btn"
							onClick={() => void signIn({ loginHint: preset.email })}
						>
							{t.homeDevSignInAs(roleLabel)}
						</button>
					);
				})}
			</div>
		</aside>
	);
}
