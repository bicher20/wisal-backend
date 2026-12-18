import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: true });
const slug = process.argv[2];
for (const [w, h, tag] of [[390, 844, 'm'], [1440, 900, 'd']]) {
  for (const [u, n] of [['/career', 'liste'], ['/campus', 'campus'], [`/career/${slug}`, 'offre'], ['/career?city=Casablanca', 'filtre']]) {
    const p = await b.newPage();
    await p.setViewport({ width: w, height: h, isMobile: w < 600, hasTouch: w < 600 });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|tile/.test(m.text()) && errs.push(m.text().slice(0, 200)));
    await p.goto('http://localhost:5171' + u, { waitUntil: 'networkidle2', timeout: 180000 });
    await new Promise((r) => setTimeout(r, 800));
    const o = await p.evaluate(() => ({ over: document.documentElement.scrollWidth > innerWidth, h1: document.querySelectorAll('h1').length, zero: [...document.querySelectorAll('main *')].some((e) => e.childNodes.length === 1 && e.textContent === '0' && e.children.length === 0) }));
    console.log(tag, n, JSON.stringify(o), errs.length ? errs : '');
    await p.screenshot({ path: `/tmp/shots/career-${n}-${tag}.png`, fullPage: n === 'campus' });
    await p.close();
  }
}
await b.close();
