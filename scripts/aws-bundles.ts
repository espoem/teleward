// Builds the two Lambda code directories the CDK app uploads: `node scripts/aws-bundles.ts <outDir>`.
//   <outDir>/pre-token  the Cognito pre-token-generation handler (index.mjs and scopes.mjs)
//   <outDir>/functions  the two handlers, each bundled with its dependencies into one ES module
// The AWS SDK stays external: the Node.js Lambda runtime ships it. Output is build output (git-ignored).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { preTokenGenerationFiles } from './pre-token-bundle.ts';

const root = resolve(import.meta.dirname, '..');
const outDir = resolve(process.argv[2] ?? join(root, 'infra/cdk/.build'));

rmSync(outDir, { recursive: true, force: true });

const preToken = join(outDir, 'pre-token');
mkdirSync(preToken, { recursive: true });
for (const [name, content] of Object.entries(preTokenGenerationFiles())) writeFileSync(join(preToken, name), content);

await build({
	absWorkingDir: root,
	// The handler names the CDK stack uses: `alert-notifier/handler.handler` and `directory-consumer/handler.handler`.
	entryPoints: {
		'alert-notifier/handler': 'apps/functions/src/alert-notifier/handler.ts',
		'directory-consumer/handler': 'apps/functions/src/directory-consumer/handler.ts',
	},
	outdir: join(outDir, 'functions'),
	outExtension: { '.js': '.mjs' },
	bundle: true,
	// The workspace package's `main` is its build output, which a fresh checkout (CI, the deploy job) does not have.
	alias: {
		'@teleward/monitoring-protocol': join(root, 'packages/monitoring-protocol/src/index.ts'),
		'@teleward/runtime/otlp': join(root, 'packages/runtime/src/otlp.ts'),
		'@teleward/runtime/trace': join(root, 'packages/runtime/src/trace.ts'),
	},
	platform: 'node',
	format: 'esm',
	target: 'node24',
	// `pg-native` is an optional require of `pg` that is not installed.
	external: ['@aws-sdk/*', 'pg-native'],
	// Bundled CommonJS dependencies (pg) call `require`, which an ES module does not define.
	banner: {
		js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
	},
	logLevel: 'warning',
});
console.log(`Wrote ${outDir}/pre-token and ${outDir}/functions`);
