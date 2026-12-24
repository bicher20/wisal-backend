// Parcours 4, Cession : demande d'accès avec engagement de confidentialité, pré-qualification par l'équipe, accord du cédant,
// dossier ouvert, puis fermeture par le cédant : le repreneur ne voit plus aucune pièce.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { cession, compte } from './donnees.mjs';
import { aller, appuyer, attendreTexte, cliquer, cocher, confirmer, element, saisir } from './navigateur.mjs';
import { attendre } from './pile.mjs';

export const nom = 'Cession : demande d’accès, pré-qualification, dossier ouvert puis fermé';

export async function parcours({ navigateur, equipe, etape }) {
  const c = await cession(equipe);
  const repreneur = await compte('repreneur', { accountType: 'buyer', organizationName: undefined, firstName: 'Karim' });
  etape('cession publiée par l’API, avec une pièce');

  const page = await navigateur.page({ cookies: repreneur.api.cookies() });
  await aller(page, `${SITE}/transfer/annonce/${c.slug}`);
  await saisir(page, '#dossier textarea', 'Chirurgien-dentiste depuis huit ans, reprise souhaitée à Rabat au printemps. Projet fictif.');
  await cliquer(page, '#dossier form button[type="submit"]');
  await attendreTexte(page, 'Engagement de confidentialité');
  await cocher(page, '#dossier', 0);
  await appuyer(page, 'Accepter et envoyer', { envoie: 'POST /api/transfer/listings/*/access' });
  await attendreTexte(page, 'Demande envoyée');
  etape('demande envoyée, confidentialité acceptée');

  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(admin, `${ADMIN}/transfer`);
  await appuyer(admin, 'Demandes d’accès aux dossiers', { sur: '[role="tab"]' });
  await appuyer(admin, 'Pré-qualifier', { dans: ['tr', c.title], envoie: 'POST /api/admin/transfer/access-requests/*' });
  await attendreTexte(admin, 'Pré-qualifiée : le cédant est prévenu');
  etape('repreneur pré-qualifié dans l’admin');

  const cedant = await navigateur.page({ cookies: c.cedant.api.cookies() });
  await aller(cedant, `${SITE}/espace/cessions/demandes`);
  const carte = ['li[data-request]', c.title];
  await appuyer(cedant, 'Ouvrir le dossier', { dans: carte, envoie: 'POST /api/transfer/my-listings/*/access-requests/*' });
  await element(cedant, 'li[data-request][data-status="approved"]');
  const pieces = () => repreneur.api(`/api/transfer/listings/${c.id}/documents`);
  await attendre('droit de lecture du repreneur appliqué par le worker', pieces);
  await aller(page, `${SITE}/transfer/dossier/${c.id}`);
  await attendreTexte(page, c.piece);
  etape('accord du cédant, pièce visible par le repreneur');

  await appuyer(cedant, 'Fermer l’accès', { dans: carte });
  await attendreTexte(cedant, 'Fermer l’accès au dossier ?');
  await confirmer(cedant, 'Fermer l’accès au dossier ?', 'Fermer l’accès', 'POST /api/transfer/my-listings/*/access-requests/*');
  await element(cedant, 'li[data-request][data-status="declined"]');
  await aller(page, `${SITE}/transfer/dossier/${c.id}`);
  await attendreTexte(page, 'Accès au dossier fermé');
  if (await page.evaluate((t) => document.body.innerText.includes(t), c.piece)) throw new Error('La pièce du dossier reste affichée après la fermeture');
  const refus = await pieces().then(() => null, (e) => e.message);
  if (!refus?.includes(' → 403 ')) throw new Error(`Pièces encore lisibles après la fermeture (${refus ?? 'réponse acceptée'})`);
  etape('accès fermé : plus aucune pièce');
}
