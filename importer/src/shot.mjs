#!/usr/bin/env node
// Screenshot the first screen of any URL, the way the crawler sees it:
//   node src/shot.mjs <url> <out.png> [--mobile] [--height 900] [--scroll 0]
// Waits out intro splashes. Useful for eyeballing an original next to a preview.
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const [url, out] = args;
if (!out) { console.error('usage: node src/shot.mjs <url> <out.png> [--mobile] [--height N] [--scroll Y]'); process.exit(1); }
const num = (n, d) => (args.includes(n) ? Number(args[args.indexOf(n) + 1]) : d);
const mobile = args.includes('--mobile');
const viewport = { width: mobile ? 390 : 1440, height: num('--height', mobile ? 844 : 900) };

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport, isMobile: mobile, hasTouch: mobile,
  userAgent: mobile
    ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
    : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
});
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(4500); // intro splashes, fade-ins
  const y = num('--scroll', 0);
  if (y) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(1500); }
  await page.screenshot({ path: out });
  console.log(`${out}: ${viewport.width}x${viewport.height} of ${url}`);
} finally {
  await browser.close();
}
