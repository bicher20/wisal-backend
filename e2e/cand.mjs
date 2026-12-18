import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: true });
const p = await b.newPage();
p.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
for (const [w, h, n] of [[1440, 900, 'd'], [390, 844, 'm']]) {
  await p.setViewport({ width: w, height: h, isMobile: w < 600, hasTouch: w < 600 });
  await p.goto('http://localhost:3000/candidats', { waitUntil: 'networkidle2', timeout: 90000 });
  await p.screenshot({ path: `/tmp/shots/candidats-${n}.png`, fullPage: true });
}
const href = await p.$$eval('a', (as) => as.map((a) => a.getAttribute('href')).filter((h) => h?.startsWith('/inscription')));
console.log('liens inscription:', href);
await p.goto('http://localhost:3000' + href[1], { waitUntil: 'networkidle2', timeout: 90000 });
console.log('profil présélectionné:', await p.$eval('button[aria-haspopup="listbox"]', (e) => e.textContent?.trim()));
await b.close();
