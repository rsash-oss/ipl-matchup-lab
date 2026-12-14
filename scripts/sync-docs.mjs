// scripts/sync-docs.mjs — Cross-platform sync: public/ -> docs/ (recursive).
// docs/ is generated; public/ is the sole source of truth.
// Run with:  node scripts/sync-docs.mjs   (or npm run sync:docs)

import { cp, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const PUBLIC = join(ROOT, 'public');
const DOCS = join(ROOT, 'docs');

async function countFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile()).length;
}

async function main() {
  await rm(DOCS, { recursive: true, force: true });
  await cp(PUBLIC, DOCS, { recursive: true });
  const count = await countFiles(DOCS);
  console.log(`[sync-docs] public/ -> docs/ synced recursively (${count} files)`);
}

main().catch((err) => {
  console.error('[sync-docs] failed:', err.message);
  process.exit(1);
});
