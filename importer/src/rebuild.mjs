#!/usr/bin/env node
// Stage 3: a coding agent restyles the starter until it matches the original.
//
//   node src/rebuild.mjs runs/<host> [--print-prompt]
//
// The agent works inside runs/<host>/site from a measured design brief
// (design.mjs) and checks itself with compare.mjs. --print-prompt writes the prompt and exits, for running
// the same brief through a different agent runner.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent } from './llm.mjs';
import { buildBrief } from './design.mjs';

const importer = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = path.resolve(process.argv[2] || '');
if (!process.argv[2]) {
  console.error('usage: node src/rebuild.mjs runs/<host> [--print-prompt]');
  process.exit(1);
}
await buildBrief(run); // measured design brief + reference images, so the agent starts from facts
const site = JSON.parse(await readFile(path.join(run, 'crawl', 'site.json'), 'utf8'));
const prompt = (await readFile(path.join(importer, 'prompts', 'rebuild.md'), 'utf8'))
  .replaceAll('{{ORIGIN}}', site.origin)
  .replaceAll('{{RUN}}', run)
  .replaceAll('{{IMPORTER}}', importer);
await writeFile(path.join(run, 'rebuild-prompt.md'), prompt);
if (process.argv.includes('--print-prompt')) {
  console.log(path.join(run, 'rebuild-prompt.md'));
  process.exit(0);
}

const t0 = Date.now();
const res = await runAgent({
  prompt,
  cwd: path.join(run, 'site'),
  addDirs: [path.join(run, 'design'), path.join(run, 'crawl'), path.join(run, 'extract'), path.join(run, 'compare')],
});
await writeFile(path.join(run, 'rebuild-result.json'), JSON.stringify(res, null, 2));
console.log(`rebuild ${res.ok ? 'finished' : 'FAILED'} in ${Math.round((Date.now() - t0) / 1000)}s, ${res.turns} turns, $${res.costUsd.toFixed(2)}\n\n${res.summary}`);
