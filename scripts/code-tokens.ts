import { extname } from 'node:path';
import ts from 'typescript';

/** What a file says in code, with every comment removed. */
export interface CodeTokens {
	/** TypeScript: identifiers and module specifiers. Other files: the lines, without `#` comments. */
	code: string[];
	/** TypeScript string literals, kept apart because a log message is not use of a technology. */
	literals: string[];
}

const TYPESCRIPT = new Set(['.ts', '.tsx', '.mts', '.cts']);

/**
 * The tokens of `text` that are code. Comments never reach the lists: TypeScript comes through the compiler's
 * syntax tree, which keeps them as trivia, and for YAML, Dockerfiles and shell a line that starts with `#` or the
 * part of a line after ` #` is dropped. JSON has no comments.
 */
export function codeTokens(path: string, text: string): CodeTokens {
	const extension = extname(path);
	if (!TYPESCRIPT.has(extension)) {
		const lines = text
			.split('\n')
			.map((line) => (extension === '.json' ? line : line.replace(/(^|\s)#.*$/, '')).trim())
			.filter(Boolean);
		return { code: lines, literals: [] };
	}
	const source = ts.createSourceFile(
		path,
		text,
		ts.ScriptTarget.Latest,
		true,
		extension === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const tokens: CodeTokens = { code: [], literals: [] };
	const visit = (node: ts.Node): void => {
		if (ts.isIdentifier(node)) tokens.code.push(node.text);
		else if (ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) {
			const specifier = ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent);
			(specifier ? tokens.code : tokens.literals).push(node.text);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return tokens;
}
