import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as auth from '~/auth';
import { LocaleProvider } from '~/i18n';
import Callback from './callback';
import { DevQuickSignIn } from './dev-quick-sign-in';
import Home, { HomeEntry } from './home';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const withLanguages = (languages: string[]) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
const ProdHome = () => <HomeEntry />;
const DevHome = () => <HomeEntry devPanel={<DevQuickSignIn />} />;

function renderRoute(path: string, Component: React.ComponentType, loader?: () => unknown) {
	const Stub = createRoutesStub([
		{
			path,
			Component: () => (
				<LocaleProvider>
					<Component />
				</LocaleProvider>
			),
			loader: loader as never,
		},
	]);
	return render(<Stub initialEntries={[path]} />);
}

describe('the sign-in page', () => {
	it('is English by default', async () => {
		withLanguages(['en-US']);
		renderRoute('/', Home);
		expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
		expect(screen.getByText('Sign in to continue.')).toBeTruthy();
	});

	it('follows a Czech browser: its strings come from the i18n module', async () => {
		withLanguages(['cs-CZ']);
		renderRoute('/', Home);
		expect(await screen.findByRole('button', { name: 'Přihlásit se' })).toBeTruthy();
		expect(screen.getByText('Pro pokračování se přihlaste.')).toBeTruthy();
	});

	it('omits local dev quick sign-in in production mode and switches EN/CS without web storage', async () => {
		withLanguages(['en-US']);
		const setLocal = vi.spyOn(Storage.prototype, 'setItem');
		renderRoute('/', ProdHome);
		expect(await screen.findByRole('main')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Browse public directory' }).getAttribute('href')).toBe('/en/directory');
		expect(screen.queryByRole('complementary', { name: 'Local dev quick sign-in' })).toBeNull();
		expect(document.querySelector('[data-dev-quick-signin]')).toBeNull();
		fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'cs' } });
		expect(screen.getByRole('link', { name: 'Procházet veřejný adresář' }).getAttribute('href')).toBe('/cs/directory');
		expect(screen.getByRole('button', { name: 'Přihlásit se' })).toBeTruthy();
		expect(setLocal).not.toHaveBeenCalled();
	});

	it('renders the separated dev quick sign-in panel with PKCE login_hint buttons and zero credentials', async () => {
		withLanguages(['en-US']);
		const signInSpy = vi.spyOn(auth, 'signIn').mockResolvedValue();
		renderRoute('/', DevHome);
		const aside = await screen.findByRole('complementary', { name: 'Local dev quick sign-in' });
		expect(aside.hasAttribute('data-dev-quick-signin')).toBe(true);
		expect(aside.textContent).not.toMatch(/password|TelewardLocal/i);
		fireEvent.click(screen.getByRole('button', { name: 'Sign in as doctor' }));
		expect(signInSpy).toHaveBeenCalledWith({ loginHint: 'doctor@teleward.local' });
		fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'cs' } });
		expect(screen.getByRole('button', { name: 'Přihlásit jako pacient' })).toBeTruthy();
	});
});

describe('the sign-in failure page', () => {
	it.each([
		['en-US', 'Sign-in failed', 'Sign-in could not be completed. Start again.', 'Back to the start'],
		['cs-CZ', 'Přihlášení se nezdařilo', 'Přihlášení nelze dokončit. Začněte znovu.', 'Zpět na začátek'],
	])('speaks %s with a fixed message', async (language, title, body, back) => {
		withLanguages([language]);
		renderRoute('/auth/callback', Callback, () => ({ failed: true }));
		expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
		expect(screen.getByRole('alert').textContent).toBe(body);
		expect(screen.getByRole('link', { name: back })).toBeTruthy();
	});
});
