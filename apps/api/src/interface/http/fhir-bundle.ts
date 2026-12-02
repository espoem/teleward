import type { Request } from 'express';

export function baseUrl(req: Request): string {
	return `${req.protocol}://${req.get('host')}`;
}

/** The request URL with `_cursor` pointing at the next page; `_count` and the filters stay. */
export function nextUrl(req: Request, base: string, cursor: string): string {
	const url = new URL(req.originalUrl, base);
	url.searchParams.set('_cursor', cursor);
	return url.toString();
}
