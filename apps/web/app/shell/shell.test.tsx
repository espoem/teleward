import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import { signOut } from '~/auth';
import { Shell, type ShellProps } from './shell';
import { StationsPage } from './stations-page';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	document.documentElement.lang = '';
});

function renderShell(props: Partial<ShellProps> & Pick<ShellProps, 'role'>) {
	const Stub = createRoutesStub([
		{
			path: '/signed-in',
			Component: () => (
				<LocaleProvider>
					<Shell email="user@teleward.local" alertCount={0} onSignOut={() => undefined} {...props}>
						<StationsPage />
					</Shell>
				</LocaleProvider>
			),
		},
	]);
	return render(<Stub initialEntries={['/signed-in']} />);
}

const menuLabels = () =>
	within(screen.getByRole('navigation', { name: 'Main' }))
		.getAllByRole('link')
		.map((link) =>
			link.textContent
				?.replace(/\s*\(not available yet\)/, '')
				.replace(/\d+$/, '')
				.trim(),
		);

describe.each(['doctor', 'nurse'] as const)('the shell for a %s', (role) => {
	it('shows Stations, Alerts, Patients and Schedule in order, the user and the role', async () => {
		renderShell({ role });
		expect(await screen.findByRole('heading', { level: 1, name: 'Stations' })).toBeTruthy();
		expect(menuLabels()).toEqual(['Stations', 'Alerts', 'Patients', 'Schedule']);
		expect(screen.getByText('user@teleward.local')).toBeTruthy();
		expect(screen.getByText(`Role: ${role}`)).toBeTruthy();
	});

	it('marks the open page as current and the pages that do not exist yet as unavailable', async () => {
		renderShell({ role });
		const nav = within(await screen.findByRole('navigation', { name: 'Main' }));
		expect(nav.getByRole('link', { name: 'Stations' }).getAttribute('aria-current')).toBe('page');
		for (const name of [/Alerts/, /Patients/, /Schedule/]) {
			expect(nav.getByRole('link', { name }).getAttribute('aria-disabled')).toBe('true');
		}
	});
});

describe('the Alerts count', () => {
	it('shows the number to everyone, with a text equivalent', async () => {
		renderShell({ role: 'nurse', alertCount: 2 });
		const alerts = within(await screen.findByRole('navigation', { name: 'Main' })).getByRole('link', {
			name: /Alerts/,
		});
		expect(alerts.textContent).toContain('2');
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

describe.each(['patient', 'owner', '', 'Doctor', 'doctor '])('the shell for the role %j', (role) => {
	it('fails closed: no menu, no Station page, only a notice and Sign out', async () => {
		renderShell({ role: role as ShellProps['role'] });
		expect(await screen.findByRole('heading', { level: 1, name: 'No access to the monitoring area' })).toBeTruthy();
		expect(screen.queryByRole('navigation')).toBeNull();
		expect(screen.queryByRole('heading', { name: 'Stations' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
	});
});

describe('the patient notice', () => {
	it('keeps the role line, because sign-in e2e reads it', async () => {
		renderShell({ role: 'patient' });
		expect(await screen.findByText('Role: patient')).toBeTruthy();
	});
});

describe('sign-out', () => {
	it('goes through auth.ts: leaves for the Cognito logout endpoint with the client and the return address', async () => {
		const assign = vi.fn<(url: URL) => void>();
		vi.stubGlobal('location', { origin: 'http://localhost:5173', assign });
		renderShell({ role: 'doctor', onSignOut: signOut });
		fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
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
			'Live',
			'Reconnecting',
			'Offline',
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
