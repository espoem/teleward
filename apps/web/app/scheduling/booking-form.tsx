import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useForm, type FieldErrors, type Resolver } from 'react-hook-form';
import { useDispatch, useSelector } from 'react-redux';
import {
	bookAppointmentRequest,
	FIELD_ERROR_CODES,
	type BookAppointmentRequest,
	type FieldError,
	type FieldErrorCode,
} from '@teleward/scheduling-protocol';
import { useLocale, type Messages } from '~/i18n';
import type { RootState } from '~/store';
import { DEMO_STATION_ID } from '~/stream/beds';
import { bookingDismissed, bookRequested, type BookingFailure } from './scheduling-slice';
import { slotOptionsOfDay } from './slot-options';
import { useUserInvalidAria } from './user-invalid';

/**
 * What the form holds: the local day the patient picks, and the Slot start as the UTC instant of the option picked from
 * that day's list (the form offers only valid Slots, so no local time is parsed). The day only filters the list: it
 * is state of the page, not a field of the request.
 */
interface FormValues {
	stationId: string;
	start: string;
	reason: string;
}

const STATIONS = [DEMO_STATION_ID] as const;

const ERROR_TEXT = {
	required: 'errRequired',
	'too-short': 'errTooShort',
	'too-long': 'errTooLong',
	invalid: 'errInvalid',
	'not-a-slot': 'errNotASlot',
	'in-the-past': 'errInThePast',
	'too-far-ahead': 'errTooFarAhead',
	'slot-taken': 'errSlotTaken',
} as const satisfies Record<FieldErrorCode, keyof Messages>;

const FAILURE_TEXT = {
	'slot-taken': 'bookFailedSlotTaken',
	rejected: 'bookFailedRejected',
	unavailable: 'bookFailedUnavailable',
} as const satisfies Record<BookingFailure, keyof Messages>;

const FORM_FIELDS: readonly string[] = ['stationId', 'start', 'reason'];
const NO_FIELD_ERRORS: readonly FieldError[] = [];

const isCode = (message: string | undefined): message is FieldErrorCode =>
	(FIELD_ERROR_CODES as readonly string[]).includes(message ?? '');

/**
 * The shared zod/mini schema as an RHF resolver. The start already is the UTC instant of a listed Slot, so the
 * schema sees the request as it will be sent. Each schema failure carries the code of its rule as the message, which the page words in its
 * own language. The native validity of every field follows the result (`setCustomValidity`), so the browser's
 * `:user-invalid` styles the same errors the schema reports.
 */
function resolverFor(now: () => Date): Resolver<FormValues, unknown, BookAppointmentRequest> {
	const schema = zodResolver(bookAppointmentRequest(now));
	return async (values, context, options) => {
		const result = await schema(values, context, options);
		const errors = { ...result.errors } as FieldErrors<FormValues>;
		if (values.start === '') errors.start = { type: 'required', message: 'required' };
		for (const name of Object.keys(values) as Array<keyof FormValues>) {
			const field = options.fields[name]?.ref;
			if (field instanceof HTMLElement && 'setCustomValidity' in field) {
				const message = errors[name]?.message;
				(field as HTMLInputElement).setCustomValidity(message ? (isCode(message) ? message : 'invalid') : '');
			}
		}
		return Object.keys(errors).length > 0
			? { values: {}, errors }
			: { values: result.values as BookAppointmentRequest, errors: {} };
	};
}

function FieldError({ id, code }: { id: string; code: string | undefined }) {
	const { t } = useLocale();
	const text = code && isCode(code) ? t[ERROR_TEXT[code]] : t.errInvalid;
	// Always in the page, shown by `:user-invalid`; the field lists it in aria-describedby only while it is shown.
	return (
		<p id={id} className="field-error">
			<span className="field-error-label">{t.errorPrefix}:</span> {text}
		</p>
	);
}

/**
 * The booking form: React Hook Form with the zod/mini schema the api validates with. It validates as the user types
 * (every change re-runs the schema); the error styling and text follow the browser's `:user-invalid`, so an error
 * does not show before the user has left the field or tried to book. The patient is never a field: the api takes them
 * from the access token.
 */
export function BookingForm() {
	const { t, locale } = useLocale();
	const dispatch = useDispatch();
	const booking = useSelector((state: RootState) => state.scheduling.booking);
	const ids = useId();
	const formRef = useRef<HTMLFormElement>(null);
	const [attempted, setAttempted] = useState(false);
	const [spoken, setSpoken] = useState('');
	const [day, setDay] = useState('');
	const resolver = useMemo(() => resolverFor(() => new Date()), []);
	const {
		register,
		handleSubmit,
		reset,
		setError,
		setFocus,
		setValue,
		formState: { errors },
	} = useForm<FormValues, unknown, BookAppointmentRequest>({
		resolver,
		mode: 'onChange',
		defaultValues: { stationId: DEMO_STATION_ID, start: '', reason: '' },
	});
	const slots = useMemo(() => slotOptionsOfDay(day, locale), [day, locale]);
	const submitting = booking.phase === 'submitting';
	const serverErrors = booking.phase === 'failed' ? booking.fieldErrors : NO_FIELD_ERRORS;
	const refusedFields = serverErrors.some((error) => FORM_FIELDS.includes(error.field));

	// What the api refused (RFC 9457 `errors`) goes onto the matching fields, the same way a schema error does: the
	// code in the form state (worded by `FieldError`), the code in the native validity (so the browser's invalid
	// state and `aria-invalid` follow), and the first field focused. The next change of a field runs the schema again.
	useEffect(() => {
		const known = serverErrors.filter((error) => FORM_FIELDS.includes(error.field));
		if (known.length > 0) setAttempted(true);
		for (const { field, code } of known) {
			setError(field as keyof FormValues, { type: 'server', message: code });
			const element = formRef.current?.elements.namedItem(field);
			if (element instanceof HTMLElement && 'setCustomValidity' in element) {
				(element as HTMLInputElement).setCustomValidity(code);
			}
		}
		if (known[0]) setFocus(known[0].field as keyof FormValues);
	}, [serverErrors, setError, setFocus]);
	const codeOf = (field: keyof FormValues) => errors[field]?.message;

	// The page's one polite live region says an error that appeared when the user left a field.
	const announce = useCallback(
		(field: HTMLElement) => {
			const error = document.getElementById(field.dataset['error'] ?? '');
			const label = (field as HTMLInputElement).labels?.[0]?.textContent ?? '';
			setSpoken(error ? `${label}: ${error.textContent}` : '');
		},
		[setSpoken],
	);
	useUserInvalidAria(
		formRef,
		announce,
		`${attempted}:${locale}:${booking.phase}:${Object.entries(errors).map(([name, error]) => `${name}=${error?.message}`)}`,
	);

	if (booking.phase === 'booked' && booking.booked) {
		const when = new Date(booking.booked.start).toLocaleString(locale, { dateStyle: 'full', timeStyle: 'short' });
		return (
			<section className="panel" aria-labelledby={`${ids}-done`}>
				<h2 id={`${ids}-done`}>{t.bookedTitle}</h2>
				<p>{t.bookedBody(when)}</p>
				<button
					type="button"
					className="btn"
					onClick={() => {
						reset();
						setDay('');
						setAttempted(false);
						dispatch(bookingDismissed());
					}}
				>
					{t.bookAnother}
				</button>
			</section>
		);
	}

	return (
		<section className="panel" aria-labelledby={`${ids}-title`}>
			<h2 id={`${ids}-title`}>{t.bookTitle}</h2>
			<p className="field-hint">{t.bookIntro}</p>
			<form
				ref={formRef}
				className="form"
				noValidate
				data-attempted={attempted}
				onSubmit={(event) => {
					setAttempted(true);
					void handleSubmit(
						(request) => dispatch(bookRequested(request)),
						// Native validity follows the schema, so the browser focuses the first invalid field itself.
						() => formRef.current?.reportValidity(),
					)(event);
				}}
			>
				<div className="form-field">
					<label htmlFor={`${ids}-station`}>{t.bookStation}</label>
					<select id={`${ids}-station`} data-error={`${ids}-station-error`} {...register('stationId')}>
						{STATIONS.map((station) => (
							<option key={station} value={station}>
								{t.bookStationIcu1}
							</option>
						))}
					</select>
					<FieldError id={`${ids}-station-error`} code={codeOf('stationId')} />
				</div>
				<div className="form-field">
					<label htmlFor={`${ids}-day`}>{t.bookStartDay}</label>
					<input
						id={`${ids}-day`}
						type="date"
						value={day}
						onChange={(event) => {
							setDay(event.target.value);
							// Another day has other Slots: the one picked for the old day no longer applies.
							setValue('start', '', { shouldValidate: true });
						}}
					/>
				</div>
				<div className="form-field">
					<label htmlFor={`${ids}-start`}>{t.bookStart}</label>
					<span id={`${ids}-start-hint`} className="field-hint">
						{t.bookStartHint}
					</span>
					<select
						id={`${ids}-start`}
						required
						aria-describedby={`${ids}-start-hint`}
						data-error={`${ids}-start-error`}
						{...register('start')}
					>
						<option value="">{t.bookStartPick}</option>
						{slots.map((slot) => (
							<option key={slot.value} value={slot.value}>
								{slot.label}
							</option>
						))}
					</select>
					<FieldError id={`${ids}-start-error`} code={codeOf('start')} />
				</div>
				<div className="form-field">
					<label htmlFor={`${ids}-reason`}>{t.bookReason}</label>
					<span id={`${ids}-reason-hint`} className="field-hint">
						{t.bookReasonHint}
					</span>
					<textarea
						id={`${ids}-reason`}
						rows={3}
						required
						aria-describedby={`${ids}-reason-hint`}
						data-error={`${ids}-reason-error`}
						{...register('reason')}
					/>
					<FieldError id={`${ids}-reason-error`} code={codeOf('reason')} />
				</div>
				{booking.phase === 'failed' && booking.failure ? (
					<p role="alert" className="form-failure">
						<span className="field-error-label">{t.errorPrefix}:</span>{' '}
						{refusedFields && booking.failure === 'rejected' ? t.bookFormErrors : t[FAILURE_TEXT[booking.failure]]}
					</p>
				) : null}
				<p role="status" className="sr-only">
					{spoken}
				</p>
				<button
					type="submit"
					className="btn btn-primary"
					// Not `disabled`: a disabled button drops keyboard focus while the request runs.
					aria-disabled={submitting}
					onClick={(event) => {
						if (submitting) event.preventDefault();
					}}
				>
					{submitting ? t.bookSubmitting : t.bookSubmit}
				</button>
			</form>
		</section>
	);
}
