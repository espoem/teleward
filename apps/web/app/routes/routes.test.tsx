import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import Callback from './callback';
import Home, { HomeEntry } from './home';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const withLanguages = (languages: string[]) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
const ProdHome = () => <HomeEntry showDevHints={false} />;
const DevHome = () => <HomeEntry showDevHints={true} />;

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

	it('hides local dev role hints in production mode and keeps web storage untouched', async () => {
		withLanguages(['en-US']);
		const setLocal = vi.spyOn(Storage.prototype, 'setItem');
		renderRoute('/', ProdHome);
		expect(await screen.findByRole('main')).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Browse public directory' }).getAttribute('href')).toBe('/en/directory');
		expect(screen.queryByRole('complementary', { name: 'Local development roles' })).toBeNull();
		expect(screen.queryByText(/doctor@teleward\.local/i)).toBeNull();
		fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'cs' } });
		expect(screen.getByRole('link', { name: 'Procházet veřejný adresář' }).getAttribute('href')).toBe('/cs/directory');
		expect(setLocal).not.toHaveBeenCalled();
	});

	it('shows local dev role emails without credentials when dev hints are enabled', async () => {
		withLanguages(['en-US']);
		renderRoute('/', DevHome);
		const aside = await screen.findByRole('complementary', { name: 'Local development roles' });
		expect(aside.textContent).toContain('doctor@teleward.local');
		expect(aside.textContent).toContain('patient@teleward.local');
		expect(aside.textContent).not.toMatch(/password|TelewardLocal/i);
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
