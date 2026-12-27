import type { DbOrTx } from '../../db/client.js';
import { escapeHtml } from '../../shared/email/design/components.js';
import { textOf } from '../content/content.service.js';
import { cmiConfig } from '../payments/cmi.js';
import { getSetting, type SettingValue } from '../settings/settings.service.js';

/**
 * Identité de l'éditeur et contact public (décision du 21/12/2026) : une seule source, les réglages `company.identity`,
 * `contact.public` et `whatsapp.widget`, reprise par les pages légales (jetons), le site (GET /api/site/info), le pied
 * des e-mails et les PDF. ICE et IF ne s'affichent que s'ils sont renseignés.
 */
export type Identity = SettingValue<'company.identity'>;
export type Contact = SettingValue<'contact.public'>;
export type WhatsApp = SettingValue<'whatsapp.widget'>;
export type SiteLocale = 'fr' | 'ar';

/** Réglages dont un changement doit rafraîchir le site (infos de contact, widget, pages légales). */
export const SITE_INFO_KEYS = new Set(['company.identity', 'contact.public', 'whatsapp.widget', 'legal.termsVersion']);
/** Étiquettes de cache du site à revalider après un changement de ces réglages. */
export const SITE_INFO_TAGS = ['site-info', 'cms-legal'];

/** 100000 → « 100 000 » (espaces insécables, chiffres latins dans les deux langues). */
export function formatAmount(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
}

/** Numéro pour un lien wa.me ou tel: : chiffres seuls, indicatif compris (« 212661943127 »). */
export const phoneDigits = (phone: string) => phone.replace(/\D/g, '');

/** Lien d'appel au format international (« tel:+212661943127 »). */
export const telHref = (phone: string) => `tel:+${phoneDigits(phone)}`;

/** Jetons des pages légales : {{societe.*}}, {{contact.*}}, {{cgu.version}} → valeur affichée (vide = ligne retirée). */
export function legalTokens(identity: Identity, contact: Contact, termsVersion: string, locale: SiteLocale): Record<string, string> {
  return {
    'societe.nom': identity.name,
    'societe.forme': identity.legalForm[locale],
    'societe.capital': formatAmount(identity.capitalMad),
    'societe.rc': identity.rcNumber,
    'societe.rc_ville': identity.rcCity[locale],
    'societe.tribunal': identity.rcCourt[locale],
    'societe.siege': identity.address[locale],
    'societe.ice': identity.ice,
    'societe.if': identity.taxId,
    'societe.directeur': identity.publicationDirector[locale],
    'contact.telephone': contact.phone,
    'contact.telephone_lien': telHref(contact.phone),
    'contact.email': contact.email,
    'contact.email_donnees': contact.privacyEmail,
    'contact.horaires': contact.hours[locale],
    'cgu.version': termsVersion,
  };
}

const TOKEN = /\{\{\s*([a-z_]+\.[a-z_]+)\s*\}\}/g;

/**
 * Remplace les jetons d'un texte légal (HTML déjà nettoyé à l'enregistrement). Un élément de liste, un paragraphe ou une
 * ligne de tableau qui contient un jeton VIDE (ICE ou IF non renseignés) est retiré en entier : jamais de
 * « ICE : » sans valeur ni de repère « à compléter » visible. Les valeurs sont échappées ; un jeton inconnu reste tel quel
 * (faute de frappe visible dans l'aperçu de l'admin).
 */
export function resolveLegalHtml(html: string, tokens: Record<string, string>): string {
  const empty = Object.keys(tokens).filter((k) => !tokens[k]);
  let out = html;
  if (empty.length) {
    for (const tag of ['li', 'p', 'tr']) {
      const element = new RegExp(`<${tag}\\b[^>]*>(?:(?!<${tag}\\b)[\\s\\S])*?</${tag}>`, 'g');
      out = out.replace(element, (m) => {
        const used = [...m.matchAll(TOKEN)].map((x) => x[1]!);
        return used.some((k) => empty.includes(k)) ? '' : m;
      });
    }
  }
  return out.replace(TOKEN, (m, key: string) => (key in tokens ? escapeHtml(tokens[key]!) : m));
}

export async function loadSiteSettings(db: DbOrTx) {
  const [identity, contact, whatsapp, termsVersion] = await Promise.all([
    getSetting(db, 'company.identity'),
    getSetting(db, 'contact.public'),
    getSetting(db, 'whatsapp.widget'),
    getSetting(db, 'legal.termsVersion'),
  ]);
  return { identity, contact, whatsapp, termsVersion };
}

/** Jetons des pages légales lus dans les réglages (route publique des pages CMS de type « legal »). */
export async function legalTokensFor(db: DbOrTx, locale: SiteLocale) {
  const s = await loadSiteSettings(db);
  return legalTokens(s.identity, s.contact, s.termsVersion, locale);
}

/**
 * Ligne légale de l'éditeur (pied des e-mails, reçus et devis PDF) : textes du dictionnaire (groupe « Documents PDF »),
 * morceaux ICE et IF ajoutés seulement s'ils sont renseignés.
 */
export function companyLegalLine(identity: Identity, locale: SiteLocale = 'fr'): string {
  const parts = [
    textOf('societe.ligne_legale', { nom: identity.name, forme: identity.legalForm[locale], capital: formatAmount(identity.capitalMad), ville_rc: identity.rcCity[locale], rc: identity.rcNumber }, locale),
    identity.ice ? textOf('societe.ice', { ice: identity.ice }, locale) : '',
    identity.taxId ? textOf('societe.if', { if: identity.taxId }, locale) : '',
    textOf('societe.siege', { siege: identity.address[locale] }, locale),
  ];
  return parts.filter(Boolean).join(' · ');
}

/**
 * Informations publiques du site (GET /api/site/info) : identité légale (ICE et IF seulement s'ils sont renseignés),
 * contact, boutons WhatsApp (null s'ils sont tous deux désactivés), version des conditions. Aucune donnée personnelle.
 */
export async function publicSiteInfo(db: DbOrTx) {
  const { identity, contact, whatsapp, termsVersion } = await loadSiteSettings(db);
  return {
    company: {
      name: identity.name,
      legalForm: identity.legalForm,
      capitalMad: identity.capitalMad,
      rcNumber: identity.rcNumber,
      rcCity: identity.rcCity,
      address: identity.address,
      publicationDirector: identity.publicationDirector,
      ...(identity.ice ? { ice: identity.ice } : {}),
      ...(identity.taxId ? { taxId: identity.taxId } : {}),
      legalLine: companyLegalLine(identity),
    },
    contact: { phone: contact.phone, phoneHref: telHref(contact.phone), email: contact.email, privacyEmail: contact.privacyEmail, hours: contact.hours },
    // Bouton flottant (enabled) et bouton « paiement via WhatsApp » (paymentButton) réglables séparément ; null si aucun
    whatsapp:
      whatsapp.enabled || whatsapp.paymentButton
        ? { number: phoneDigits(whatsapp.number), floating: whatsapp.enabled, messages: whatsapp.messages, include: whatsapp.include, exclude: whatsapp.exclude, paymentButton: whatsapp.paymentButton }
        : null,
    termsVersion,
  };
}

/** Réglages montrés sur la page « Tarifs » du site, et son étiquette de cache. */
export const PRICING_KEYS = new Set(['credits.welcome', 'credits.costs', 'credits.packs', 'promotions.offers']);
export const PRICING_TAG = 'site-tarifs';

/**
 * Tarifs publics (GET /api/site/pricing) : lus dans les réglages, jamais recopiés dans le site. `cardPayment` dit si la carte est vraiment
 * ouverte ; sinon le règlement passe par l'équipe (virement). Prix en MAD TTC ; 0 : prix sur demande.
 */
export async function publicPricing(db: DbOrTx) {
  const [welcomeCredits, costs, packs, offers] = await Promise.all([getSetting(db, 'credits.welcome'), getSetting(db, 'credits.costs'), getSetting(db, 'credits.packs'), getSetting(db, 'promotions.offers')]);
  return {
    cardPayment: cmiConfig().configured,
    credits: { welcome: welcomeCredits, perCv: costs.cvUnlock, packs: packs.map((p) => ({ key: p.key, label: p.label, credits: p.credits, priceMad: p.priceMad })) },
    featured: offers.map((o) => ({ key: o.key, label: o.label, days: o.days, priceMad: o.priceMad })),
  };
}

/**
 * Vendeur Supply effectif (boutique, reçus, devis) : champs laissés vides dans « supply.seller » complétés par
 * l'identité de la société et le contact public (ICE et IF seulement s'ils sont renseignés).
 */
export async function effectiveSeller(db: DbOrTx): Promise<SettingValue<'supply.seller'>> {
  // L'une après l'autre : appelé dans la transaction d'une commande (une requête à la fois par connexion)
  const seller = await getSetting(db, 'supply.seller');
  const identity = await getSetting(db, 'company.identity');
  const contact = await getSetting(db, 'contact.public');
  return {
    name: seller.name,
    legalMentions: seller.legalMentions.trim() || companyLegalLine(identity),
    contactEmail: seller.contactEmail.trim() || contact.email,
    contactPhone: seller.contactPhone.trim() || contact.phone,
  };
}
