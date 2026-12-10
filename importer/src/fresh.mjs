#!/usr/bin/env node
// A site for an artist who has none: their name, pictures and notes become a Portable site, built
// as its own code from Portable's design (src/build/starter/) shaped to the notes. The service's
// "Build one" job (service.mjs) runs this the way it runs the importer, and the result has the
// same shape: <run>/portable/site.json and media/, <run>/portable/look/, <run>/theme/.
//
//   node src/fresh.mjs --out <run>
//
// <run>/request.json holds {name, notes, pictures: [{uri, width, height, name}]}, in the order the
// artist gave them; the pictures are already in <run>/portable/media/ (the service saved them).
// Prints "✓ <step>  12.3s" as each step ends, like the importer.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJson, hasApiKey } from './llm.mjs';
import { ALL_SHOWN, normalizeSite } from './portable-site.mjs';

/** A title from a picture's file name, when it reads like one: "Blue hour, 2023.jpg" → Blue hour (2023). */
export function titleFromFile(name) {
  let t = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Cameras, phones, screenshots, exports and copies say nothing about the work.
  if (!t || /^(img|dsc|dscn|dscf|pxl|mvimg|photo|image|screenshot|screen shot|scan|untitled|export|copy|file|whatsapp image|p\d|_mg|gopr|dji)\b/i.test(t)) return { title: '', year: '' };
  if (/^[\d\s\-–.()]+$/.test(t) || /^[a-f0-9-]{16,}$/i.test(t) || t.length > 80) return { title: '', year: '' };
  const year = t.match(/(?:^|[\s,(–-])((?:19|20)\d{2})\)?$/)?.[1] || '';
  if (year) t = t.slice(0, t.lastIndexOf(year)).replace(/[\s,(–-]+$/, '');
  t = t.replace(/(^|\s)-(\s|$)/g, ' – ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/[a-z]/i.test(t)) return { title: '', year };
  return { title: t[0].toUpperCase() + t.slice(1), year };
}

const NOTES_SYSTEM = `An artist is making a portfolio website and wrote notes about it. Pull out only the facts they gave about themselves, to show on the site, exactly as they wrote them (fix nothing but obvious typos). Leave a field empty when the notes don't say it; never invent anything. The rest of the notes (how the site should look) is not for you.`;
const NOTES_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['bio', 'location', 'email', 'links', 'seriesTitle', 'about'],
  properties: {
    bio: { type: 'string', description: 'One to three sentences about the artist or their work, in the third or first person as written, for the top of the page. Only if they wrote something like it.' },
    location: { type: 'string', description: 'Where they are based, if said ("Brooklyn, NY").' },
    email: { type: 'string', description: 'An email address to show, if given.' },
    links: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label', 'href'], properties: { label: { type: 'string' }, href: { type: 'string', description: 'A full https:// address' } } }, description: 'Instagram and other sites of theirs, if given. "@name" on Instagram is https://instagram.com/name.' },
    seriesTitle: { type: 'string', description: 'A name for the body of work if they gave one ("the Tidepool paintings"), else empty.' },
    about: { type: 'array', items: { type: 'string' }, description: 'Paragraphs for an About page, only if the notes ask for one and give its words (a longer bio, a statement, a CV). Else empty.' },
  },
};

/** What the notes say about the artist, for the data. Nothing when there are no notes or no model. */
export async function factsFromNotes(notes) {
  const empty = { bio: '', location: '', email: '', links: [], seriesTitle: '', about: [] };
  if (!notes.trim() || !hasApiKey()) return empty;
  try {
    const { data } = await extractJson({ system: NOTES_SYSTEM, schema: NOTES_SCHEMA, prompt: `The artist's notes:\n<notes>\n${notes.slice(0, 4000)}\n</notes>`, model: 'haiku' });
    return { ...empty, ...data };
  } catch (e) {
    console.log(`  notes: kept out of the data (${String(e.message).slice(0, 120)})`);
    return empty;
  }
}

/** The site, in Portable's format: one project holding every picture, shown on the home page. */
export function freshSite({ name, pictures, facts }) {
  const now = new Date().toISOString();
  const works = pictures.map((p, i) => {
    const { title, year } = titleFromFile(p.name);
    return {
      id: `w${String(i + 1).padStart(3, '0')}`, createdAt: now,
      photo: { id: `photo_w${i + 1}`, uri: p.uri, width: p.width, height: p.height },
      kind: 'image', title, year, size: '', material: '', caption: '',
      shown: { ...ALL_SHOWN }, onSite: true, project: 'work',
    };
  });
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(facts.email) ? facts.email : '';
  return normalizeSite({
    source: { url: '', importedAt: now },
    account: { name, bio: facts.bio, location: facts.location },
    site: { design: {}, look: null, order: ['work'] },
    sections: [],
    projects: [{ id: 'work', title: facts.seriesTitle || 'Selected Works', year: '', section: null, statement: [], details: [], cover: works[0]?.id || null, works: works.map((w) => w.id), hidden: false, sourceUrl: '' }],
    works,
    pages: facts.about.length ? [{ id: 'about', title: 'About', blocks: facts.about.map((text) => ({ type: 'text', text })), sourceUrl: '' }] : [],
    links: { email, other: facts.links.filter((l) => /^https:\/\/[^\s]+\.[^\s]+$/.test(l.href)) },
    home: ['work'],
    notes: [],
  });
}

// ---------- run ----------
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const run = path.resolve(at > 0 ? process.argv[at + 1] : '.');
  const out = path.join(run, 'portable');
  const step = async (name, fn) => {
    const t0 = Date.now();
    const r = await fn();
    console.log(`✓ ${name}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return r;
  };
  try {
    const req = JSON.parse(await readFile(path.join(run, 'request.json'), 'utf8'));
    if (!req.pictures?.length) throw new Error('No pictures were added.');
    if (!hasApiKey()) throw new Error('Building the site needs the model (ANTHROPIC_API_KEY), which is unavailable.');
    const facts = await step('read your notes', () => factsFromNotes(req.notes || ''));
    const site = await step('arrange your work', async () => {
      const s = freshSite({ name: req.name, pictures: req.pictures, facts });
      await writeFile(path.join(out, 'site.json'), JSON.stringify(s, null, 2));
      return s;
    });
    console.log(`  ${site.works.length} works${site.works.filter((w) => w.title).length ? `, ${site.works.filter((w) => w.title).length} titled from their file names` : ''}${facts.bio ? ', a few lines about them' : ''}${site.pages.length ? ', an About page' : ''}`);
    await step('build their site', async () => {
      const { buildAndDraw } = await import('./build/finish.mjs');
      await buildAndDraw({ run, out, mode: 'new', notes: req.notes || '', budgetUsd: Number(process.env.NEW_BUILD_MAX_USD || 3), reviews: Number(process.env.NEW_BUILD_REVIEWS || 2), minutes: 25 });
    });
    setTimeout(() => process.exit(0), 3000);
  } catch (e) {
    // The service tells the artist "We couldn't build your site" when it sees this.
    const why = String(e.message || e);
    console.error(/^Couldn't build the site/.test(why) ? why : `Couldn't build the site: ${why}`);
    process.exit(1);
  }
}
