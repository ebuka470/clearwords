/**
 * ClearWords Yoruba stable audio ID migration.
 *
 * Safe by default: this script only previews the plan unless --execute is supplied.
 * It copies legacy objects to stable-ID paths; it never moves or deletes originals.
 *
 * Setup:
 *   npm install @supabase/supabase-js
 *   export SUPABASE_URL="https://megxgmsivslzdxaqxxpl.supabase.co"
 *   export SUPABASE_SERVICE_ROLE_KEY="..."
 *   node scripts/migrate-yoruba-audio.mjs
 *
 * Execute:
 *   node scripts/migrate-yoruba-audio.mjs --execute
 */

import { readFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';

const MANIFEST_PATH = new URL('../data/yoruba-audio-migration-manifest.json', import.meta.url);
const execute = process.argv.includes('--execute');

const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl) {
  console.error('Missing SUPABASE_URL.');
  process.exit(1);
}
if (execute && !serviceRoleKey) {
  console.error('Missing SUPABASE_SERVICE_ROLE_KEY. Add it as a GitHub Actions repository secret before executing.');
  process.exit(1);
}

const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
const urlProjectRef = new URL(supabaseUrl).hostname.split('.')[0];

if (urlProjectRef !== manifest.projectRef) {
  console.error(`Project mismatch. Manifest: ${manifest.projectRef}; URL: ${urlProjectRef}.`);
  process.exit(1);
}

if (manifest.bucket !== 'audio' || manifest.rules?.preserveLegacyFiles !== true ||
    manifest.rules?.overwriteExistingDestinations !== false ||
    manifest.rules?.ambiguousSourcesMustNotBeCopied !== true) {
  console.error('Manifest safety rules do not match the expected migration policy.');
  process.exit(1);
}

const eligible = manifest.items.filter(item =>
  ['COPY_TO_STABLE_ID', 'COPY_SAME_SOURCE_TO_STABLE_ID'].includes(item.action)
);

const held = manifest.items.filter(item => item.action === 'HOLD_FOR_AUDIO_IDENTIFICATION');

if (eligible.some(item => !item.sourceExists || item.sourceGroupHasDifferentText)) {
  console.error('Unsafe manifest entry detected in the copy set. Aborting.');
  process.exit(1);
}

console.log(`Project: ${manifest.projectRef}`);
console.log(`Bucket: ${manifest.bucket}`);
console.log(`Eligible stable-ID copies: ${eligible.length}`);
console.log(`Held for audio identification: ${held.length}`);
console.log('Legacy originals: preserved; no delete or move operations are used.');

if (!execute) {
  console.log('\nDRY RUN ONLY. No Storage objects were changed.');
  console.log('Review the manifest, then rerun with --execute to perform the copies.');
  process.exit(0);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let copied = 0;
let skipped = 0;
let failed = 0;

for (const item of eligible) {
  // Check the destination immediately before copying. Never intentionally replace
  // an existing stable-ID object.
  const slash = item.destinationPath.lastIndexOf('/');
  const folder = slash >= 0 ? item.destinationPath.slice(0, slash) : '';
  const filename = item.destinationPath.slice(slash + 1);

  const { data: beforeCopy, error: precheckError } = await supabase.storage
    .from(manifest.bucket)
    .list(folder, { search: filename, limit: 100 });

  if (precheckError) {
    console.error(`PRECHECK FAILED: ${item.destinationPath}: ${precheckError.message}`);
    failed++;
    continue;
  }

  if (beforeCopy?.some(file => file.name === filename)) {
    console.log(`SKIP existing destination: ${item.destinationPath}`);
    skipped++;
    continue;
  }

  const { error } = await supabase.storage
    .from(manifest.bucket)
    .copy(item.sourcePath, item.destinationPath);

  if (error) {
    console.error(`FAIL ${item.sourcePath} -> ${item.destinationPath}: ${error.message}`);
    failed++;
    continue;
  }

  // Verify the new object is visible in Storage before counting it as copied.
  const { data: listed, error: listError } = await supabase.storage
    .from(manifest.bucket)
    .list(folder, { search: filename, limit: 100 });

  if (listError || !listed?.some(file => file.name === filename)) {
    console.error(`VERIFY FAILED: ${item.destinationPath}${listError ? ` (${listError.message})` : ''}`);
    failed++;
    continue;
  }

  console.log(`COPIED: ${item.destinationPath}`);
  copied++;
}

console.log('\nMigration run complete.');
console.log(`Copied and verified: ${copied}`);
console.log(`Skipped existing: ${skipped}`);
console.log(`Failed or unverified: ${failed}`);
console.log(`Held for identification: ${held.length}`);
console.log('Legacy originals were not deleted.');
if (failed > 0) process.exitCode = 1;
