/** The unit a device sends with each vital the default Thresholds cover. */
const UNIT_OF: Readonly<Record<string, string>> = {
	'Heart rate': '/min',
	SpO2: '%',
	'Respiratory rate': '/min',
	'Systolic blood pressure': 'mm[Hg]',
	'Body temperature': 'Cel',
};

/**
 * A FHIR Observation the way a device gateway sends it: a number with its unit is a `valueQuantity`, anything else
 * (text, or a vital with no known unit) is a `valueString`, which carries no unit and so is never classified.
 */
export function observationBody(
	patientId: string,
	code: string,
	value: string,
	unit: string | undefined = UNIT_OF[code],
) {
	const quantity = unit !== undefined && /^-?\d+(\.\d+)?$/.test(value);
	return {
		resourceType: 'Observation',
		status: 'final',
		code: { text: code },
		subject: { reference: `Patient/${patientId}` },
		effectiveDateTime: new Date().toISOString(),
		...(quantity ? { valueQuantity: { value: Number(value), unit } } : { valueString: value }),
	};
}
