// Lighthouse CI budgets (docs/adr/0013). LHCI runs each URL three times and judges the median run, so one slow
// run on a shared CI machine does not fail a pull request. A breach of any assertion exits non-zero.
//
// `LHCI_LCP_MS` and the other LHCI_* variables lower a budget for the "does the gate fail" check in
// docs/runbooks/local.md; CI never sets them.
const budget = (name, fallback) => {
	const raw = process.env[name];
	if (raw === undefined) return fallback;
	const value = Number(raw);
	if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
	return value;
};

const median = (maxNumericValue) => ['error', { maxNumericValue, aggregationMethod: 'median' }];
const origin = 'http://localhost:4173';
// The id the seed (lighthouse/seed-directory.sql) gives the one provider of the detail page.
const providerId = '11111111-1111-4111-8111-111111111111';

module.exports = {
	ci: {
		collect: {
			// Two stages: the production build of the web app serves the signed-out shell and the public Directory.
			startServerCommand: 'bash lighthouse/serve.sh',
			startServerReadyPattern: 'lighthouse stack ready',
			startServerReadyTimeout: 60000,
			url: [`${origin}/`, `${origin}/en/directory`, `${origin}/cs/directory`, `${origin}/en/directory/${providerId}`],
			numberOfRuns: 3,
			settings: {
				// Only performance: the budgets are about speed, not accessibility or SEO scores.
				onlyCategories: ['performance'],
				// Desktop: the signed-in app is a clinician's workstation tool. The default mobile profile (4x CPU
				// slowdown, slow 4G) puts the signed-out shell's LCP at about 3 s on this app's hydration cost.
				preset: 'desktop',
			},
		},
		assert: {
			// The numbers are the measured median (desktop preset, CI-like laptop run, 2026-12-03) plus a margin for a
			// shared runner, not the web.dev "good" limits: they must catch a regression long before 2.5 s.
			// Signed-out shell `/`: LCP 624-646 ms, CLS 0.0028, TBT 0 ms. Directory pages: LCP 208-218 ms, CLS 0.0011 and
			// 0.0001, TBT 0 ms. See docs/adr/0013 for the table and the reason no signed-in page is measured.
			assertMatrix: [
				{
					matchingUrlPattern: `^${origin}/$`,
					assertions: {
						'largest-contentful-paint': median(budget('LHCI_LCP_MS', 1500)),
						'cumulative-layout-shift': median(budget('LHCI_CLS', 0.02)),
						// Lighthouse measures in the lab, where no user interacts, so it cannot measure INP. Total Blocking
						// Time is the lab proxy: main-thread work that would delay an interaction (docs/adr/0013).
						'total-blocking-time': median(budget('LHCI_TBT_MS', 100)),
					},
				},
				{
					matchingUrlPattern: `^${origin}/(en|cs)/directory`,
					assertions: {
						'largest-contentful-paint': median(budget('LHCI_LCP_MS', 800)),
						'cumulative-layout-shift': median(budget('LHCI_CLS', 0.02)),
						'total-blocking-time': median(budget('LHCI_TBT_MS', 100)),
					},
				},
			],
		},
		upload: { target: 'filesystem', outputDir: '.lighthouseci' },
	},
};
