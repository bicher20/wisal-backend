// Usage: node shot.mjs <url> <out.png> [width] [height] — capture + logs console/erreurs
import puppeteer from 'puppeteer-core';
const [url, out, w = '1440', h = '1000'] = process.argv.slice(2);
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-gpu'], headless: true });
const p = await b.newPage();
await p.setViewport({ width: +w, height: +h, isMobile: +w < 600, hasTouch: +w < 600, deviceScaleFactor: 1 });
p.on('console', (m) => ['error', 'warn'].includes(m.type()) && console.log(`[${m.type()}]`, m.text().slice(0, 400)));
p.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 3000)));
await p.goto(url, { waitUntil: 'networkidle2', timeout: 30000 }).catch((e) => console.log('[goto]', e.message));
await new Promise((r) => setTimeout(r, 800));
if (out) await p.screenshot({ path: out, fullPage: process.env.FULL === '1' });
await b.close();
