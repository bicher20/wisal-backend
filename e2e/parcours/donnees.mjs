// Données de départ des parcours, créées par les vraies routes de l'API (A14-4) : aucun seed:demo, aucune écriture en base.
// Seule exception : le premier membre de l'équipe, que l'API ne peut pas créer (script admin:create, comme en production).
// Chaque lancement crée ses propres comptes et annonces : relançable sur la même base.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { apiClient, BACKEND_DIR, logMark, otpFor, STATE } from '../e2e-env.mjs';
import { totp } from '../totp.mjs';
import { attendre } from './pile.mjs';

let n = 0;
/** Suffixe propre à chaque appel (lettres et chiffres), pour des comptes et des titres toujours nouveaux. */
export const unique = () => `${Date.now().toString(36)}x${(n += 1)}`;
export const adresse = (nom) => `${nom}.${unique()}@parcours.wisal.test`;
export const motDePasse = () => `Parcours-${randomBytes(9).toString('hex')}7`;

/** Compte client inscrit et confirmé par le code reçu ; rend sa session d'API. */
export async function compte(nom, profil = {}) {
  const email = adresse(nom), password = motDePasse();
  const api = apiClient();
  const repere = logMark();
  await api('/api/auth/register', { body: { email, password, firstName: 'Samir', lastName: 'Exemple', phone: '0612345678', accountType: 'practitioner', organizationName: 'Cabinet Exemple', city: 'Casablanca', ...profil } });
  await api('/api/auth/verify-email', { body: { email, code: await otpFor(email, { after: repere }) } });
  return { api, email, password };
}

/** Membre de l'équipe (tous les droits), double authentification active ; attend que le worker ait appliqué ses droits. */
export async function creerEquipe(pile) {
  const email = adresse('equipe'), password = motDePasse();
  pile.script('scripts/create-super-admin.ts', { args: ['--email', email, '--first', 'Equipe', '--last', 'Parcours', '--phone', '0611111111'], input: `${password}\n` });
  const api = apiClient();
  const repere = logMark();
  const etape = await api('/api/auth/login', { body: { email, password } });
  if (etape.step === 'email_otp') await api('/api/auth/login/verify', { body: { code: await otpFor(email, { after: repere }) } });
  const { secret } = await api('/api/auth/mfa/setup', { method: 'POST' });
  let fenetre = 0;
  /** Code de l'application d'authentification. Un code ne sert qu'une fois : attend la fenêtre de 30 secondes suivante s'il le faut. */
  const codeEquipe = async () => {
    await attendre('nouveau code de l’application', () => Math.floor(Date.now() / 30_000) > fenetre);
    fenetre = Math.floor(Date.now() / 30_000);
    return totp(secret);
  };
  await api('/api/auth/mfa/enable', { body: { code: await codeEquipe() } });
  await attendre('droits de l’équipe appliqués par le worker', () => api('/api/admin/moderation/listings'));
  return { api, email, password, codeEquipe };
}

const image = () => createRequire(path.join(BACKEND_DIR, 'package.json'))('sharp')({ create: { width: 1200, height: 800, channels: 3, background: '#E6EAEE' } }).jpeg().toBuffer();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
/** Fichier à choisir dans une page (photo ou PDF fictif), dans le dossier effacé en fin de passage. */
export async function fichier(nom) {
  mkdirSync(STATE, { recursive: true });
  const chemin = path.join(STATE, nom);
  writeFileSync(chemin, nom.endsWith('.pdf') ? PDF : await image());
  return chemin;
}

export async function photo(api, chemin) {
  const form = new FormData();
  form.append('photos', new Blob([await image()], { type: 'image/jpeg' }), 'local.jpg');
  await api(chemin, { method: 'POST', form });
}

/** Annonce immobilière en ligne : brouillon, photo, envoi, modération par `equipe`. */
export async function annonceImmo(equipe) {
  const { api } = await compte('proprietaire', { accountType: 'owner', organizationName: undefined });
  const title = `Plateau médical de 120 m² ${unique()}`;
  const { id, slug } = await api('/api/immo/my-listings', {
    body: { transaction: 'rent', category: 'medical_floor', title, description: 'Plateau traversant avec ascenseur et arrivées d’eau, proche du tramway. Annonce fictive.', city: 'Casablanca', district: 'Maârif', price: 18000, priceUnit: 'month', surfaceM2: 120, details: { floor: 2, elevator: true, waterAndDrainage: true } },
  });
  await photo(api, `/api/immo/my-listings/${id}/photos`);
  await api(`/api/immo/my-listings/${id}/submit`, { method: 'POST' });
  await equipe.api(`/api/admin/moderation/listings/${id}/decision`, { body: { decision: 'approve' } });
  return { id, slug, title };
}

/** Cession en ligne, avec une pièce dans son dossier, et la session du cédant. */
export async function cession(equipe) {
  const cedant = await compte('cedant', { firstName: 'Leila' });
  const title = `Cabinet de deux fauteuils à céder ${unique()}`, piece = 'bilan-fictif.pdf';
  const { id, slug } = await cedant.api('/api/transfer/my-listings', { body: { transaction: 'full_sale', category: 'general', title, description: 'Cabinet d’omnipratique installé depuis quinze ans, deux fauteuils, bail récent. Annonce fictive.', city: 'Rabat', price: 900000 } });
  await photo(cedant.api, `/api/transfer/my-listings/${id}/photos`);
  const form = new FormData();
  form.append('file', new Blob([PDF], { type: 'application/pdf' }), piece);
  await cedant.api(`/api/transfer/my-listings/${id}/documents`, { method: 'POST', form });
  await cedant.api(`/api/transfer/my-listings/${id}/submit`, { method: 'POST' });
  await equipe.api(`/api/admin/moderation/listings/${id}/decision`, { body: { decision: 'approve' } });
  return { id, slug, title, piece, cedant };
}

/** Produit de fournitures en vente, 50 en stock, et la livraison à Casablanca. */
export async function produit(equipe) {
  const { id: categoryId } = await equipe.api('/api/admin/supply/categories', { body: { name: `Gants ${unique()}` } });
  const name = `Gants nitrile ${unique()}`;
  const { slug } = await equipe.api('/api/admin/supply/products', { body: { name, description: '<p>Boîte de 100 gants. Produit fictif.</p>', categoryId, status: 'active', variants: [{ sku: `P-${unique()}`.toUpperCase(), label: 'Taille M', priceCents: 8000, stock: 50 }] } });
  const { cities } = (await equipe.api('/api/supply/meta')).shipping;
  if (!cities.some((c) => c.city === 'Casablanca')) await equipe.api('/api/admin/supply/shipping-cities', { body: { city: 'Casablanca', feeCents: 3000 } });
  return { name, slug };
}

/** Offre d'emploi en ligne, et la session du recruteur. */
export async function offre(equipe) {
  const recruteur = await compte('recruteur', { firstName: 'Leila' });
  const title = `Assistante dentaire ${unique()}`;
  const { id, slug } = await recruteur.api('/api/career/my-jobs', { body: { transaction: 'cdi', category: 'dental_assistant', title, description: 'Accueil, aide au fauteuil et stérilisation dans un cabinet de deux fauteuils, à Maârif. Offre fictive, sans suite.', city: 'Casablanca', price: 5000, details: { experienceLevel: 'experienced', schedule: 'full_time', salaryMax: 7000 } } });
  await recruteur.api(`/api/career/my-jobs/${id}/submit`, { method: 'POST' });
  await equipe.api(`/api/admin/moderation/listings/${id}/decision`, { body: { decision: 'approve' } });
  return { id, slug, title, recruteur };
}

/** Matériel neuf du catalogue Équipement, avec une photo. */
export async function materiel(equipe) {
  const { categories } = await equipe.api('/api/equip/meta');
  const categoryId = categories.flatMap((c) => [c, ...c.children])[0].id;
  const name = `Autoclave Exemple ${unique()}`;
  const { id, slug } = await equipe.api('/api/admin/equip/products', { body: { categoryId, name, description: 'Autoclave de classe B, 18 litres. Produit fictif.', condition: 'new', priceMode: 'shown', basePrice: 34500 } });
  await photo(equipe.api, `/api/admin/equip/products/${id}/photos`);
  await equipe.api(`/api/admin/equip/products/${id}/status`, { body: { status: 'published' } });
  return { slug, name };
}

/** Laboratoire vérifié par l'équipe, sa fiche publiée, et sa session. */
export async function laboratoire(equipe) {
  const name = `Laboratoire Exemple ${unique()}`;
  const labo = await compte('labo', { accountType: 'lab', organizationName: name, firstName: 'Hamid' });
  const orgId = await attendre('droits du laboratoire', async () => (await labo.api('/api/lab/my-labs')).items[0]?.id);
  const fiche = { description: 'Laboratoire de prothèse dentaire fictif : gouttières, céramique et prothèse amovible.', workTypes: ['gouttiere_occlusale'], materials: ['zircone'], citiesServed: ['Casablanca'], turnaroundDays: 7, acceptsDigital: true, phone: '05 22 00 00 00', website: null, published: true };
  await attendre('fiche du laboratoire enregistrée', () => labo.api(`/api/lab/my-labs/${orgId}/profile`, { method: 'PUT', body: fiche }).then(() => true));
  await equipe.api(`/api/admin/organizations/${orgId}/decision`, { body: { decision: 'approve' } });
  const { slug } = (await labo.api('/api/lab/labs?verified=true')).items.find((l) => l.name === name);
  return { orgId, slug, name, labo };
}

/**
 * Partenaire nommé (A06-1) : créé si l'API connaît les accords par partenaire, sinon `null` et l'accord reste global.
 * Le parcours 2 suit les deux formes sans être réécrit.
 */
export async function partenaire(equipe, rubrique) {
  const connu = await equipe.api('/api/admin/partners').then(() => true, (e) => {
    if (/ → 404 /.test(e.message)) return false;
    throw e;
  });
  if (!connu) return null;
  const name = `Partenaire Exemple ${unique()}`;
  const { id } = await equipe.api('/api/admin/partners', { body: { name, rubrics: [rubrique] } });
  return { id, name };
}
