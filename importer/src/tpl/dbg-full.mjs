import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(process.argv[2], { waitUntil: 'load' }); await p.waitForTimeout(1500);
await p.screenshot({ path: process.argv[3], fullPage: true });
console.log(await p.evaluate(() => [...document.querySelectorAll('[data-pt-list] > *')].filter(e=>e.dataset.ptItem||e.dataset.ptPart||e.dataset.ptPlace).map(e => `${e.dataset.ptItem||''}${e.dataset.ptPart?'p'+e.dataset.ptPart:''} ${e.dataset.ptKey?.slice(-6)||''} ${getComputedStyle(e).gridArea}`).join('\n')));
await b.close();
