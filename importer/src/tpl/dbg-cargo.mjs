import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
await p.goto(process.argv[2], { waitUntil: 'load' }); await p.waitForTimeout(3000);
await p.evaluate(async () => { for (let y = 0; y < 2400; y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 300)); } scrollTo(0, 0); });
await p.waitForTimeout(3000);
console.log(JSON.stringify(await p.evaluate(() => { const roots = [document]; for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  return roots.flatMap((r) => [...r.querySelectorAll('img')]).slice(0, 6).map((i) => { const b = i.getBoundingClientRect(); const cs = getComputedStyle(i); return { src: i.currentSrc.slice(0, 70), ok: i.complete, nw: i.naturalWidth, top: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), op: cs.opacity, vis: cs.visibility }; }); }), null, 1));
await p.screenshot({ path: process.argv[3] }); await b.close();
