// The app has no i18n library yet. Every UI string lives here, in Czech and English, so ticket i18n can
// replace this one module. English is the default: the locale follows `navigator.languages`, and the
// language switch holds in memory only (docs/adr/0003: nothing is written to web storage).
import { createContext, use, useEffect, useMemo, useState } from 'react';
import * as z from 'zod/mini';

export const LOCALES = ['en', 'cs'] as const;
export type Locale = (typeof LOCALES)[number];

const en = {
	appName: 'teleward',
	navLabel: 'Main',
	navStations: 'Stations',
	navAlerts: 'Alerts',
	navPatients: 'Patients',
	navSchedule: 'Schedule',
	navUnavailable: 'not available yet',
	alertCount: (count: number) =>
		`${count} active ${new Intl.PluralRules('en').select(count) === 'one' ? 'alert' : 'alerts'}`,
	userUnknown: 'Signed-in user',
	role: (role: string) => `Role: ${role}`,
	roleUnknown: 'unknown role',
	roleDoctor: 'doctor',
	roleNurse: 'nurse',
	rolePatient: 'patient',
	signOut: 'Sign out',
	signIn: 'Sign in',
	signInPrompt: 'Sign in to continue.',
	signInFailedTitle: 'Sign-in failed',
	signInFailedBody: 'Sign-in could not be completed. Start again.',
	backToStart: 'Back to the start',
	loading: 'Loading…',
	language: 'Language',
	stationsTitle: 'Stations',
	patientsTitle: 'Patients',
	patientsEmpty: 'No Patients are recorded yet.',
	patientsLoading: 'Loading Patients',
	patientsError: 'Patients could not be loaded',
	patientsErrorBody: 'The request failed. Nothing on this page is out of date because nothing was loaded.',
	patientsStale: 'Showing earlier data',
	patientsStaleBody: 'The latest refresh failed, so this list may be out of date.',
	patientsRetry: 'Try again',
	patientsRefresh: 'Refresh',
	patientsLoadMore: 'Load more',
	patientsColName: 'Name',
	patientsColBirth: 'Date of birth',
	patientsTotal: (shown: number, total: number) => `Showing ${shown} of ${total}`,
	rackTitle: 'Rack',
	legendTitle: 'Status key',
	legendSeverity: 'Alert severity',
	legendTileState: 'Tile state',
	legendVitals: 'Vital signs',
	severityCritical: 'Critical',
	severityWarning: 'Warning',
	severityAdvisory: 'Advisory',
	severityNormal: 'Normal',
	stateLive: 'Live',
	stateReconnecting: 'Reconnecting',
	stateOffline: 'Offline',
	vitalHr: 'HR',
	vitalSpo2: 'SpO2',
	vitalBp: 'BP',
	vitalRr: 'RR',
	vitalTemp: 'Temp',
	noAccessTitle: 'No access to the monitoring area',
	noAccessBody:
		'This area is for doctors and nurses. Your account has no clinician role, so nothing is shown. Sign out to switch accounts.',
	directoryTitle: 'Public directory of healthcare providers',
	directorySearchPlaceholder: 'Search by name, specialty or location',
	directorySearchButton: 'Search',
	directoryNoResults: 'No providers found.',
	directoryProviderType: 'Type of care',
	directorySpecialties: 'Specialties',
	directoryMunicipality: 'Municipality',
	directoryContacts: 'Contacts',
	directoryAttribution:
		'Data: NRPZS (ÚZIS ČR), licensed CC BY 4.0. EMA attribution applies to medicinal product data where shown.',
	directoryBackToList: 'Back to the directory',
	directoryMetaDescription: 'Search healthcare providers in the Czech Republic by name, specialty or municipality.',
	directoryDetailMetaDescription: (name: string) =>
		`${name}: address, contacts and specialties from the NRPZS register.`,
	directoryTotal: (count: number) => `Providers found: ${count}`,
	directoryNextPage: 'Next page',
	directoryOtherLanguage: 'Česky',
	directoryNotFoundTitle: 'Provider not found',
	directoryNotFoundBody: 'This provider does not exist or is no longer listed.',
	directoryUnavailableTitle: 'The directory is unavailable',
	directoryUnavailableBody: 'The directory could not be loaded. Try again in a moment.',
	// Live video tile (ticket 10)
	stateBuffering: 'Buffering',
	bedName: (number: number) => `Bed ${number}`,
	tileVideoLabel: (bed: string) => `${bed} camera, synthetic Stream`,
	tileNoteBuffering: 'Waiting for the first image.',
	tileNoteLive: 'Live, 360p.',
	tileNoteReconnecting: 'The connection was lost. Reconnecting.',
	tileNoteOffline: 'No camera signal for this Bed.',
	tileVideoFallback: 'This browser cannot play the live video. The state of the Stream is written below.',
	// Station grid and Focus (ticket 14)
	gridLabel: 'Station Beds',
	gridHint: 'Arrow keys move between Beds. Enter puts a Bed in Focus. Escape leaves Focus.',
	gridFocusOn: (bed: string) => `${bed} is in Focus at 720p.`,
	gridFocusOff: 'Focus left. All Beds show 360p.',
	tileFocus: 'Focus',
	tileLeaveFocus: 'Leave Focus',
	tileFocusLabel: (bed: string) => `Focus ${bed}`,
	tileLeaveFocusLabel: (bed: string) => `Leave Focus on ${bed}`,
	tileVideoLabelHd: (bed: string) => `${bed} camera, 720p`,
	tileNoteLiveHd: 'Live, 720p.',
	tileNoteReconnectingHd: 'Reconnecting 720p. Showing 360p.',
	// Alerts and vitals (ticket 11)
	alertsEmpty: 'No Alerts are active.',
	alertsLoadFailedTitle: 'The Alert list could not be loaded',
	alertsLoadFailedBody: 'Alerts that arrive from now on are still shown, but earlier ones may be missing.',
	alertsFeedTitle: 'Live feed',
	feedStateConnecting: 'Connecting',
	alertsFeedConnecting: 'Connecting to the live feed.',
	alertsFeedLive: 'New Alerts appear here at once.',
	alertsFeedReconnecting: 'The live feed was lost. Reconnecting; missed Alerts are replayed.',
	alertsFeedOffline: 'The live feed is off. Sign in again to resume it.',
	alertsRaisedAt: (time: string) => `Raised ${time}`,
	acknowledge: 'Acknowledge',
	acknowledging: 'Acknowledging',
	acknowledgeLabel: (reading: string) => `Acknowledge: ${reading}`,
	acknowledgedBy: (who: string) => `Acknowledged by ${who}`,
	alertAnnounceRaised: (severity: string, reading: string) => `New ${severity} Alert: ${reading}.`,
	alertAnnounceAcknowledged: 'Alert acknowledged.',
	alertAnnounceFailed: 'Acknowledging the Alert failed. Try again.',
	vitalsTitle: 'Vital signs',
	vitalsEmpty: 'No readings yet.',
	vitalsNoThreshold: 'No Threshold',
} as const;

export type Messages = {
	[Key in keyof typeof en]: (typeof en)[Key] extends (...args: infer A) => string ? (...args: A) => string : string;
};

const cs: Messages = {
	appName: 'teleward',
	navLabel: 'Hlavní',
	navStations: 'Stanice',
	navAlerts: 'Upozornění',
	navPatients: 'Pacienti',
	navSchedule: 'Rozvrh',
	navUnavailable: 'zatím nedostupné',
	alertCount: (count) =>
		`${count} ${['one', 'few'].includes(new Intl.PluralRules('cs').select(count)) ? 'aktivní upozornění' : 'aktivních upozornění'}`,
	userUnknown: 'Přihlášený uživatel',
	role: (role) => `Role: ${role}`,
	roleUnknown: 'neznámá role',
	roleDoctor: 'lékař',
	roleNurse: 'sestra',
	rolePatient: 'pacient',
	signOut: 'Odhlásit se',
	signIn: 'Přihlásit se',
	signInPrompt: 'Pro pokračování se přihlaste.',
	signInFailedTitle: 'Přihlášení se nezdařilo',
	signInFailedBody: 'Přihlášení nelze dokončit. Začněte znovu.',
	backToStart: 'Zpět na začátek',
	loading: 'Načítání…',
	language: 'Jazyk',
	stationsTitle: 'Stanice',
	patientsTitle: 'Pacienti',
	patientsEmpty: 'Zatím nejsou zapsáni žádní pacienti.',
	patientsLoading: 'Načítají se pacienti',
	patientsError: 'Pacienty se nepodařilo načíst',
	patientsErrorBody: 'Požadavek selhal. Na stránce nic nezastarává, protože se nic nenačetlo.',
	patientsStale: 'Zobrazena dřívější data',
	patientsStaleBody: 'Poslední obnovení selhalo, seznam proto může být zastaralý.',
	patientsRetry: 'Zkusit znovu',
	patientsRefresh: 'Obnovit',
	patientsLoadMore: 'Načíst další',
	patientsColName: 'Jméno',
	patientsColBirth: 'Datum narození',
	patientsTotal: (shown: number, total: number) => `Zobrazeno ${shown} z ${total}`,
	rackTitle: 'Stojan',
	legendTitle: 'Legenda stavů',
	legendSeverity: 'Závažnost upozornění',
	legendTileState: 'Stav dlaždice',
	legendVitals: 'Vitální funkce',
	severityCritical: 'Kritické',
	severityWarning: 'Varování',
	severityAdvisory: 'Informativní',
	severityNormal: 'Normální',
	stateLive: 'Živě',
	stateReconnecting: 'Obnovuji spojení',
	stateOffline: 'Offline',
	vitalHr: 'TF',
	vitalSpo2: 'SpO2',
	vitalBp: 'TK',
	vitalRr: 'DF',
	vitalTemp: 'Teplota',
	noAccessTitle: 'Přístup do monitorovací oblasti chybí',
	noAccessBody:
		'Tato oblast je pro lékaře a sestry. Váš účet nemá roli klinika, proto se nic nezobrazuje. Pro přepnutí účtu se odhlaste.',
	directoryTitle: 'Veřejný adresář poskytovatelů zdravotní péče',
	directorySearchPlaceholder: 'Hledat podle názvu, oboru nebo místa',
	directorySearchButton: 'Hledat',
	directoryNoResults: 'Žádní poskytovatelé nenalezeni.',
	directoryProviderType: 'Druh péče',
	directorySpecialties: 'Obory',
	directoryMunicipality: 'Obec',
	directoryContacts: 'Kontakty',
	directoryAttribution:
		'Data: NRPZS (ÚZIS ČR), licence CC BY 4.0. Uvádění EMA se vztahuje na data o léčivých přípravcích, pokud jsou uvedena.',
	directoryBackToList: 'Zpět do adresáře',
	directoryMetaDescription: 'Hledejte poskytovatele zdravotní péče v České republice podle názvu, oboru nebo obce.',
	directoryDetailMetaDescription: (name) => `${name}: adresa, kontakty a obory z registru NRPZS.`,
	directoryTotal: (count) => `Nalezeno poskytovatelů: ${count}`,
	directoryNextPage: 'Další stránka',
	directoryOtherLanguage: 'English',
	directoryNotFoundTitle: 'Poskytovatel nenalezen',
	directoryNotFoundBody: 'Tento poskytovatel neexistuje nebo už není uveden.',
	directoryUnavailableTitle: 'Adresář je nedostupný',
	directoryUnavailableBody: 'Adresář se nepodařilo načíst. Zkuste to za chvíli znovu.',
	// Live video tile (ticket 10)
	stateBuffering: 'Načítám obraz',
	bedName: (number) => `Lůžko ${number}`,
	tileVideoLabel: (bed) => `${bed}, kamera, simulovaný záznam`,
	tileNoteBuffering: 'Čekám na první obraz.',
	tileNoteLive: 'Živě, 360p.',
	tileNoteReconnecting: 'Spojení bylo přerušeno. Obnovuji.',
	tileNoteOffline: 'Pro toto lůžko není signál kamery.',
	tileVideoFallback: 'Tento prohlížeč neumí přehrát živé video. Stav záznamu je napsán níže.',
	// Mřížka stanice a Fokus (ticket 14)
	gridLabel: 'Lůžka stanice',
	gridHint: 'Šipky přecházejí mezi lůžky. Enter dá lůžko do Fokusu. Escape Fokus opustí.',
	gridFocusOn: (bed) => `${bed} je ve Fokusu v rozlišení 720p.`,
	gridFocusOff: 'Fokus opuštěn. Všechna lůžka ukazují 360p.',
	tileFocus: 'Fokus',
	tileLeaveFocus: 'Opustit Fokus',
	tileFocusLabel: (bed) => `Fokus na ${bed}`,
	tileLeaveFocusLabel: (bed) => `Opustit Fokus na ${bed}`,
	tileVideoLabelHd: (bed) => `${bed}, kamera, 720p`,
	tileNoteLiveHd: 'Živě, 720p.',
	tileNoteReconnectingHd: 'Obnovuji 720p. Zobrazeno 360p.',
	// Alerts and vitals (ticket 11)
	alertsEmpty: 'Žádná upozornění nejsou aktivní.',
	alertsLoadFailedTitle: 'Seznam upozornění se nepodařilo načíst',
	alertsLoadFailedBody: 'Nově příchozí upozornění se zobrazují, ale starší mohou chybět.',
	alertsFeedTitle: 'Živý přenos',
	feedStateConnecting: 'Připojuji',
	alertsFeedConnecting: 'Připojuji živý přenos.',
	alertsFeedLive: 'Nová upozornění se zde objeví okamžitě.',
	alertsFeedReconnecting: 'Živý přenos se přerušil. Obnovuji; zmeškaná upozornění se doplní.',
	alertsFeedOffline: 'Živý přenos je vypnutý. Pro obnovení se přihlaste znovu.',
	alertsRaisedAt: (time) => `Vzniklo ${time}`,
	acknowledge: 'Potvrdit',
	acknowledging: 'Potvrzuji',
	acknowledgeLabel: (reading) => `Potvrdit: ${reading}`,
	acknowledgedBy: (who) => `Potvrdil(a): ${who}`,
	alertAnnounceRaised: (severity, reading) => `Nové upozornění (${severity}): ${reading}.`,
	alertAnnounceAcknowledged: 'Upozornění potvrzeno.',
	alertAnnounceFailed: 'Potvrzení upozornění selhalo. Zkuste to znovu.',
	vitalsTitle: 'Vitální funkce',
	vitalsEmpty: 'Zatím žádné hodnoty.',
	vitalsNoThreshold: 'Bez prahu',
};

export const messages: Record<Locale, Messages> = { en, cs };

const LocaleSchema = z.enum(LOCALES);

/** The first supported language in the browser's preference list, else English. */
export function detectLocale(languages: readonly string[]): Locale {
	for (const language of languages) {
		const parsed = LocaleSchema.safeParse(language.toLowerCase().split('-')[0]);
		if (parsed.success) return parsed.data;
	}
	return 'en';
}

interface LocaleState {
	locale: Locale;
	setLocale: (locale: Locale) => void;
	t: Messages;
}

const LocaleContext = createContext<LocaleState>({ locale: 'en', setLocale: () => undefined, t: en });

export function LocaleProvider({ children, initialLocale }: { children: React.ReactNode; initialLocale?: Locale }) {
	// The server renders English and the first client render must match it; the browser's preference is applied
	// right after hydration. A route that names its locale (the Directory's :lang) skips detection.
	const [locale, setLocale] = useState<Locale>(initialLocale ?? 'en');
	useEffect(() => {
		if (initialLocale === undefined) setLocale(detectLocale(navigator.languages));
	}, [initialLocale]);
	useEffect(() => {
		document.documentElement.lang = locale;
	}, [locale]);
	const value = useMemo(() => ({ locale, setLocale, t: messages[locale] }), [locale]);
	return <LocaleContext value={value}>{children}</LocaleContext>;
}

export const useLocale = () => use(LocaleContext);
