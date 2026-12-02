#!/usr/bin/env node
// Stage 5: publish the rebuilt site and print its URL.
//
//   node src/deploy.mjs runs/<host> [--prod]
//
// Spike version: builds locally and uploads the static output with the Vercel
// CLI as a preview deployment. Needs `npx vercel login` once, or VERCEL_TOKEN.
// Production version: create a repository per artist under Portable's GitHub
// organisation, create a Vercel project linked to it through the Vercel API,
// and let pushes deploy; the preview URL is what onboarding shows side by side.

import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const run = path.resolve(process.argv[2] || '');
if (!process.argv[2]) {
  console.error('usage: node src/deploy.mjs runs/<host> [--prod]');
  process.exit(1);
}
const siteDir = path.join(run, 'site');
const name = `portable-${path.basename(run).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;

execFileSync('npm', ['run', 'build'], { cwd: siteDir, stdio: 'inherit' });

const args = ['vercel@latest', 'deploy', path.join(siteDir, 'dist'), '--yes', '--name', name];
if (process.argv.includes('--prod')) args.push('--prod');
if (process.env.VERCEL_TOKEN) args.push('--token', process.env.VERCEL_TOKEN);
const url = execFileSync('npx', args, { cwd: siteDir, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim().split('\n').pop();

await writeFile(path.join(run, 'deploy.json'), JSON.stringify({ url, name, deployedAt: new Date().toISOString() }, null, 2));
console.log(`deployed: ${url}`);
