import { fetchDirectoryList } from '~/directory/api';

export async function loader() {
	const base = process.env.PUBLIC_BASE_URL ?? 'https://teleward.example';
	const locales = ['en', 'cs'] as const;
	let urls = '';
	for (const locale of locales) {
		urls += `<url><loc>${base}/${locale}/directory</loc></url>\n`;
	}
	try {
		const result = await fetchDirectoryList({});
		for (const item of result.items) {
			for (const locale of locales) {
				urls += `<url><loc>${base}/${locale}/directory/${item.id}</loc></url>\n`;
			}
		}
	} catch {
		// ignore
	}
	const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>`;
	return new Response(xml, { headers: { 'Content-Type': 'application/xml' } });
}

export default function Sitemap() {
	return null;
}
