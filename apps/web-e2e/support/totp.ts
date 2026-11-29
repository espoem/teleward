import { Secret, TOTP } from 'otpauth';

/** The current six-digit code for a base32 TOTP secret. */
export const totpCode = (secret: string): string => new TOTP({ secret: Secret.fromBase32(secret) }).generate();
