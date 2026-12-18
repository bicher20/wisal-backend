import { browser, slug } from './lib-audit.mjs';
const BASE = 'http://localhost:3100';
const s = await slug();
const b = await browser();
for (const [w, h, label] of [[390, 844, 'mobile'], [1440, 1000, 'ordi']]) {
  for (const path of ['/', '/immo', `/immo/annonce/${s}`, '/connexion', '/inscription']) {
    const p = await b.newPage();
    await p.setViewport({ width: w, height: h });
    const cdp = await p.createCDPSession();
    await cdp.send('Network.enable');
    if (label === 'mobile') { await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }); }
    const bytes = { script: 0, image: 0, font: 0, stylesheet: 0, document: 0, other: 0 };
    const types = new Map();
    cdp.on('Network.responseReceived', (e) => types.set(e.requestId, e.type.toLowerCase()));
    cdp.on('Network.loadingFinished', (e) => { const t = types.get(e.requestId) ?? 'other'; bytes[t in bytes ? t : 'other'] += e.encodedDataLength; });
    await p.evaluateOnNewDocument(() => { window.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await p.goto(BASE + path, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 1000));
    const m = await p.evaluate(() => ({ lcp: Math.round(window.__lcp), cls: window.__cls.toFixed(3), fcp: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0) }));
    const kb = (n) => Math.round(n / 1024);
    console.log(`${label.padEnd(6)} ${path.slice(0, 40).padEnd(40)} FCP ${String(m.fcp).padStart(5)}ms  LCP ${String(m.lcp).padStart(5)}ms  CLS ${m.cls}  JS ${kb(bytes.script)}k  img ${kb(bytes.image)}k  font ${kb(bytes.font)}k  css ${kb(bytes.stylesheet)}k  html ${kb(bytes.document)}k`);
    await p.close();
  }
}
await b.close();
