import * as z from 'zod/mini';
import type { Messages } from '~/i18n';

/** Roles that may enter the monitoring shell. A patient (who has the booking pages), an unknown or an absent role gets no menu. */
const ClinicianRole = z.enum(['doctor', 'nurse']);
export type ClinicianRole = z.infer<typeof ClinicianRole>;

export const isClinician = (role: string): role is ClinicianRole => ClinicianRole.safeParse(role).success;

export interface MenuItem {
	id: 'stations' | 'alerts' | 'patients' | 'schedule';
	label: keyof Pick<Messages, 'navStations' | 'navAlerts' | 'navPatients' | 'navSchedule'>;
	/** Route of the page. Items without one have no page yet and render as unavailable. */
	to?: string;
}

const CLINICIAN_MENU: readonly MenuItem[] = [
	{ id: 'stations', label: 'navStations', to: '/signed-in' },
	{ id: 'alerts', label: 'navAlerts', to: '/signed-in/alerts' },
	{ id: 'patients', label: 'navPatients', to: '/signed-in/patients' },
	{ id: 'schedule', label: 'navSchedule', to: '/signed-in/schedule' },
];

/** Fails closed: only a doctor or a nurse gets entries. */
export const menuFor = (role: string): readonly MenuItem[] => (isClinician(role) ? CLINICIAN_MENU : []);
