import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: true });
const p = await b.newPage();
p.on('response', (r) => r.status() === 404 && console.log('404', r.url()));
for (const u of ['/finance', '/finance/demande?type=credit&montant=800000&duree=84', '/espace/demandes']) await p.goto('http://localhost:3001' + u, { waitUntil: 'networkidle2' });
await b.close();
