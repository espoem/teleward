import { useEffect, type RefObject } from 'react';

// Bridges the CSS `:user-invalid` state to the accessibility tree (modern-web-guidance: accessible-error-announcement).
// The visual error appears when `:user-invalid` matches; `aria-invalid` and the link from the field to its error text
// (`aria-describedby`) are set at the same moment, so a screen reader hears an error only once the user had a chance
// to see it, never on page load. A field starts at `aria-invalid="false"`: Firefox and Safari expose an empty required
// field as invalid from the start otherwise.

const FIELDS = 'input, select, textarea';

/** Lists the field's error text (the id in `data-error`) in `aria-describedby` only while it is shown. */
function linkError(field: HTMLElement, shown: boolean): void {
	const errorId = field.dataset['error'];
	if (!errorId) return;
	const ids = (field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((id) => id && id !== errorId);
	if (shown) ids.push(errorId);
	if (ids.length > 0) field.setAttribute('aria-describedby', ids.join(' '));
	else field.removeAttribute('aria-describedby');
}

/** Whether the visual error of this field is shown: `:user-invalid`, or a failed submit of the form. */
export function errorShown(field: Element): boolean {
	const attempted = field.closest('form')?.dataset['attempted'] === 'true';
	try {
		return field.matches(':user-invalid') || (attempted && field.matches(':invalid'));
	} catch {
		// A browser (or jsdom) without `:user-invalid`: only a failed submit shows errors.
		return attempted && !(field as HTMLInputElement).validity.valid;
	}
}

export function syncField(field: Element): void {
	if (!(field instanceof HTMLElement) || !field.matches(FIELDS)) return;
	const shown = errorShown(field);
	field.setAttribute('aria-invalid', String(shown));
	linkError(field, shown);
}

/**
 * Keeps `aria-invalid` and `aria-describedby` of every field of the form in step with what the page shows. It runs on
 * blur and on input (the events that move `:user-invalid`), on `invalid` (a failed submit) and after every render.
 * `onShown` receives the field whose error appeared when the user left it, for the page's polite live region.
 */
export function useUserInvalidAria(
	form: RefObject<HTMLFormElement | null>,
	onShown: (field: HTMLElement) => void,
	dependency: unknown,
): void {
	useEffect(() => {
		const element = form.current;
		if (!element) return;
		for (const field of element.querySelectorAll(FIELDS)) syncField(field);
		const onBlur = (event: Event) => {
			const field = event.target;
			if (!(field instanceof HTMLElement) || !field.matches(FIELDS)) return;
			const before = field.getAttribute('aria-invalid');
			syncField(field);
			if (before !== 'true' && field.getAttribute('aria-invalid') === 'true') onShown(field);
		};
		const onChange = (event: Event) => {
			if (event.target instanceof Element) syncField(event.target);
		};
		element.addEventListener('blur', onBlur, true);
		element.addEventListener('input', onChange);
		element.addEventListener('change', onChange);
		element.addEventListener('invalid', onChange, true);
		return () => {
			element.removeEventListener('blur', onBlur, true);
			element.removeEventListener('input', onChange);
			element.removeEventListener('change', onChange);
			element.removeEventListener('invalid', onChange, true);
		};
		// `dependency` re-syncs after React rendered new error text or a new attempt.
	}, [form, onShown, dependency]);
}
