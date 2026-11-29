import { cleanup, render, screen } from '@testing-library/react';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '~/i18n';
import Callback from './callback';
import Home from './home';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const withLanguages = (languages: string[]) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);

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
