// The only file that imports @espoem/proxyloom-contracts. The package is not published to GitHub
// Packages yet and workspace:* resolves to the vendored copy in packages/proxyloom-contracts. When
// contracts-v0.1.0 is published, the swap is one edit in apps/functions/package.json and the
// vendored package is deleted; nothing else in the consumer changes.
export { providerUpsertedV1Schema } from '@espoem/proxyloom-contracts';
export type { ProviderUpsertedEvent } from '@espoem/proxyloom-contracts';
