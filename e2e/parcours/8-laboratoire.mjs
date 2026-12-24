// Parcours 8, Laboratoire : fiche publique, bon de travail avec une pièce, réception par le laboratoire, suivi par le praticien.
// Référence de patient neutre et fictive : jamais un nom.
import { SITE } from '../e2e-env.mjs';
import { compte, fichier, laboratoire } from './donnees.mjs';
import { aller, appuyer, attendrePage, attendreTexte, choisir, saisir } from './navigateur.mjs';
import { attendre } from './pile.mjs';

export const nom = 'Laboratoire : bon de travail, réception, suivi';
const PATIENT = 'REF-0142';

export async function parcours({ navigateur, equipe, etape }) {
  const l = await laboratoire(equipe);
  const dentiste = await compte('prescripteur');
  const { workTypes, workCategories, statuses } = await dentiste.api('/api/lab/meta');
  const travail = workTypes.gouttiere_occlusale;

  await attendrePage(`${SITE}/lab`, l.name);
  const page = await navigateur.page({ cookies: dentiste.api.cookies() });
  await aller(page, `${SITE}/lab/${l.slug}`);
  await attendreTexte(page, l.name);
  await (await page.waitForSelector(`a[href="/espace/lab/nouveau?lab=${l.orgId}"]`)).asLocator().click();
  await page.waitForFunction(() => location.pathname === '/espace/lab/nouveau');
  await saisir(page, 'input[name="patientRef"]', PATIENT);
  await choisir(page, 'Type de travail', `${workCategories[travail.category]} · ${travail.label}`);
  await saisir(page, 'textarea[name="notes"]', 'Contacts légers en occlusion. Bon fictif.');
  await (await page.$('input[type="file"]')).uploadFile(await fichier('prescription-fictive.pdf'));
  await attendreTexte(page, 'prescription-fictive.pdf');
  await appuyer(page, 'Envoyer le bon de travail');
  await page.waitForFunction(() => /^\/espace\/lab\/commandes\/[0-9a-f-]{36}$/.test(location.pathname));
  await attendreTexte(page, PATIENT);
  await attendreTexte(page, 'prescription-fictive.pdf');
  const bon = new URL(page.url()).pathname;
  const id = bon.split('/').pop();
  etape('bon envoyé depuis la fiche du laboratoire, avec une pièce');

  await attendre('bon lisible par le laboratoire', () => l.labo.api(`/api/lab/orders/${id}`));
  const labo = await navigateur.page({ cookies: l.labo.api.cookies() });
  await aller(labo, `${SITE}${bon}`);
  await attendreTexte(labo, PATIENT);
  await attendreTexte(labo, 'prescription-fictive.pdf');
  await appuyer(labo, 'Accuser réception');
  await attendreTexte(labo, 'Étape mise à jour');
  etape('bon lu et reçu par le laboratoire');

  await aller(page, `${SITE}/espace/lab`);
  await attendreTexte(page, statuses.received);
  await aller(page, `${SITE}${bon}`);
  await page.waitForFunction((t) => document.querySelector('ol [aria-current="step"]')?.innerText.includes(t), {}, statuses.received);
  const autre = await compte('curieux');
  const refus = await autre.api(`/api/lab/orders/${id}`).then(() => null, (e) => e.message);
  if (!/ → 40[34] /.test(refus ?? '')) throw new Error(`Bon lisible par un autre praticien (${refus ?? 'réponse acceptée'})`);
  etape('étape suivie par le praticien, bon fermé aux autres');
}
