import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: true });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
p.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 300)));
await p.goto('http://localhost:3000/immo', { waitUntil: 'networkidle2' });
const click = (t) => p.evaluate((t) => [...document.querySelectorAll('button')].find((x) => x.textContent?.trim().startsWith(t) && x.offsetParent)?.click(), t);
await click('Filtres'); await new Promise((r) => setTimeout(r, 600));
await p.screenshot({ path: '/tmp/shots/drawer.png' });
// choisir Rabat
await p.evaluate(() => [...document.querySelectorAll('[role=dialog] button[aria-haspopup="listbox"]')][0]?.click()); await new Promise((r) => setTimeout(r, 500));
await p.evaluate(() => [...document.querySelectorAll('[role=option]')].find((o) => o.textContent?.includes('Rabat'))?.click()); await new Promise((r) => setTimeout(r, 1500));
console.log('url', p.url());
await click('Voir les résultats'); await new Promise((r) => setTimeout(r, 1200));
console.log('h1', await p.$eval('h1', (h) => h.textContent));
await p.screenshot({ path: '/tmp/shots/drawer-after.png' });
await b.close();
