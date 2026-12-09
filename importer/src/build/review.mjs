// A second pair of eyes on a built site: each page of the original next to the same page as
// built, on desktop and phone, judged by the model as someone who knows the original would see
// them. The differences come back ranked, for the builder to fix in the same run.
//
//   reviewSite({ workDir, outDir, browser, shoot, serve }) ->
//     { verdict: 'close'|'recognizable'|'off', issues: [{ importance, page, device, what, fix }], costUsd }
//
// Side-by-sides are kept in <workDir>/review/<n>-<device>.png (left: original, right: built), so
// the builder can open them.

import Anthropic from '@anthropic-ai/sdk';
import sharp from 'sharp';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MODEL = 'claude-opus-5-5';
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const WIDTH = { desktop: 640, phone: 300 };
const MAX_H = { desktop: 1100, phone: 1300 };

/** Original on the left, built on the right, at the same scale, with a bar between. */
async function sideBySide(orig, built, device) {
  const w = WIDTH[device];
  const fit = async (buf) => {
    const img = await sharp(buf).resize({ width: w }).png().toBuffer();
    const m = await sharp(img).metadata();
    return sharp(img).extract({ left: 0, top: 0, width: w, height: Math.min(m.height, MAX_H[device]) }).png().toBuffer({ resolveWithObject: true });
  };
  const a = await fit(orig), b = await fit(built);
  const h = Math.max(a.info.height, b.info.height), gap = 12;
  return sharp({ create: { width: w * 2 + gap, height: h, channels: 3, background: '#ff00ff' } })
    .composite([{ input: a.data, left: 0, top: 0 }, { input: b.data, left: w + gap, top: 0 }])
    .jpeg({ quality: 78 }).toBuffer();
}

const SYSTEM = `You review a website an AI built to look like an artist's existing portfolio site. Each image puts one page side by side: LEFT is the original live site, RIGHT is the rebuild, at the same scale, divided by a magenta bar. You get the home page and a few others, on desktop and on phone.

The goal: someone who knows the original site should feel the rebuild is the same site. Find every difference such a person would notice, most important first: layout and arrangement (columns, how pictures are placed and sized, what sits beside what, what comes first), the menu (entries, placement, style, folders), typography (font family, size, weight, case, spacing), colours and backgrounds, spacing and margins, headers and footers, missing or extra elements, and anything broken (overlaps, unstyled parts, blank areas, pictures missing).

Not differences, ignore them:
- Shops: carts, prices, buy buttons, "Shop"/"Store" links, checkout, newsletter forms, cookie banners, popups and site-builder badges are left out of the rebuild on purpose.
- Which picture of a slideshow or carousel happens to be showing.
- Blank or half-loaded areas in the ORIGINAL's screenshot (pictures that hadn't loaded yet).
- The phone menu being closed in one and open in the other.

For each difference say what is different and how to fix it, concretely ("titles under each picture are 11px uppercase grey in the original, 16px black in the rebuild", "the original shows 3 pictures per row with 40px gaps, the rebuild 2 per row"). Rank importance: high (changes how the site feels or looks broken), medium (noticeable side by side), low (only on close inspection). Then give a verdict: close (feels like the same site), recognizable (same idea, noticeable differences), off (feels different).

Report with the report tool.`;

const REPORT = {
  name: 'report', description: 'Your review.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['verdict', 'issues'],
    properties: {
      verdict: { type: 'string', enum: ['close', 'recognizable', 'off'] },
      issues: {
        type: 'array', items: {
          type: 'object', additionalProperties: false, required: ['importance', 'page', 'device', 'what', 'fix'],
          properties: { importance: { type: 'string', enum: ['high', 'medium', 'low'] }, page: { type: 'string' }, device: { type: 'string', enum: ['desktop', 'phone', 'both'] }, what: { type: 'string' }, fix: { type: 'string' } },
        },
      },
    },
  },
};

export async function reviewSite({ workDir, browser, shoot, base }) {
  const lines = (await readFile(path.join(workDir, 'original', 'pages.txt'), 'utf8')).trim().split('\n').map((l) => l.split('\t'));
  await mkdir(path.join(workDir, 'review'), { recursive: true });
  const content = [];
  for (const [i, p] of lines) {
    const builtPath = p === '/' ? '/' : p.replace(/\/?$/, '/');
    for (const device of ['desktop', 'phone']) {
      const orig = await readFile(path.join(workDir, 'original', `${i}-${device}.png`)).catch(() => null);
      if (!orig) continue;
      const { buf } = await shoot(browser, base + builtPath, device).catch(() => ({ buf: null }));
      if (!buf) continue;
      const pair = await sideBySide(orig, buf, device);
      await writeFile(path.join(workDir, 'review', `${i}-${device}.jpg`), pair);
      content.push({ type: 'text', text: `Page ${p} on ${device} (review/${i}-${device}.jpg):` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: pair.toString('base64') } });
    }
  }
  if (!content.length) return { verdict: null, issues: [], costUsd: 0 };
  const client = new Anthropic();
  const res = await client.beta.messages.create({
    model: MODEL, max_tokens: 12000, system: SYSTEM, tools: [REPORT],
    messages: [{ role: 'user', content: [...content, { type: 'text', text: 'Review the rebuild against the original and report.' }] }],
    thinking: { type: 'adaptive' },
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
  });
  const u = res.usage;
  const costUsd = +(((u.input_tokens || 0) * PRICE.input + (u.output_tokens || 0) * PRICE.output + (u.cache_read_input_tokens || 0) * PRICE.cacheRead + (u.cache_creation_input_tokens || 0) * PRICE.cacheWrite) / 1e6).toFixed(4);
  const call = res.content.find((b) => b.type === 'tool_use' && b.name === 'report');
  const r = call?.input || { verdict: null, issues: [] };
  await writeFile(path.join(workDir, 'review', `review-${Date.now()}.json`), JSON.stringify({ ...r, costUsd }, null, 1));
  return { verdict: r.verdict || null, issues: Array.isArray(r.issues) ? r.issues : [], costUsd };
}
