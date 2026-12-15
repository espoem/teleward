import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { getSession, signOut } from '~/auth';
import { createAppStore } from '~/store';
import { completeSignInWith, resetSession } from '~/test-support/sign-in';
import { Shell, type ShellProps } from './shell';
import { StationsPage } from './stations-page';

afterEach(() => {
	cleanup();
	resetSession();
	vi.unstubAllGlobals();
	document.documentElement.lang = '';
});

function renderShell(props: Partial<ShellProps> & Pick<ShellProps, 'role'>) {
	// No session, so the tile's saga stays idle: this file tests the shell, not the media path.
	const { store } = createAppStore();
	const Stub = createRoutesStub([
		{
			path: '/signed-in',
			Component: () => (
				<Provider store={store}>
					<LocaleProvider>
						<Shell email="user@teleward.local" alertCount={0} onSignOut={() => undefined} {...props}>
							<StationsPage />
						</Shell>
					</LocaleProvider>
				</Provider>
			),
		},
	]);
	return render(<Stub initialEntries={['/signed-in']} />);
}

const menuLabels = () =>
	within(screen.getByRole('navigation', { name: 'Main' }))
		.getAllByRole('listitem')
		.map((item) => (item.textContent ?? '').replace('not available yet', '').trim());

describe.each(['doctor', 'nurse'] as const)('the shell for a %s', (role) => {
	it('shows Stations, Alerts, Patients and Schedule in order, the user and the role', async () => {
		renderShell({ role });
		expect(await screen.findByRole('heading', { level: 1, name: 'Stations' })).toBeTruthy();
		expect(menuLabels()).toEqual(['Stations', 'Alerts', 'Patients', 'Schedule']);
		expect(screen.getByText('user@teleward.local')).toBeTruthy();
		expect(screen.getByText(`Role: ${role}`)).toBeTruthy();
	});

	it('marks the open page as current and links every entry to its page', async () => {
		renderShell({ role });
		const nav = within(await screen.findByRole('navigation', { name: 'Main' }));
		expect(nav.getByRole('link', { name: 'Stations' }).getAttribute('aria-current')).toBe('page');
		expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual([
			'Stations',
			'Alerts',
			'Patients',
			'Schedule',
		]);
		expect(nav.getByRole('link', { name: 'Schedule' }).getAttribute('href')).toBe('/signed-in/schedule');
		expect(nav.queryByRole('button')).toBeNull();
	});
});

describe('the Alerts count', () => {
	it('shows the number to everyone, with a text equivalent', async () => {
		renderShell({ role: 'nurse', alertCount: 2 });
		const alerts = within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('link', {
			name: /Alerts/,
		});
		expect(alerts.textContent).toContain('2');
		// The badge carries a triangle drawn by CSS plus the number and a text equivalent: not colour alone.
		expect(alerts.querySelector('.count')?.getAttribute('aria-hidden')).toBe('true');
		expect(within(alerts).getByText('2 active alerts')).toBeTruthy();
	});

	it('shows nothing at zero', async () => {
		renderShell({ role: 'nurse', alertCount: 0 });
		const alerts = within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('link', {
			name: /Alerts/,
		});
		expect(alerts.querySelector('.count')).toBeNull();
	});
});

describe.each(['owner', '', 'Doctor', 'doctor '])('the shell for the role %j', (role) => {
	it('fails closed: no menu, no Station page, only a notice and Sign out', async () => {
		renderShell({ role: role as ShellProps['role'] });
		expect(await screen.findByRole('heading', { level: 1, name: 'No access to the monitoring area' })).toBeTruthy();
		expect(screen.queryByRole('navigation')).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Stations' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
	});
});

describe('the role line for roles the app does not know', () => {
	it.each(['owner', '', 'Doctor', 'doctor ', 'constructor', '__proto__'])(
		'says "unknown role" for %j, never "undefined"',
		async (role) => {
			renderShell({ role: role as ShellProps['role'] });
			expect(await screen.findByText('Role: unknown role')).toBeTruthy();
			expect(document.body.textContent).not.toContain('undefined');
		},
	);
});

describe('the shell for a patient', () => {
	it('has no clinician menu, shows the page it was given, and keeps the role line sign-in e2e reads', async () => {
		renderShell({ role: 'patient' });
		expect(await screen.findByText('Role: patient')).toBeTruthy();
		expect(screen.queryByRole('navigation')).toBeNull();
		expect(screen.queryByRole('heading', { name: 'No access to the monitoring area' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
	});
});

describe('sign-out', () => {
	it('clears the in-memory session and leaves for the Cognito logout endpoint with the client and return address', async () => {
		await completeSignInWith({ 'cognito:groups': ['doctor'], email: 'doctor@teleward.local' });
		expect(getSession()?.role).toBe('doctor');
		const assign = vi.fn<(url: URL) => void>();
		vi.stubGlobal('location', { origin: 'http://localhost:5173', assign });
		renderShell({ role: 'doctor', onSignOut: signOut });
		fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
		expect(getSession()).toBeUndefined();
		expect(assign).toHaveBeenCalledOnce();
		const target = new URL(String(assign.mock.calls[0]![0]));
		expect(target.origin + target.pathname).toBe('http://localhost:4566/logout');
		expect(target.searchParams.get('client_id')).toBe('test-client');
		expect(target.searchParams.get('logout_uri')).toBe('http://localhost:5173/');
	});
});

describe('language', () => {
	it('switches the labels to Czech and sets the document language, in memory', async () => {
		renderShell({ role: 'nurse' });
		fireEvent.change(await screen.findByRole('combobox', { name: 'Language' }), { target: { value: 'cs' } });
		expect(await screen.findByRole('navigation', { name: 'Hlavní' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Odhlásit se' })).toBeTruthy();
		expect(screen.getByText('Role: sestra')).toBeTruthy();
		expect(document.documentElement.lang).toBe('cs');
		expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
	});
});

describe('the status key', () => {
	it('names every Alert severity, tile state and vital in text, so colour is never the only signal', async () => {
		renderShell({ role: 'doctor' });
		const key = within(await screen.findByRole('region', { name: 'Status key', hidden: true }));
		for (const label of [
			'Critical',
			'Warning',
			'Advisory',
			'Normal',
			'Live',
			'Reconnecting',
			'Offline',
			'Access denied',
			'HR',
			'SpO2',
			'BP',
			'RR',
			'Temp',
		]) {
			expect(key.getByText(label)).toBeTruthy();
		}
	});
});

describe('V1-B Critical-Alert Visibility Invariant and Slide-over Drawer', () => {
	it('keeps unacknowledged Critical alerts visible in the top strip when the drawer is closed and clears on acknowledge', async () => {
		const onAcknowledgeAlert = vi.fn<(id: string) => void>();
		const critical = {
			id: 'alert-crit-1',
			severity: 'critical' as const,
			code: 'SpO2',
			value: '88',
			unit: '%',
			createdAt: '2026-12-15T20:08:14Z',
			acknowledgedBy: null,
			acknowledgedAt: null,
		};
		const view = renderShell({ role: 'doctor', alertCount: 1, criticalAlerts: [critical], onAcknowledgeAlert });
		expect(screen.queryByRole('dialog')).toBeNull();
		const banner = await screen.findByRole('alert', { name: 'Active critical alerts' });
		expect(within(banner).getByText('Critical')).toBeTruthy();
		expect(within(banner).getByText('SpO2 88 %')).toBeTruthy();
		fireEvent.click(within(banner).getByRole('button', { name: /Acknowledge/ }));
		expect(onAcknowledgeAlert).toHaveBeenCalledWith('alert-crit-1');
		view.unmount();
		renderShell({ role: 'doctor', alertCount: 0, criticalAlerts: [], onAcknowledgeAlert });
		expect(await screen.findByRole('heading', { level: 1, name: 'Stations' })).toBeTruthy();
		expect(screen.queryByRole('alert', { name: 'Active critical alerts' })).toBeNull();
	});

	it('opens the slide-over drawer, closes it on Escape, and restores focus to the trigger button', async () => {
		renderShell({ role: 'nurse' });
		const trigger = await screen.findByRole('button', { name: 'Clinical & Queue drawer' });
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		fireEvent.click(trigger);
		expect(trigger.getAttribute('aria-expanded')).toBe('true');
		const dialog = screen.getByRole('dialog', { name: 'Clinical & WaitingRoom' });
		expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close drawer' }));
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(trigger.getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(trigger);
	});
});
