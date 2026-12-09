// "Select an area, say what to change". The artist drew a box on a page of their site and wrote
// what they want different there; Claude changes the site, using four tools:
//   read_data   one work / project / page / the account, as stored
//   set_data    change one field of the data (text, order, hidden, …); only fields Portable knows
//   edit_theme  replace exact text in one of the theme's files (look and layout)
//   preview     draw the site again and screenshot the same view, to check the result
// Content goes into the data; look into the theme, which never holds content. After a change to
// the theme the result is always looked at before finishing: if Claude didn't preview it, the
// server does and shows it.
//
//   askChange({ dir, ask, shots, shoot, draw, onStep }) → { summary, changed, usage, costUsd, turns }
//     dir    the site's folder: site.json and theme/ (changed in place; the caller keeps a snapshot)
//     ask    { path, message, rect: {x,y,w,h}, viewport: {width,height}, scrollY, elements }
//     shots  { selection, screen }: PNGs of the view before the change
//     shoot  () → { selection, screen } after drawing again
//     draw   () draws the site; throws with the error when the theme fails
import Anthropic from '@anthropic-ai/sdk';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeSite } from '../portable-site.mjs';

export const MODEL = 'claude-opus-5-5';
const MAX_TURNS = 14;
// $ per million tokens (Claude Opus 5.5): input, output, cache read, cache write (5 min)
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

const SYSTEM = `You change an artist's portfolio website for them. They selected part of a page and wrote what they want changed there. You get a screenshot of their selection, a screenshot of the whole screen they were looking at, the page elements inside the selection, the site's theme code and an outline of its data.

How the site works: the theme (render.mjs, CSS, JS) draws every page from the data (site.json). The theme holds no content: names, titles, captions, text, labels, links, pictures and order all live in the data.
- A change to words, order, what is shown or hidden: change the data (set_data). Never write content into the theme. If the data has no field for what they want, say so rather than inventing one.
- A change to how things look or are arranged (size, spacing, font, colour, columns, alignment): change the theme (edit_theme). Keep it driven by the data: loops stay loops, any number of works must still work. Make the narrowest change that does what they asked: if they point at one thing, change that thing, not every page, unless what they ask is clearly site-wide.
- Elements carry marks: data-pt-key="work:<id>" or "project:<id>" (an item), data-pt-list (a list), data-pt-field="<kind>:<id>.<field>" (one field). Use them to find what was selected.

- New works and pictures are added in Portable's studio ("Upload work"), not here: if they ask to add a piece, change nothing and tell them to use Upload work. Portable doesn't sell things: don't add carts, prices, buy buttons or checkout.

After changing anything, call preview to see the result and fix what's wrong. Stop when the selection looks the way they asked. If the request can't be done (it needs a new picture, or is unclear), change nothing and say so.

Finish with one or two plain sentences to the artist saying what you changed. If the change shows anywhere besides what they selected (other pages, every project, phones), say where.`;

const TOOLS = [
  { name: 'read_data', description: 'Read one item of the site data as stored. target: "work:<id>", "project:<id>", "page:<id>", "account", "links", "home" (the home order), "menu", "labels", "homeSections".', input_schema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'], additionalProperties: false } },
  { name: 'set_data', description: 'Set one field of the data. target as in read_data. field: the field name ("title", "caption", "statement", "blocks", "works", "hidden", "year", "location", …), or "" to replace the whole target when it is a list or map ("home", "menu", "labels", "homeSections"). value: the new JSON value. Only fields Portable knows are kept; an unknown field is an error.', input_schema: { type: 'object', properties: { target: { type: 'string' }, field: { type: 'string' }, value: {} }, required: ['target', 'field', 'value'], additionalProperties: false } },
  { name: 'edit_theme', description: 'Replace exact text in one theme file (render.mjs, style.css, script.js). old_text must occur exactly once in the file.', input_schema: { type: 'object', properties: { file: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['file', 'old_text', 'new_text'], additionalProperties: false } },
  { name: 'preview', description: 'Draw the site again and screenshot the same view: returns the selected area and the screen as they look now, or the error.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
];

const img = (buf) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: buf.toString('base64') } });
const clip = (s, n = 80) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');

/** An outline of the data: enough to find things, small enough to send every time. */
function outline(site) {
  const works = new Map(site.works.map((w) => [w.id, w]));
  return JSON.stringify({
    account: Object.fromEntries(Object.entries(site.account || {}).map(([k, v]) => [k, typeof v === 'string' ? clip(v, 200) : v])),
    home: site.home,
    homeSections: (site.homeSections || []).map((b, i) => `${i} ${b.type}: ${clip(b.text || b.title)}`),
    menu: site.menu, labels: site.labels,
    projects: site.projects.map((p) => ({ id: p.id, title: p.title, hidden: p.hidden || undefined, statement: p.statement.map((s) => clip(s)), works: p.works.map((id) => { const w = works.get(id); return [id, clip(w?.title, 40), w?.hidden ? 'hidden' : ''].filter(Boolean).join(' | '); }) })),
    pages: site.pages.map((p) => ({ id: p.id, title: p.title, blocks: p.blocks.map((b, i) => `${i} ${b.type}: ${clip(b.text || b.title || (b.items || []).map((x) => x.text).join(', '))}`) })),
    links: site.links,
  }, null, 1);
}

const LISTS = ['home', 'menu', 'labels', 'homeSections'];
function locate(site, target) {
  const [kind, id] = String(target).split(/:(.*)/s);
  if (kind === 'work') return site.works.find((w) => w.id === id);
  if (kind === 'project') return site.projects.find((p) => p.id === id);
  if (kind === 'page') return site.pages.find((p) => p.id === id);
  if (kind === 'account') return site.account;
  if (kind === 'links') return site.links;
  if (LISTS.includes(kind)) return site[kind];
  return undefined;
}

/** Set a field, and keep it only if Portable's format keeps it. */
function setField(site, { target, field, value }) {
  const next = structuredClone(site);
  if (LISTS.includes(target) && !field) next[target] = value;
  else {
    const x = locate(next, target);
    if (!x || Array.isArray(x)) return { error: `no ${target}` };
    if (['id', 'photo', 'createdAt', 'project'].includes(field)) return { error: 'that field cannot be changed here' };
    x[field] = value;
  }
  let clean;
  try { clean = normalizeSite(next); } catch (e) { return { error: `that doesn't fit Portable's format: ${e.message}` }; }
  const got = LISTS.includes(target) && !field ? clean[target] : locate(clean, target)?.[field];
  if (got === undefined) return { error: `"${field || target}" isn't a field Portable keeps for ${target}. Use one of: ${Object.keys(locate(clean, target) || {}).join(', ')}` };
  return { site: clean, kept: JSON.stringify(got) === JSON.stringify(value) ? null : got };
}

export async function askChange({ dir, ask, shots, shoot, draw, onStep = () => {} }) {
  const client = new Anthropic();
  const siteFile = path.join(dir, 'site.json');
  let site = JSON.parse(await readFile(siteFile, 'utf8'));
  const themeDir = path.join(dir, 'theme');
  const files = (await readdir(themeDir)).filter((f) => /\.(mjs|js|css)$/.test(f) && f !== 'portable.mjs').sort();
  const theme = (await Promise.all(files.map(async (f) => `--- ${f} ---\n${await readFile(path.join(themeDir, f), 'utf8')}`))).join('\n\n');

  let changed = false, themeUnseen = false, forcedLook = false;
  const preview = async () => {
    onStep('Checking the result…');
    try { await draw(); } catch (e) { return { error: 'the site failed to draw: ' + String(e.message || e).slice(0, 2000) }; }
    themeUnseen = false;
    const s = await shoot();
    return [{ type: 'text', text: 'The selected area now (first) and the screen (second):' }, img(s.selection), img(s.screen)];
  };
  const run = async (name, input) => {
    if (name === 'read_data') { const x = LISTS.includes(input.target) ? site[input.target] : locate(site, input.target); return x === undefined ? { error: 'not found' } : JSON.stringify(x, null, 1); }
    if (name === 'set_data') {
      const r = setField(site, input);
      if (r.error) return { error: r.error };
      site = r.site;
      await writeFile(siteFile, JSON.stringify(site));
      changed = true; onStep('Changing the content…');
      return r.kept == null ? 'done' : `saved as ${JSON.stringify(r.kept).slice(0, 2000)} (Portable's format adjusted it)`;
    }
    if (name === 'edit_theme') {
      if (!files.includes(input.file)) return { error: `no such theme file; files: ${files.join(', ')}` };
      const f = path.join(themeDir, input.file);
      const text = await readFile(f, 'utf8');
      const n = text.split(input.old_text).length - 1;
      if (n !== 1) return { error: `old_text occurs ${n} times in ${input.file}; it must occur exactly once` };
      await writeFile(f, text.replace(input.old_text, () => input.new_text));
      changed = true; themeUnseen = true; onStep('Changing the design…');
      return 'done';
    }
    if (name === 'preview') return preview();
    return { error: 'unknown tool' };
  };

  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: `Theme files:\n\n${theme}\n\nData outline (read_data for the full item):\n${outline(site)}`, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Page: ${ask.path} (screen ${ask.viewport.width}×${ask.viewport.height}, scrolled ${Math.round(ask.scrollY || 0)}px). The artist selected the area x=${Math.round(ask.rect.x)}, y=${Math.round(ask.rect.y)}, ${Math.round(ask.rect.w)}×${Math.round(ask.rect.h)} px of the screen.\nElements in the selection:\n${JSON.stringify(ask.elements || [], null, 1).slice(0, 20000)}\n\nThe selection (first) and the whole screen (second):` },
      img(shots.selection), img(shots.screen),
      { type: 'text', text: `What the artist wants:\n${String(ask.message).slice(0, 2000)}` },
    ],
  }];
  onStep('Looking at your selection…');
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const done = (summary, turns) => ({ summary, changed, usage, turns, costUsd: +((usage.input * PRICE.input + usage.output * PRICE.output + usage.cacheRead * PRICE.cacheRead + usage.cacheWrite * PRICE.cacheWrite) / 1e6).toFixed(4) });
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await client.beta.messages.create({
      model: MODEL, max_tokens: 16000, system: SYSTEM, tools: TOOLS, messages,
      thinking: { type: 'adaptive' },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    });
    usage.input += res.usage.input_tokens; usage.output += res.usage.output_tokens; usage.cacheRead += res.usage.cache_read_input_tokens || 0; usage.cacheWrite += res.usage.cache_creation_input_tokens || 0;
    if (res.stop_reason === 'refusal') return done('I couldn’t make that change.', turn + 1);
    messages.push({ role: 'assistant', content: res.content });
    const calls = res.content.filter((b) => b.type === 'tool_use');
    if (!calls.length) {
      // A design change nobody looked at: show it, once, before finishing.
      if (themeUnseen && !forcedLook) {
        forcedLook = true;
        const look = await preview();
        messages.push({ role: 'user', content: Array.isArray(look) ? [...look, { type: 'text', text: 'This is how it looks after your change. If it is what the artist asked for, reply with your summary again; otherwise fix it.' }] : [{ type: 'text', text: `After your change, ${look.error}. Fix it.` }] });
        continue;
      }
      const summary = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (changed) await draw();
      return done(summary || 'Done.', turn + 1);
    }
    const results = [];
    for (const c of calls) {
      let out;
      try { out = await run(c.name, c.input); } catch (e) { out = { error: String(e.message || e) }; }
      const isErr = out && typeof out === 'object' && !Array.isArray(out) && out.error;
      results.push({ type: 'tool_result', tool_use_id: c.id, content: isErr ? out.error : out, ...(isErr ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  if (changed) await draw();
  return done('I made some changes but ran out of steps before checking them all. Have a look.', MAX_TURNS);
}
