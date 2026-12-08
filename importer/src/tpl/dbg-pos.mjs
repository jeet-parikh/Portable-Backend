import { chromium } from 'playwright';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(process.argv[2], { waitUntil: 'load' }); await p.waitForTimeout(1500);
console.log(await p.evaluate(() => [...document.querySelectorAll('[data-pt-list="L0"] > [data-pt-item]')].slice(0, 8).map(e => { const r = e.getBoundingClientRect(); const im = e.querySelector('img'); return `${e.dataset.ptKey} x=${Math.round(r.left)} y=${Math.round(r.top)} w=${Math.round(r.width)} h=${Math.round(r.height)} disp=${getComputedStyle(e).display} img=${(im?.getAttribute('src')||'').slice(-20)} tf=${e.style.transform}`; }).join('\n')));
await b.close();
