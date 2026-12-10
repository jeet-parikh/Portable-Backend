// The last step of every site, imported or built from scratch: the builder writes the site as its
// own code (agent.mjs), then the preview the artist checks is drawn with it, and what happened is
// written to <run>/theme/build.json, which making a site from the run requires to say ok.
//
//   buildAndDraw({ run, out, budgetUsd, reviews, ...buildSite options }) → the build.json record
//
// <run>/build is the builder's working folder, <run>/theme the code it wrote, <out>/look the preview.
// Throws when the theme can't draw the site at all. A theme that draws it is used even if some
// checks still fail: the artist touches it up by asking.
import { appendFileSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildSite } from './agent.mjs';
import { renderSite, makeRelative } from './render.mjs';

export async function buildAndDraw({ run, out, ...opts }) {
  const r = await buildSite({ siteDir: out, workDir: path.join(run, 'build'), onStep: (s) => console.log(`  ${s}`), ...opts })
    .catch((e) => ({ ok: false, error: String(e.message || e), costUsd: 0 }));
  if (process.env.IMPORT_SPEND_FILE && r.costUsd) appendFileSync(process.env.IMPORT_SPEND_FILE, `${r.costUsd.toFixed(6)}\n`);
  await rm(path.join(run, 'theme'), { recursive: true, force: true });
  if (r.themeDir) await cp(r.themeDir, path.join(run, 'theme'), { recursive: true });
  // The builder's working copies (three more copies of every picture: over 1 GB on a big site)
  // are used by nothing after this. The reviews, screenshots and original captures stay.
  for (const d of ['.check', 'media', 'out']) await rm(path.join(run, 'build', d), { recursive: true, force: true }).catch(() => {});
  // The preview the artist checks before going on, drawn by the theme as the live site will be.
  await rm(path.join(out, 'look'), { recursive: true, force: true });
  let pages = 0, drawError = r.error || (r.themeDir ? null : 'no theme was written');
  if (!drawError) {
    try {
      pages = (await renderSite({ siteDir: out, themeDir: path.join(run, 'theme'), outDir: path.join(out, 'look'), media: false })).pages?.length ?? 1;
      await makeRelative(path.join(out, 'look'));
    } catch (e) { drawError = e.message; }
  }
  const record = { ok: !drawError && pages > 0, checksPassed: r.ok, verdict: r.verdict ?? null, reviewed: r.reviewed ?? 0, costUsd: r.costUsd, seconds: r.seconds, tries: r.tries, failures: r.checks?.failures || [], issues: r.issues || [], error: drawError };
  await mkdir(path.join(run, 'theme'), { recursive: true });
  await writeFile(path.join(run, 'theme', 'build.json'), JSON.stringify(record, null, 1));
  if (!record.ok) throw new Error(`Couldn't build the site: ${String(drawError || 'it draws no pages').slice(0, 300)}`);
  console.log(`  built in ${r.seconds}s for $${r.costUsd}${r.ok ? '' : `; still open: ${record.failures.length} check(s), e.g. ${String(record.failures[0]).slice(0, 160)}`}`);
  return record;
}
