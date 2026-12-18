import { BASE, browser, slug } from './lib-audit.mjs';
const s = await slug();
const b = await browser();
const p = await b.newPage();
await p.setViewport({ width: 1366, height: 900 });
const focused = () => p.evaluate(() => { const e = document.activeElement; return e ? `${e.tagName.toLowerCase()}${e.getAttribute('name') ? '[name=' + e.getAttribute('name') + ']' : ''} "${(e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || '').trim().slice(0, 40)}" outline=${getComputedStyle(e).outlineStyle !== 'none' || getComputedStyle(e).boxShadow !== 'none'}` : 'none'; });
async function tabs(n) { const out = []; for (let i = 0; i < n; i++) { await p.keyboard.press('Tab'); out.push(await focused()); } return out; }
let fail = 0;
const check = (c, m) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fail++; };
// 1. Connexion au clavier
await p.goto(BASE + '/connexion', { waitUntil: 'networkidle2' });
const t1 = await tabs(14);
const iE = t1.findIndex((x) => x.includes('[name=email]')), iP = t1.findIndex((x) => x.includes('[name=password]'));
check(iE >= 0 && iP > iE, `connexion : email puis mot de passe atteignables (${iE}, ${iP})`);
check(t1[0].includes('Aller au contenu'), `lien d'évitement en premier : ${t1[0]}`);
await p.click('input[name=email]'); await p.keyboard.type('nobody@wisal.test'); await p.keyboard.press('Tab');
const afterEmail = await focused();
await p.click('input[name=password]'); await p.keyboard.type('mauvais-mdp-1'); await p.keyboard.press('Enter');
await p.waitForFunction(() => document.querySelector('[role=alert]')?.textContent?.includes('incorrect'), { timeout: 10000 }).then(() => check(true, 'Entrée soumet le formulaire, erreur annoncée (role=alert)')).catch(() => check(false, 'soumission clavier connexion'));
console.log('   après email →', afterEmail);
// 2. Inscription : liste déroulante au clavier
await p.goto(BASE + '/inscription', { waitUntil: 'networkidle2' });
await p.focus('button[aria-haspopup="listbox"]');
await p.keyboard.press('Enter'); await new Promise((r) => setTimeout(r, 400));
await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await new Promise((r) => setTimeout(r, 300));
const val = await p.$eval('button[aria-haspopup="listbox"]', (e) => e.textContent.trim());
check(val && !val.startsWith('Chirurgien'), `type de compte changé au clavier : « ${val} »`);
// 3. Fiche : formulaire invité + barre
await p.goto(`${BASE}/immo/annonce/${s}`, { waitUntil: 'networkidle2' });
await p.focus('input[name=name]');
const t3 = [await focused(), ...(await tabs(4))];
check(t3.some((x) => x.includes('[name=phone]')) && t3.some((x) => x.includes('[name=email]')), 'formulaire invité : nom → téléphone → email au clavier');
check(!t3.some((x) => x.includes('[name=website]')), 'piège à robots jamais atteint au clavier');
// 4. Tiroir des filtres (mobile)
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await p.goto(BASE + '/immo', { waitUntil: 'networkidle2' });
const btn = await p.evaluateHandle(() => [...document.querySelectorAll('button')].find((x) => x.textContent?.trim().startsWith('Filtres') && x.offsetParent));
await btn.focus(); await p.keyboard.press('Enter'); await new Promise((r) => setTimeout(r, 600));
const inDialog = await p.evaluate(() => !!document.activeElement?.closest('[role=dialog]'));
check(inDialog, 'tiroir ouvert à Entrée, focus dans la boîte de dialogue');
await p.keyboard.press('Escape'); await new Promise((r) => setTimeout(r, 600));
const back = await p.evaluate(() => document.activeElement?.textContent?.trim().startsWith('Filtres') && !document.querySelector('[role=dialog]'));
check(back, 'Échap ferme le tiroir et rend le focus au bouton Filtres');
await b.close();
console.log(fail ? `KEYBOARD_FAIL ${fail}` : 'KEYBOARD_OK');
