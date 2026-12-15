import { chromium, expect, test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { loadEnv, type Account } from '../support/env.ts';
import { linkDemoPatient } from '../support/seed.ts';
import {
	closeOpenAppointments,
	finishConsultation,
	finishConsultations,
	bookAndArrive,
	callNextPatient,
} from '../support/scheduling.ts';
import { signInThroughHostedLogin } from '../support/sign-in.ts';

// A patient shares a fake camera and the doctor's Station grid plays it, through the real stack: hosted login, the api
// on PostgreSQL, media-gateway with ffmpeg in a container, and the web app. The fake camera is the browser's own
// (`--use-fake-device-for-media-stream` in Chromium, `media.navigator.streams.fake` in Firefox; playwright.config.ts).
//
// WebKit cannot capture here: Playwright's WebKit has no fake capture device and no switch to auto-grant the prompt,
// so `getUserMedia` there waits for a prompt nobody answers or finds no camera. The `webcam-webkit` project therefore
// runs the same tests with the doctor in WebKit (the viewer, which is what must work there) and the patient in Chromium.
const { accounts } = loadEnv();
const patientAccount = accounts.find((account) => account.role === 'patient')!;
const doctorAccount = accounts.find((account) => account.role === 'doctor')!;

const test = base.extend<{ patientBrowser: Browser }>({
	patientBrowser: async ({ browser, browserName }, use) => {
		if (browserName !== 'webkit') return use(browser);
		const capturing = await chromium.launch({
			args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
		});
		try {
			await use(capturing);
		} finally {
			await capturing.close();
		}
	},
});

/** Keeps every MediaStream the page asks for, so a test can stop its track the way an unplugged camera does. */
const RECORD_STREAMS = () => {
	const devices = navigator.mediaDevices;
	const original = devices.getUserMedia.bind(devices);
	const kept: MediaStream[] = [];
	(window as unknown as { webcamStreams: MediaStream[] }).webcamStreams = kept;
	devices.getUserMedia = async (constraints) => {
		const stream = await original(constraints);
		kept.push(stream);
		return stream;
	};
};
const streams = (page: Page) =>
	page.evaluate(() =>
		(window as unknown as { webcamStreams: MediaStream[] }).webcamStreams.map((stream) =>
			stream.getTracks().map((track) => track.readyState),
		),
	);

/** An access token for an account, from a browser context of its own that is closed at once. */
async function tokenOf(browser: Browser, account: Account): Promise<string> {
	const context = await browser.newContext();
	try {
		return await signInThroughHostedLogin(await context.newPage(), account);
	} finally {
		await context.close();
	}
}

let patientContext: BrowserContext;
let doctorContext: BrowserContext;
let patient: Page;
let doctor: Page;
let patientToken: string;
let tokens: { patient: string; clinician: string };

test.beforeAll(async ({ browser }) => {
	await linkDemoPatient();
	// Reused for API booking calls across the file; the patient page still signs in fresh per test (ADR 0003).
	patientToken = await tokenOf(browser, patientAccount);
});

test.beforeEach(async ({ browser, patientBrowser, baseURL }) => {
	test.setTimeout(120_000);
	await closeOpenAppointments();
	await finishConsultations();
	patientContext = await patientBrowser.newContext({ baseURL: baseURL! });
	doctorContext = await browser.newContext();
	patient = await patientContext.newPage();
	doctor = await doctorContext.newPage();
	await patient.addInitScript(RECORD_STREAMS);
	// The doctor stays on the Stations page for the whole test; the patient signs in after the booking (see openPatientPage).
	tokens = {
		patient: patientToken,
		clinician: await signInThroughHostedLogin(doctor, doctorAccount),
	};
});

test.afterEach(async () => {
	await patientContext.close();
	await doctorContext.close();
});

const patientTile = () => doctor.getByRole('article', { name: 'Patient webcam' });
const tileVideo = () => patientTile().locator('video');
const currentTime = () => tileVideo().evaluate((video: HTMLVideoElement) => video.currentTime);

/**
 * The patient's way in: the booked visit on the home page, the visit page while waiting, and when the doctor calls the
 * patient the page offers the consultation link.
 */
async function openPatientPage(request: Parameters<typeof bookAndArrive>[0]) {
	await bookAndArrive(request, tokens.patient);
	await signInThroughHostedLogin(patient, patientAccount);
	await patient
		.getByRole('link', { name: /Open the appointment/ })
		.first()
		.click();
	// The first visit of a run also compiles the page in the dev server.
	await expect(patient.getByText('Waiting', { exact: true })).toBeVisible({ timeout: 30_000 });
	const encounterId = await callNextPatient(request, tokens.clinician);
	await patient.getByRole('link', { name: 'Open the consultation' }).click();
	await expect(patient).toHaveURL(`/signed-in/consultations/${encounterId}`);
	await expect(patient.getByRole('heading', { level: 1, name: 'Your consultation' })).toBeVisible();
	return encounterId;
}

test('the patient shares the camera and the doctor sees it play in the Station grid', async ({ request }) => {
	test.setTimeout(120_000);
	await openPatientPage(request);

	// Before the patient shares, the doctor's grid already has the tile, in its own words and shape.
	await expect(patientTile()).toBeVisible({ timeout: 15_000 });
	await expect(patientTile().getByText('Waiting for patient camera')).toBeVisible();
	await expect(patientTile().locator('.mark-patient')).toHaveText('Patient webcam');

	await patient.getByRole('button', { name: 'Share my camera' }).click();
	await expect(patient.locator('.mark-webcam-sharing')).toHaveText('Sharing');

	// The tile plays the transcoded Stream: its clock moves, not just a state label.
	await expect(patientTile().locator('.mark-live')).toHaveText('Live', { timeout: 45_000 });
	const before = await currentTime();
	await expect.poll(currentTime, { timeout: 15_000 }).toBeGreaterThan(before + 1);

	// Focus switching works on it like on a Bed: the tile takes the first row, and Escape leaves.
	await patientTile().getByRole('button', { name: 'Focus Patient webcam' }).click();
	await expect(patientTile()).toHaveAttribute('data-focused', '');
	await doctor.keyboard.press('Escape');
	await expect(patientTile()).not.toHaveAttribute('data-focused');

	// Stop: every track ends, and the doctor's tile says the camera is gone.
	await patient.getByRole('button', { name: 'Stop sharing' }).click();
	await expect(patient.locator('.mark-webcam-stopped')).toHaveText('Stopped');
	expect((await streams(patient)).flat()).not.toContain('live');
	await expect(patientTile().getByText('Patient camera lost')).toBeVisible({ timeout: 15_000 });
});

test('the camera is lost: the patient and the doctor both say so', async ({ request }) => {
	test.setTimeout(120_000);
	await openPatientPage(request);
	await patient.getByRole('button', { name: 'Share my camera' }).click();
	await expect(patientTile().locator('.mark-live')).toHaveText('Live', { timeout: 45_000 });

	// track.stop() fires no `ended` event; the page notices it by watching the track.
	await patient.evaluate(() => {
		for (const stream of (window as unknown as { webcamStreams: MediaStream[] }).webcamStreams) {
			for (const track of stream.getTracks()) track.stop();
		}
	});
	await expect(patient.locator('.mark-webcam-camera-lost')).toHaveText('Camera lost', { timeout: 10_000 });
	await expect(patientTile().getByText('Patient camera lost')).toBeVisible({ timeout: 15_000 });
});

test('the consultation ends: the upload closes and the camera goes off', async ({ request }) => {
	test.setTimeout(120_000);
	const encounterId = await openPatientPage(request);
	await patient.getByRole('button', { name: 'Share my camera' }).click();
	await expect(patient.locator('.mark-webcam-sharing')).toBeVisible();
	await finishConsultation(encounterId);
	await expect(patient.getByText('The consultation has ended. The camera is off.')).toBeVisible({ timeout: 15_000 });
	expect((await streams(patient)).flat()).not.toContain('live');
});

for (const [name, error, label] of [
	['NotAllowedError', 'denied', 'Camera blocked'],
	['NotFoundError', 'no camera', 'No camera'],
] as const) {
	test(`${error}: the patient sees ${label}`, async ({ request }) => {
		// The browser's fake UI grants every prompt, so a refusal is the page's own answer to the error the browser raises.
		await patient.addInitScript((errorName) => {
			navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('refused for the test', errorName));
		}, name);
		await openPatientPage(request);
		await patient.getByRole('button', { name: 'Share my camera' }).click();
		await expect(patient.getByText(label, { exact: true })).toBeVisible();
		await expect(patient.getByRole('button', { name: 'Try again' })).toBeVisible();
	});
}
