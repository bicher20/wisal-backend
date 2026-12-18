import { browser } from './lib-audit.mjs';
const b = await browser(); const p = await b.newPage(); await p.setViewport({ width: 1440, height: 1000 });
const bad = new Set();
p.on('response', (r) => { if (r.status() === 404) bad.add(new URL(r.url()).pathname); });
for (const u of ['/', '/immo', '/connexion']) await p.goto('http://localhost:3000' + u, { waitUntil: 'networkidle2' });
console.log([...bad].sort().join('\n')); await b.close();
