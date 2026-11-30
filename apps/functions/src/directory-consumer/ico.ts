/**
 * Czech IČO check digit (CSU modulo 11), the algorithm behind the contract's `x-checksum: ico-mod11`.
 * No maintained, permissively licensed TypeScript library covers it (libraries.md), so it stays here.
 */
export function isValidIco(value: string): boolean {
	if (!/^[0-9]{8}$/.test(value)) return false;
	let sum = 0;
	for (let index = 0; index < 7; index += 1) sum += Number(value[index]) * (8 - index);
	const remainder = sum % 11;
	const expected = remainder === 0 ? 1 : remainder === 1 ? 0 : 11 - remainder;
	return Number(value[7]) === expected;
}
