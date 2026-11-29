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
	language: 'Language',
	stationsTitle: 'Stations',
	rackTitle: 'Rack',
	rackEmpty: 'No Station is selected. The rack of Bed caps and the tile grid arrive with the monitoring slices.',
	legendTitle: 'Status key',
	legendSeverity: 'Alert severity',
	legendTileState: 'Tile state',
	legendVitals: 'Vital signs',
	severityCritical: 'Critical',
	severityWarning: 'Warning',
	severityAdvisory: 'Advisory',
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
	directoryDetailTitle: 'Provider detail',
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
	language: 'Jazyk',
	stationsTitle: 'Stanice',
	rackTitle: 'Stojan',
	rackEmpty: 'Není vybrána žádná stanice. Stojan s kloboučky lůžek a mřížka dlaždic přijdou s monitorovacími kroky.',
	legendTitle: 'Legenda stavů',
	legendSeverity: 'Závažnost upozornění',
	legendTileState: 'Stav dlaždice',
	legendVitals: 'Vitální funkce',
	severityCritical: 'Kritické',
	severityWarning: 'Varování',
	severityAdvisory: 'Informativní',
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
	directoryDetailTitle: 'Detail poskytovatele',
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
	const [locale, setLocale] = useState<Locale>(
		() => initialLocale ?? detectLocale(typeof navigator === 'undefined' ? [] : navigator.languages),
	);
	useEffect(() => {
		document.documentElement.lang = locale;
	}, [locale]);
	const value = useMemo(() => ({ locale, setLocale, t: messages[locale] }), [locale]);
	return <LocaleContext value={value}>{children}</LocaleContext>;
}

export const useLocale = () => use(LocaleContext);
