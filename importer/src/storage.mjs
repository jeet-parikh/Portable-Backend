// Where finished imports are kept. Every import is first written to the
// service's own disk (DATA_DIR); a store then keeps it for the product:
//
//   local      nothing more; the service serves it from disk (development)
//   supabase   site.json into the `imports` table, pictures into the `imports`
//              storage bucket under <id>/media/ (see supabase/imports.sql)
//
// Supabase is used when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.
// The service-role key stays on the worker; portable-web reads with its own
// signed-in user under the table's row rules.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export function storageFor(env) {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) return supabase(env.SUPABASE_URL.replace(/\/$/, ''), env.SUPABASE_SERVICE_ROLE_KEY, env.SUPABASE_BUCKET || 'imports');
  return { name: 'local', store: async () => ({ kind: 'local' }) };
}

function supabase(base, key, bucket) {
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  const check = async (res, what) => { if (!res.ok) throw new Error(`${what}: ${res.status} ${(await res.text()).slice(0, 200)}`); };
  async function upload(name, file, type) {
    const res = await fetch(`${base}/storage/v1/object/${bucket}/${name}`, { method: 'POST', headers: { ...headers, 'content-type': type, 'x-upsert': 'true', 'cache-control': '31536000' }, body: await readFile(file) });
    await check(res, `upload ${name}`);
  }
  return {
    name: 'supabase',
    async store(job, dir) {
      const files = (await readdir(path.join(dir, 'media')).catch(() => [])).filter((f) => !f.startsWith('.'));
      // A few at a time: some sites have hundreds of pictures.
      const todo = [...files];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let f; (f = todo.shift()); ) await upload(`${job.id}/media/${f}`, path.join(dir, 'media', f), f.endsWith('.webp') ? 'image/webp' : f.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream');
      }));
      const site = JSON.parse(await readFile(path.join(dir, 'site.json'), 'utf8'));
      const row = {
        id: job.id, url: job.url, requested_by: job.by, site,
        media_base: `${base}/storage/v1/object/public/${bucket}/${job.id}/`,
        cost_usd: job.costUsd, seconds: job.seconds, created_at: new Date(job.createdAt).toISOString(),
      };
      const res = await fetch(`${base}/rest/v1/imports`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
      await check(res, 'save site');
      return { kind: 'supabase', table: 'imports', mediaBase: row.media_base, pictures: files.length };
    },
  };
}
