// e2e Wisal Media : liste → article → rubrique, recherche, JSON-LD valide, aucune erreur de page. Usage : node e2e-media.mjs [baseUrl]
import puppeteer from 'puppeteer-core';
import { SITE, CHROME } from './e2e-env.mjs';
const base = process.argv[2] ?? SITE;
const b = await puppeteer.launch({ executablePath: CHROME, args: ['--no-sandbox'], headless: true, protocolTimeout: 600000 });
const errors = [];
const ok = (s) => console.log('✔', s);
// Build de production : les liens préchargés peuvent empêcher « networkidle2 » ; on attend le chargement puis l'hydratation React.
const go = async (p, url) => {
  await p.goto(url, { waitUntil: 'load', timeout: 240000 });
  await p.waitForFunction(() => [...document.querySelectorAll('a,button,input')].some((b) => Object.keys(b).some((k) => k.startsWith('__react'))), { timeout: 120000 });
};
// Next 16 garde la page précédente dans le DOM (masquée) pour un retour instantané : on ne compte que les éléments visibles.
try {
  for (const [w, h, tag] of [[390, 844, 'mob'], [1440, 1000, 'desk']]) {
    const p = await b.newPage();
    await p.setViewport({ width: w, height: h, isMobile: w < 600, hasTouch: w < 600 });
    p.on('pageerror', (e) => errors.push(`[${tag}] pageerror ${e.message.slice(0, 200)}`));
    p.on('console', (m) => m.type() === 'error' && !/401|TUNNEL|403|tile\.openstreetmap|Failed to load resource/.test(m.text()) && errors.push(`[${tag}] console ${m.text().slice(0, 200)}`));
    await go(p, `${base}/media`);
    await p.waitForSelector('h1', { visible: true });
    const cards = await p.$$eval('article a[href^="/media/"]', (as) => as.map((a) => a.getAttribute('href')));
    if (cards.length < 3) throw new Error(`liste : ${cards.length} liens d'article`);
    if (await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error(`débordement horizontal sur /media (${tag})`);
    await p.screenshot({ path: `/tmp/shots/media-list-${tag}.png`, fullPage: true });
    ok(`liste (${tag}) : ${cards.length} articles`);

    // Ouvrir le guide depuis une liste (clic réel) : la première page des Actualités peut ne pas l'afficher quand les
    // contenus d'exemple de seed:demo sont plus récents ; la liste des guides le propose toujours
    if (!(await p.$('a[href="/media/guides/ouvrir-son-cabinet-dentaire-au-maroc"]'))) {
      await go(p, `${base}/media/guides`);
      await p.waitForSelector('a[href="/media/guides/ouvrir-son-cabinet-dentaire-au-maroc"]', { visible: true });
    }
    await p.click('a[href="/media/guides/ouvrir-son-cabinet-dentaire-au-maroc"]');
    await p.waitForFunction(() => location.pathname === '/media/guides/ouvrir-son-cabinet-dentaire-au-maroc' && document.querySelectorAll('article details').length > 0, { timeout: 240000, polling: 500 });
    const h1 = await p.$eval('h1', (e) => e.textContent);
    if (!h1.includes('Ouvrir son cabinet')) throw new Error('titre du guide absent');
    const ld = await p.$$eval('script[type="application/ld+json"]', (s) => s.map((x) => JSON.parse(x.textContent)['@type']));
    if (!['Article', 'BreadcrumbList', 'FAQPage'].every((t) => ld.includes(t))) throw new Error(`JSON-LD incomplet : ${ld}`);
    const lds = await p.$$eval('script[type="application/ld+json"]', (s) => s.map((x) => JSON.parse(x.textContent)));
    const art = lds.find((d) => d['@type'] === 'Article');
    if (art.publisher?.name !== 'Wisal.ma') throw new Error(`éditeur : ${art.publisher?.name}`);
    const crumbs = lds.find((d) => d['@type'] === 'BreadcrumbList').itemListElement;
    if (crumbs.map((c) => c.position).join() !== crumbs.map((_, i) => i + 1).join() || crumbs[2].name !== 'Guides') throw new Error(`fil d'Ariane JSON-LD : ${JSON.stringify(crumbs.map((c) => [c.position, c.name]))}`);
    const faq = await p.$$('article details');
    if (faq.length !== 3) throw new Error(`FAQ : ${faq.length} questions`);
    await faq[0].click();
    if (!(await p.$eval('article details', (d) => d.open))) throw new Error('FAQ ne s’ouvre pas');
    if (await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error(`débordement horizontal sur l'article (${tag})`);
    const textWidth = await p.$eval('article .max-w-\\[68ch\\]', (e) => e.getBoundingClientRect().width);
    if (w > 1000 && textWidth > 760) throw new Error(`colonne de lecture trop large : ${textWidth}px`);
    await p.screenshot({ path: `/tmp/shots/media-article-${tag}.png`, fullPage: true });
    ok(`guide (${tag}) : JSON-LD ${ld.join(', ')}, FAQ dépliable, colonne ${Math.round(textWidth)} px`);

    // Rubrique depuis le fil d'Ariane
    await p.click('nav[aria-label="Fil d’Ariane"] a[href^="/media/categorie/"]');
    await p.waitForFunction(() => { const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.checkVisibility()); return location.pathname === '/media/categorie/installation' && vis('h1').length === 1 && vis('h1')[0].textContent.includes('S’installer') && vis('article details').length === 0; }, { timeout: 240000, polling: 500 });
    const n = await p.evaluate(() => [...document.querySelectorAll('article a[href^="/media/"]')].filter((e) => e.checkVisibility()).length);
    // Au moins les 2 contenus de seed:media (les données d'exemple de seed:demo peuvent en ajouter)
    if (n < 2) throw new Error(`rubrique : ${n} articles au lieu d'au moins 2`);
    ok(`rubrique (${tag}) : ${n} articles`);

    // Page des guides
    await go(p, `${base}/media/guides`);
    await p.waitForSelector('h1', { visible: true });
    const guides = await p.$$eval('article a[href^="/media/"]', (as) => as.map((a) => a.getAttribute('href')));
    // Seuls des guides (les données fictives de seed:fictif-dev en ajoutent, préfixe « fictif- ») ; le guide de démo est présent
    if (!guides.length || !guides.every((g) => g.startsWith('/media/guides/')) || !guides.includes('/media/guides/ouvrir-son-cabinet-dentaire-au-maroc')) throw new Error(`guides : ${guides}`);
    if (!(await p.$eval('nav[aria-label="Rubriques des actualités"] a[aria-current="page"]', (a) => a.textContent)).includes('Guides')) throw new Error('pastille Guides non active');
    const footer = await p.$$eval('footer a', (as) => as.map((a) => a.getAttribute('href')));
    if (!footer.includes('/media') || !footer.includes('/media/guides') || footer.includes('/blog') || footer.includes('/guides')) throw new Error(`liens du pied de page : ${footer.filter((h) => /media|blog|guides/.test(h))}`);
    ok(`guides (${tag}) : ${guides.length} guide, pied de page vers /media et /media/guides`);

    // Recherche
    await go(p, `${base}/media`);
    await p.waitForSelector('#media-q', { visible: true, timeout: 120000 }); // contenu en flux : champ visible avant saisie
    await p.type('#media-q', 'fauteuil');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => location.search.includes('q=fauteuil') && [...document.querySelectorAll('h1')].some((h) => h.checkVisibility() && h.textContent.includes('Résultats')), { timeout: 240000, polling: 500 });
    const found = await p.evaluate(() => [...document.querySelectorAll('article a[href^="/media/"]')].filter((e) => e.checkVisibility()).map((a) => a.getAttribute('href')));
    if (!found.includes('/media/fauteuil-dentaire-neuf-ou-occasion-comment-decider')) throw new Error(`recherche : ${found}`);
    ok(`recherche (${tag}) : ${found.length} résultat(s)`);
    await p.close();
  }
  // Flux RSS : XML bien formé, 3 éléments, adresses absolues
  const rss = await (await fetch(`${base}/media/rss.xml`)).text();
  const p = await b.newPage();
  const parsed = await p.evaluate((x) => { const d = new DOMParser().parseFromString(x, 'application/xml'); return { err: !!d.querySelector('parsererror'), items: [...d.querySelectorAll('item > link')].map((l) => l.textContent) }; }, rss);
  if (parsed.err || parsed.items.filter((l) => !/\/fictif-/.test(l)).length !== 3 || !parsed.items.every((l) => /^https?:\/\/.+\/media\//.test(l))) throw new Error(`RSS : ${JSON.stringify(parsed)}`);
  ok(`RSS : ${parsed.items.length} éléments, XML valide`);
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('E2E_MEDIA_OK');
} finally {
  await b.close();
}
