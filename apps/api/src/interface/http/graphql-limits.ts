import { GraphQLError, Kind, type SelectionSetNode, type ValidationContext, type ValidationRule } from 'graphql';

// A validation rule that bounds the depth and the field count of an operation. graphql-armor does the same but
// pins graphql 16 as a hard dependency, which would install a second graphql next to ours (17) and break
// instanceof checks. Persisted operations (the production mode) already close the door to arbitrary queries; this
// rule bounds what a persisted or development operation may cost.

interface Measure {
	depth: number;
	fields: number;
}

export interface ComplexityLimits {
	maxDepth: number;
	maxFields: number;
}

export function complexityLimit({ maxDepth, maxFields }: ComplexityLimits): ValidationRule {
	return (context: ValidationContext) => {
		// Fragments are measured once each, so a chain of fragments that each spread the next twice stays cheap.
		const fragments = new Map<string, Measure>();
		const open = new Set<string>();

		function measure(selectionSet: SelectionSetNode): Measure {
			const total: Measure = { depth: 0, fields: 0 };
			for (const selection of selectionSet.selections) {
				let part: Measure;
				if (selection.kind === Kind.FIELD) {
					const child = selection.selectionSet ? measure(selection.selectionSet) : { depth: 0, fields: 0 };
					part = { depth: 1 + child.depth, fields: 1 + child.fields };
				} else if (selection.kind === Kind.INLINE_FRAGMENT) {
					part = measure(selection.selectionSet);
				} else {
					const name = selection.name.value;
					const fragment = context.getFragment(name);
					// An unknown or cyclic fragment is another rule's error; it adds nothing here.
					if (!fragment || open.has(name)) continue;
					let known = fragments.get(name);
					if (!known) {
						open.add(name);
						known = measure(fragment.selectionSet);
						open.delete(name);
						fragments.set(name, known);
					}
					part = known;
				}
				total.depth = Math.max(total.depth, part.depth);
				total.fields += part.fields;
			}
			return total;
		}

		return {
			OperationDefinition(operation) {
				const { depth, fields } = measure(operation.selectionSet);
				if (depth > maxDepth) {
					context.reportError(
						new GraphQLError(`The operation is nested deeper than ${maxDepth} levels.`, { nodes: operation }),
					);
				}
				if (fields > maxFields) {
					context.reportError(
						new GraphQLError(`The operation selects more than ${maxFields} fields.`, { nodes: operation }),
					);
				}
			},
		};
	};
}
