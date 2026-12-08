import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
const [root, pg] = process.argv.slice(2);
const s = createServer(async (req, res) => { let f = path.join(root, decodeURIComponent(new URL(req.url,'http://x').pathname)); if ((await stat(f).catch(()=>null))?.isDirectory()) f = path.join(f,'index.html'); if (!(await stat(f).catch(()=>null))?.isFile()) { res.writeHead(404); return res.end(); } res.writeHead(200, {'content-type': f.endsWith('.html')?'text/html':f.endsWith('.css')?'text/css':'application/octet-stream'}); createReadStream(f).pipe(res); }).listen(8990);
const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false }); const p = await c.newPage();
await p.goto('http://127.0.0.1:8990' + pg, { waitUntil: 'load' }); await p.waitForTimeout(800);
console.log(JSON.stringify(await p.evaluate(() => {
  const imgs = [...document.querySelectorAll('img')];
  return { n: imgs.length, sample: imgs.slice(0, 12).map((i) => { const r = i.getBoundingClientRect(); let ch = []; for (let n = i; n; n = n.parentElement) ch.push(n.tagName + '.' + [...n.classList].slice(0,3).join('.')); return { w: Math.round(r.width), h: Math.round(r.height), src: (i.getAttribute('src')||'').slice(0, 60), chain: ch.slice(0, 7).join(' < ') }; }) };
}), null, 1));
await b.close(); s.close();
