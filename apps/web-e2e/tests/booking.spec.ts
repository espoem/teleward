import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { localDatabaseConfig } from '../../../scripts/local-database.ts';
import { DEMO_PATIENT_ID } from '../../../scripts/seed-demo-patient.ts';
import { apiUrl, loadEnv } from '../support/env.ts';
import { linkDemoPatient } from '../support/seed.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

// Booking and the WaitingRoom through the real stack: hosted login, the api on PostgreSQL, the web app in a browser.
// One patient account (linked to the demo Patient by the api's own `sub` link) books and waits; a clinician of the Station
// calls the next patient from a second browser context.
const { accounts } = loadEnv();
const patientAccount = accounts.find((account) => account.role === 'patient')!;
const doctor = accounts.find((account) => account.role === 'doctor')!;
const DATABASE_URL = process.env.DATABASE_URL;
const STATION = 'icu-1';

const pad = (n: number) => String(n).padStart(2, '0');
const used = new Set<string>();

const SLOT_MS = 30 * 60_000;

/**
 * A Slot no other test of this run uses, 3 to 80 days ahead, as the form offers it: the UTC half hour the api takes,
 * and the local calendar day the browser lists it under (whatever time zone the browser runs in).
 */
function freshSlot(): { day: string; instant: string } {
	for (;;) {
		const days = 3 + Math.floor(Math.random() * 77);
		const date = new Date(
			Math.ceil((Date.now() + days * 86_400_000 + Math.floor(Math.random() * 48) * SLOT_MS) / SLOT_MS) * SLOT_MS,
		);
		const instant = date.toISOString();
		if (!used.has(instant)) {
			used.add(instant);
			return { day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, instant };
		}
	}
}

async function withDatabase<T>(run: (client: Client) => Promise<T>): Promise<T> {
	if (!DATABASE_URL) throw new Error('DATABASE_URL must point at the database the api uses');
	const client = new Client(localDatabaseConfig(DATABASE_URL));
	await client.connect();
	try {
		return await run(client);
	} finally {
		await client.end();
	}
}

test.beforeAll(async () => {
	if (!DATABASE_URL) throw new Error('DATABASE_URL must point at the database the api uses');
	// Links the seeded patient account (by its `sub`) to the demo Patient; the api migrated the database when it started.
	await linkDemoPatient();
	// The database outlives a run: close what earlier runs left open, so the queue starts empty and Slots are free.
	await withDatabase((client) =>
		client.query(
			"UPDATE scheduling_appointments SET status = 'cancelled', version = version + 1 WHERE station_id = $1 AND status IN ('proposed', 'booked', 'arrived')",
			[STATION],
		),
	);
});

// Closes what an earlier test or run left open for the demo Patient, so the page lists only what this test books.
test.beforeEach(async () => {
	await withDatabase((client) =>
		client.query(
			"UPDATE scheduling_appointments SET status = 'cancelled', version = version + 1 WHERE patient_id = $1 AND status IN ('proposed', 'booked', 'arrived')",
			[DEMO_PATIENT_ID],
		),
	);
});

/** A reason no other test or run used: the one handle that finds this test's own rows on the page and in the database. */
const uniqueReason = (base: string) => `${base} ${randomUUID().slice(0, 8)}`;

const reason = (page: Page) => page.getByLabel('Reason for the visit');
const day = (page: Page) => page.getByLabel('Date', { exact: true });
const when = (page: Page) => page.getByLabel('Time', { exact: true });

/** The form lists the Slots of the picked day; the patient picks the day, then the time. */
async function pickSlot(page: Page, slot: { day: string; instant: string }) {
	await day(page).fill(slot.day);
	await when(page).selectOption(slot.instant);
}

async function book(page: Page, slot: { day: string; instant: string }, why: string) {
	await pickSlot(page, slot);
	await reason(page).fill(why);
	await page.getByRole('button', { name: 'Book' }).click();
}

test('a patient books: errors show after interaction, never before, and clear when fixed', async ({
	page,
	request,
}) => {
	const accessToken = await signInThroughHostedLogin(page, patientAccount);
	await expect(page.getByRole('heading', { level: 1, name: 'My appointments' })).toBeVisible();

	// Nothing is wrong on arrival: no error text and no red field before the user has touched anything.
	await expect(page.locator('.field-error:visible')).toHaveCount(0);
	await expect(reason(page)).toHaveAttribute('aria-invalid', 'false');
	const quietBorder = await reason(page).evaluate((element) => getComputedStyle(element).borderTopWidth);

	// A reason that is too short: after the user leaves the field, `:user-invalid` styles it and the text appears.
	await reason(page).fill('x');
	await when(page).focus();
	const tooShort = page.getByText('Write at least 3 characters.');
	await expect(tooShort).toBeVisible();
	await expect(reason(page)).toHaveAttribute('aria-invalid', 'true');
	const errorId = await tooShort.getAttribute('id');
	await expect(reason(page)).toHaveAttribute('aria-describedby', new RegExp(errorId!));
	expect(await reason(page).evaluate((element) => getComputedStyle(element).borderTopWidth)).not.toBe(quietBorder);
	expect(await reason(page).evaluate((element) => element.matches(':user-invalid'))).toBe(true);

	// A time in the past is refused with its own words.
	await day(page).fill('2020-01-01');
	await when(page).selectOption({ index: 1 });
	// Playwright's `selectOption` sets the value without a keystroke; one real key press (type-ahead on the list) is the user's touch.
	await when(page).press('1');
	await reason(page).focus();
	await expect(page.getByText('Pick a time in the future.')).toBeVisible();

	// Fix both: the errors go away, and the field says so to assistive technology.
	const slot = freshSlot();
	const chestPain = uniqueReason('Chest pain since morning');
	await pickSlot(page, slot);
	await reason(page).fill(chestPain);
	await expect(page.locator('.field-error:visible')).toHaveCount(0);
	await expect(reason(page)).toHaveAttribute('aria-invalid', 'false');
	await expect(reason(page)).not.toHaveAttribute('aria-describedby', new RegExp(errorId!));

	await page.getByRole('button', { name: 'Book' }).click();
	await expect(page.getByRole('heading', { name: 'Appointment booked' })).toBeVisible();

	// The Appointment is a FHIR resource of the patient, listed on the page and through the FHIR search.
	await expect(page.getByRole('listitem').filter({ hasText: chestPain })).toBeVisible();
	const search = await request.get(`${apiUrl}/fhir/Appointment?status=booked`, {
		headers: { authorization: `Bearer ${accessToken}` },
	});
	expect(search.status()).toBe(200);
	const bundle = (await search.json()) as {
		entry?: Array<{ resource: { start: string; reasonCode: Array<{ text: string }> } }>;
	};
	expect(bundle.entry?.map((entry) => entry.resource.start)).toContain(slot.instant);

	// The same Slot again: the api refuses it, and the page says so in words.
	await page.getByRole('button', { name: 'Book another' }).click();
	await book(page, slot, 'Second try for the same Slot');
	await expect(page.getByRole('alert')).toContainText('That Slot was just taken. Pick another time.');
});

test('a patient sees their position update live while a clinician calls the next patient', async ({
	page,
	browser,
}) => {
	const slotMine = freshSlot();
	const slotEarlier = freshSlot();
	const coughReason = uniqueReason('Cough and fever');
	const earlierReason = uniqueReason('Earlier visit');
	// Someone arrived five minutes ago: they are ahead of the patient, so the patient joins at number 2.
	const earlierAppointmentId = await withDatabase(async (client) => {
		const patient = await client.query(
			"INSERT INTO clinical_patients (name, birth_date) VALUES ('E2E Earlier Patient', '1985-05-05') RETURNING id",
		);
		const appointment = await client.query(
			"INSERT INTO scheduling_appointments (patient_id, station_id, scheduled_at, reason, status, arrived_at) VALUES ($1, $2, $3, $4, 'arrived', now() - interval '5 minutes') RETURNING id",
			[patient.rows[0].id, STATION, slotEarlier.instant, earlierReason],
		);
		return appointment.rows[0].id as string;
	});

	await signInThroughHostedLogin(page, patientAccount);
	await book(page, slotMine, coughReason);
	await expect(page.getByRole('heading', { name: 'Appointment booked' })).toBeVisible();
	// The row of this test's own booking, once the refreshed list shows it.
	await page
		.getByRole('listitem')
		.filter({ hasText: coughReason })
		.getByRole('link', { name: /Open the appointment/ })
		.click();
	await expect(page.getByRole('heading', { level: 1, name: 'Your visit' })).toBeVisible();
	await expect(page.getByText('Not arrived', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'I have arrived' }).click();
	await expect(page.getByText('Waiting', { exact: true })).toBeVisible();
	await expect(page.locator('.queue-number')).toHaveText('2');
	await expect(page.getByText('Live', { exact: true })).toBeVisible();

	// The clinician of the Station, in a second browser: the queue lists both, the earlier one first.
	const clinicianContext = await browser.newContext();
	try {
		const clinician = await clinicianContext.newPage();
		await signInThroughHostedLogin(clinician, doctor);
		await clinician.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Schedule' }).click();
		await expect(clinician).toHaveURL('/signed-in/schedule');
		await expect(clinician.getByRole('heading', { level: 1, name: 'Schedule' })).toBeVisible();
		const rows = clinician.getByRole('row');
		await expect(rows.nth(1)).toContainText('E2E Earlier Patient');
		await expect(rows.nth(2)).toContainText('Demo Patient');

		// Call next: the earlier patient is called, and the patient's page moves to number 1 without a reload.
		await clinician.getByRole('button', { name: 'Call next patient' }).click();
		await expect(clinician.getByTestId('last-called')).toHaveText('Called: E2E Earlier Patient');
		await expect(page.locator('.queue-number')).toHaveText('1');
		await expect(page.getByRole('status').filter({ hasText: 'You are number 1 in the queue.' })).toBeAttached();
		await expect(clinician.getByRole('row')).toHaveCount(2);

		// Call next again: now it is the patient's turn, and their page says so at once.
		await clinician.getByRole('button', { name: 'Call next patient' }).click();
		await expect(clinician.getByTestId('last-called')).toHaveText('Called: Demo Patient');
		await expect(page.getByText('The doctor is ready for you.').first()).toBeVisible();
		await expect(page.getByText('Called', { exact: true })).toBeVisible();
		await expect(clinician.getByText('Nobody is waiting.')).toBeVisible();
	} finally {
		await clinicianContext.close();
	}

	// Each of the two calls opened an in-progress Encounter linked to its own Appointment (the ids this test created).
	const encounters = await withDatabase(async (client) => {
		const mine = await client.query('SELECT id FROM scheduling_appointments WHERE patient_id = $1 AND reason = $2', [
			DEMO_PATIENT_ID,
			coughReason,
		]);
		expect(mine.rows).toHaveLength(1);
		return client.query(
			"SELECT count(*)::int AS n FROM clinical_encounters WHERE appointment_id = ANY($1) AND status = 'in-progress'",
			[[earlierAppointmentId, mine.rows[0].id]],
		);
	});
	expect(encounters.rows[0].n).toBe(2);
});
