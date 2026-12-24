// Parcours 5, Fournitures : panier, commande payée à la livraison, confirmation par l'équipe, annulation par le client.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { compte, produit } from './donnees.mjs';
import { aller, appuyer, attendrePage, attendreTexte, cases, choisir, cocher, saisir } from './navigateur.mjs';

export const nom = 'Fournitures : commande à la livraison, confirmation, annulation';
const FORMULAIRE = 'form:has(input[name="address"])';

export async function parcours({ navigateur, equipe, etape }) {
  const p = await produit(equipe);
  const client = await compte('acheteur');
  const page = await navigateur.page({ cookies: client.api.cookies() });
  await attendrePage(`${SITE}/supply/panier`, /city\\?":\\?"Casablanca/); // villes livrées, lues par la page
  await aller(page, `${SITE}/supply/${p.slug}`);
  await attendreTexte(page, p.name);
  await appuyer(page, 'Ajouter au panier');
  await appuyer(page, 'Commander');
  await page.waitForFunction(() => location.pathname === '/supply/panier');
  etape('produit ajouté au panier');

  for (const [champ, valeur] of Object.entries({ firstName: 'Samir', lastName: 'Exemple', email: client.email, phone: '0612345678', address: '12 rue des Orangers, Maârif' })) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  await choisir(page, 'Ville', 'Casablanca');
  await attendreTexte(page, 'Paiement à la livraison');
  const conditions = (await cases(page, FORMULAIRE)).findIndex((l) => l.includes('conditions générales'));
  if (conditions < 0) throw new Error('Case des conditions générales de vente introuvable');
  await cocher(page, FORMULAIRE, conditions);
  await appuyer(page, 'Valider la commande');
  await page.waitForFunction(() => /^\/supply\/commande\/S-/.test(location.pathname));
  const code = new URL(page.url()).pathname.split('/').pop();
  await attendreTexte(page, `Commande ${code} enregistrée`);
  const commande = () => equipe.api(`/api/admin/supply/orders/${code}`);
  const { paymentMethod, totalCents } = await commande();
  if (paymentMethod !== 'cod' || totalCents !== 11000) throw new Error(`Commande inattendue : ${paymentMethod}, ${totalCents} centimes au lieu de 80 MAD et 30 MAD de livraison`);
  etape('commande passée, 80 MAD et 30 MAD de livraison');

  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(admin, `${ADMIN}/supply/commandes`);
  await appuyer(admin, code);
  await appuyer(admin, 'Confirmer la commande');
  await attendreTexte(admin, 'Commande confirmée');
  etape('commande confirmée dans l’admin');

  await aller(page, `${SITE}/espace/commandes`);
  await appuyer(page, code, { debut: true });
  await page.waitForFunction((c) => location.pathname.endsWith(c), {}, code);
  await appuyer(page, 'Annuler la commande');
  await appuyer(page, 'Oui, annuler');
  await attendreTexte(page, 'Commande annulée');
  const { status, stockReleased } = await commande();
  if (status !== 'cancelled' || !stockReleased) throw new Error(`Après annulation : état ${status}, stock rendu : ${stockReleased}`);
  etape('commande annulée par le client, stock rendu');
}
