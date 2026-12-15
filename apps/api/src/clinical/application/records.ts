import type { Compartment, VersionMatch } from '@teleward/domain';
import type { Page, PageRequest } from '../../shared/paging.js';
import type { ClinicalRepository } from './ports.js';

/** How an update ended. A record nobody holds is `not-found`; one held at another version is `version-mismatch`. */
type UpdateOutcome<Rec> =
	| { outcome: 'updated'; record: Rec }
	| { outcome: 'version-mismatch' }
	| { outcome: 'not-found' };

/** What the interfaces (FHIR, GraphQL) may do with one kind of clinical record. */
export interface Records<Rec extends { id: string }, New, Filter> {
	find(id: string, compartment: Compartment): Promise<Rec | undefined>;
	list(filter: Filter, compartment: Compartment, request: PageRequest): Promise<Page<Rec>>;
	count(filter: Filter, compartment: Compartment): Promise<number>;
	create(values: New): Promise<Rec>;
	update(id: string, values: New, match: VersionMatch, compartment: Compartment): Promise<UpdateOutcome<Rec>>;
}

/**
 * The use cases of one kind of clinical record over its repository. `create` can be replaced when creating the record
 * has more consequences than storing it: a new Observation is also a Ward event and may raise an Alert.
 */
export function recordsOver<Rec extends { id: string }, New, Filter>(
	repository: ClinicalRepository<Rec, New, Filter>,
	create: (values: New) => Promise<Rec> = (values) => repository.insert(values),
): Records<Rec, New, Filter> {
	return {
		find: (id, compartment) => repository.get(id, compartment),
		list: (filter, compartment, request) => repository.page(filter, compartment, request),
		count: (filter, compartment) => repository.count(filter, compartment),
		create,
		async update(id, values, match, compartment) {
			const record = await repository.update(id, values, match, compartment);
			if (record) return { outcome: 'updated', record };
			// The update found no row at that id and version: tell a stale version from a missing/out-of-compartment record.
			return (await repository.exists(id, compartment)) ? { outcome: 'version-mismatch' } : { outcome: 'not-found' };
		},
	};
}
