export interface DirectoryProvider {
	id: string;
	naturalKey: string;
	name: string;
	legalName: string | null;
	providerType: string;
	specialties: string[];
	careForms: string[];
	address: {
		region: string;
		district: string;
		municipality: string;
		postalCode: string;
		street: string | null;
		houseNumber: string | null;
		countryCode: string;
	};
	geo: { latitude: number; longitude: number } | null;
	contacts: { phone: string | null; email: string | null; website: string | null };
	attribution: { sourceName: string; sourceUrl: string | null; licence: string; retrievedAt: string };
}

export interface DirectoryListResult {
	items: DirectoryProvider[];
	total: number;
}

const API_BASE = (typeof process !== 'undefined' && process.env?.DIRECTORY_API_URL) || 'http://localhost:3000';

export async function fetchDirectoryList(params: {
	search?: string;
	specialty?: string;
	municipality?: string;
	signal?: AbortSignal;
}): Promise<DirectoryListResult> {
	const url = new URL(`${API_BASE}/directory/providers`);
	if (params.search) url.searchParams.set('search', params.search);
	if (params.specialty) url.searchParams.set('specialty', params.specialty);
	if (params.municipality) url.searchParams.set('municipality', params.municipality);
	try {
		const res = await fetch(url, { signal: params.signal });
		if (!res.ok) return { items: [], total: 0 };
		return (await res.json()) as DirectoryListResult;
	} catch {
		return { items: [], total: 0 };
	}
}

export async function fetchDirectoryDetail(id: string, signal?: AbortSignal): Promise<DirectoryProvider | null> {
	try {
		const res = await fetch(`${API_BASE}/directory/providers/${encodeURIComponent(id)}`, { signal });
		if (!res.ok) return null;
		return (await res.json()) as DirectoryProvider;
	} catch {
		return null;
	}
}
