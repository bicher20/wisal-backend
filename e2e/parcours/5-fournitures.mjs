// Parcours 5, Fournitures : panier, commande payée à la livraison, confirmation par l'équipe, annulation par le client,
// stock relu dans l'admin.
import { ADMIN, SITE } from '../e2e-env.mjs';
import { compte, produit } from './donnees.mjs';
import { aller, appuyer, attendreChemin, attendrePage, attendreTexte, cases, choisir, cocher, erreurAttendue, saisir, trouver } from './navigateur.mjs';

export const nom = 'Fournitures : commande à la livraison, confirmation, annulation';
const FORMULAIRE = 'form:has(input[name="address"])';

export async function parcours({ navigateur, equipe, corrections, etape, avertir }) {
  const p = await produit(equipe);
  const client = await compte('acheteur');
  const page = await navigateur.page({ cookies: client.api.cookies() });
  await attendrePage(`${SITE}/supply/panier`, /city\\?":\\?"Casablanca/); // villes livrées, lues par la page
  await aller(page, `${SITE}/supply/${p.slug}`);
  await attendreTexte(page, p.name);
  await appuyer(page, 'Ajouter au panier', { envoie: 'POST /api/supply/cart/items' });
  await appuyer(page, 'Commander');
  await attendreChemin(page, '/supply/panier');
  etape('produit ajouté au panier');

  for (const [champ, valeur] of Object.entries({ firstName: 'Samir', lastName: 'Exemple', email: client.email, phone: '0612345678', address: '12 rue des Orangers, Maârif' })) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  await choisir(page, 'Ville', 'Casablanca');
  await attendreTexte(page, 'Paiement à la livraison');
  const conditions = (await cases(page, FORMULAIRE)).findIndex((l) => l.includes('conditions générales'));
  if (conditions < 0) throw new Error('Case des conditions générales de vente introuvable');
  await cocher(page, FORMULAIRE, conditions);

  // Numéro refusé par l'API : l'erreur est loin du bouton, le site doit y amener la personne
  erreurAttendue(page);
  await saisir(page, `${FORMULAIRE} input[name="phone"]`, '0512');
  await appuyer(page, 'Valider la commande', { envoie: 'POST /api/supply/checkout' });
  await attendreTexte(page, 'Numéro de téléphone marocain invalide');
  const amene = await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'phone', { timeout: 3_000 }).then(() => true, () => false);
  if (!amene) {
    const defaut = 'après « Valider la commande », le site montre l’erreur du téléphone mais n’y amène pas la personne (le champ n’a pas le focus)';
    if (corrections.focus) throw new Error(defaut);
    avertir(`${defaut}. Deviendra un échec quand le site contiendra sa correction.`);
  }
  await saisir(page, `${FORMULAIRE} input[name="phone"]`, '0612345678');
  erreurAttendue(page, false);
  etape('numéro invalide refusé, erreur affichée sous le champ');

  await appuyer(page, 'Valider la commande', { envoie: 'POST /api/supply/checkout' });
  await attendreChemin(page, /^\/supply\/commande\/S-/);
  const code = new URL(page.url()).pathname.split('/').pop();
  await attendreTexte(page, `Commande ${code} enregistrée`);
  const commande = () => equipe.api(`/api/admin/supply/orders/${code}`);
  const { paymentMethod, totalCents } = await commande();
  if (paymentMethod !== 'cod' || totalCents !== 11000) throw new Error(`Commande inattendue : ${paymentMethod}, ${totalCents} centimes au lieu de 80 MAD et 30 MAD de livraison`);
  etape('commande passée, 80 MAD et 30 MAD de livraison');

  const admin = await navigateur.page({ cookies: equipe.api.cookies() });
  await aller(admin, `${ADMIN}/supply/commandes`);
  await appuyer(admin, code);
  await appuyer(admin, 'Confirmer la commande', { envoie: 'POST /api/admin/supply/orders/*/status' });
  await attendreTexte(admin, 'Commande confirmée');
  /** Stock affiché dans la liste des produits de l'admin (50 au départ, donnees.mjs). */
  const stockAffiche = async (n) => {
    await aller(admin, `${ADMIN}/supply/produits`);
    await trouver(admin, 'td', String(n), { dans: ['tr', p.name] });
  };
  await stockAffiche(49);
  etape('commande confirmée dans l’admin, 49 en stock à l’écran');

  await aller(page, `${SITE}/espace/commandes`);
  await appuyer(page, code, { debut: true });
  await attendreChemin(page, `/supply/commande/${code}`);
  await appuyer(page, 'Annuler la commande');
  await appuyer(page, 'Oui, annuler', { envoie: 'POST /api/supply/orders/*/cancel' });
  await attendreTexte(page, 'Commande annulée');
  const { status, stockReleased } = await commande();
  if (status !== 'cancelled' || !stockReleased) throw new Error(`Après annulation : état ${status}, stock rendu : ${stockReleased}`);
  etape('commande annulée par le client');
  await stockAffiche(50);
  etape('stock rendu, 50 à l’écran');
}
