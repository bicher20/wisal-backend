import { browser, slug } from './lib-audit.mjs';
const s = await slug();
const b = await browser();
for (const path of [`/immo/annonce/${s}`, '/inscription']) {
  const p = await b.newPage();
  await p.setViewport({ width: 390, height: 844 });
  await p.evaluateOnNewDocument(() => { window.__shifts = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shifts.push({ v: e.value.toFixed(3), t: Math.round(e.startTime), src: (e.sources || []).map((s) => { const n = s.node; return n ? `${n.nodeName}.${(n.className?.toString?.() || '').slice(0, 70)} ${s.previousRect.y}→${s.currentRect.y} h${s.previousRect.height}→${s.currentRect.height}` : '?'; }) }); }).observe({ type: 'layout-shift', buffered: true }); });
  await p.goto('http://localhost:3100' + path, { waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 1500));
  console.log('==', path); for (const x of await p.evaluate(() => window.__shifts)) console.log(x.v, x.t + 'ms', x.src.join(' | '));
  await p.close();
}
await b.close();
