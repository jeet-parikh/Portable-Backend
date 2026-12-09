// Draws a site with its theme: the theme's render.mjs turns site.json into pages.
//
// The theme is code an AI wrote after reading someone else's website, so it never runs in this
// process. It runs in a separate Node process under the permission model: no network, no child
// processes or workers, no environment variables, reading only the site, the theme and the
// helpers, writing only the output folder, and stopped after a time limit.
//
//   renderSite({ siteDir, themeDir, outDir }) → { pages: ['/', '/about/', …] }
// Pictures are linked from <out>/media (a copy of <site>/media); theme files from <out>/_theme/.
import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
export const HELPERS = path.join(here, 'portable.mjs');

export async function renderSite({ siteDir, themeDir, outDir, timeoutMs = 20000, media = true }) {
  [siteDir, themeDir, outDir] = [siteDir, themeDir, outDir].map((p) => path.resolve(p));
  // the helpers sit next to the theme, so a theme imports './portable.mjs'
  await copyFile(HELPERS, path.join(themeDir, 'portable.mjs'));
  // made here, empty: inside the sandbox the theme can't look at the folders around it
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  // the theme's own files (css, js, fonts) are copied here, not in the sandbox: copying checks
  // the folders around the destination, which the sandbox can't see
  await cp(themeDir, path.join(outDir, '_theme'), { recursive: true, filter: (f) => !/\.(mjs|md|json)$/.test(f) });
  const args = [
    '--permission',
    `--allow-fs-read=${siteDir}`, `--allow-fs-read=${themeDir}`, `--allow-fs-read=${here}`,
    `--allow-fs-read=${outDir}`, `--allow-fs-read=${outDir}/*`, `--allow-fs-write=${outDir}`, `--allow-fs-write=${outDir}/*`,
    '--max-old-space-size=512',
    path.join(here, 'render-child.mjs'), siteDir, themeDir, outDir,
  ];
  const res = await new Promise((ok) => {
    execFile(process.execPath, args, { env: {}, timeout: timeoutMs, maxBuffer: 4 << 20, killSignal: 'SIGKILL' }, (err, stdout, stderr) => ok({ err, stdout, stderr }));
  });
  if (res.err) {
    const why = res.err.killed ? `the theme took longer than ${timeoutMs / 1000}s to draw the site` : String(res.stderr || res.err.message).trim();
    throw new Error(clean(why, themeDir));
  }
  if (media) {
    await rm(path.join(outDir, 'media'), { recursive: true, force: true });
    await cp(path.join(siteDir, 'media'), path.join(outDir, 'media'), { recursive: true }).catch(() => {});
  }
  return JSON.parse(res.stdout);
}

// Error messages without our own paths, short enough to hand back to the model.
const clean = (s, themeDir) => s.split(themeDir + '/').join('').split(here + '/').join('').replace(/\n\s+at .*node:internal.*$/gm, '').slice(0, 3000);

/**
 * A theme links its pages and files from the site's root ("/about/", "/_theme/style.css",
 * "/media/x.webp"), as on the site's own address. Served under a path (/s/<slug>/, the studio's
 * draft, an import's preview, behind any proxy), links are made relative to the page instead:
 * "/about/" seen from /works/ becomes "../about/". `depth`: how many folders deep the file is.
 */
export function relativeLinks(text, depth) {
  const up = depth ? '../'.repeat(depth) : './';
  return text
    // A url() inside a CSS variable is resolved where the variable is used: the theme's stylesheet
    // in /_theme/, one folder down, whatever page sets it.
    .replace(/(--[\w-]+\s*:\s*url\(\s*(?:["']|&#39;|&#x27;|&quot;)?)\/(?!\/)/gi, '$1../')
    .replace(/((?:href|src|action|poster|data-src)\s*=\s*["'])\/(?!\/)/gi, `$1${up}`)
    .replace(/(srcset\s*=\s*["'])([^"']*)/gi, (m, a, v) => a + v.replace(/(^|,\s*)\/(?!\/)/g, `$1${up}`))
    .replace(/url\(\s*(["']|&#39;|&#x27;|&quot;)?\/(?!\/)/gi, (m, q = '') => `url(${q}${up}`);
}

/** Rewrites every page and stylesheet of a drawn site with relative links, for serving under a path. */
export async function makeRelative(outDir) {
  const walk = async (dir, depth) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'media') await walk(f, depth + 1); }
      else if (/\.(html|css)$/i.test(e.name)) await writeFile(f, relativeLinks(await readFile(f, 'utf8'), depth));
    }
  };
  await walk(outDir, 0);
}
