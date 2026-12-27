/**
 * Passerelle CMI (Centre Monétique Interbancaire) — mode « 3D Pay Hosting », hash version 3 (SHA-512, base64).
 * Algorithme repris de l'implémentation en production d'allmedicaldental, avec deux durcissements :
 * comparaison du hash en temps constant, et aucun paramètre de test modifiable par le client.
 */
import { createHash, randomBytes } from 'node:crypto';
import { env } from '../../config/env.js';
import { safeEqual } from '../../shared/utils/crypto.js';
import { logger } from '../../shared/utils/logger.js';

/** Tri « naturel » insensible à la casse exigé par le CMI pour construire la chaîne à signer. */
const chunks = (s: string) => s.toLowerCase().match(/\d+|\D+/g) ?? [];
export function natCompare(a: string, b: string): number {
  const x = chunks(a);
  const y = chunks(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    if (xi === yi) continue;
    if (/^\d/.test(xi) && /^\d/.test(yi)) {
      const d = Number(xi) - Number(yi);
      if (d) return d;
      continue;
    }
    return xi < yi ? -1 : 1;
  }
  return x.length - y.length;
}

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

/** Le CMI renvoie certaines valeurs encodées en entités HTML dans ses POST : on les décode avant de recalculer le hash. */
function decodeEntities(v: string): string {
  return v
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

/** Valeur telle que la banque l'a signée. */
const valeurSignee = (v: string) => decodeEntities(v.replace(/\n$/, ''));

/** Référence d'un paiement, envoyée à la banque (« oid ») : préfixe lisible, date, puis 12 caractères aléatoires. */
export const nouvelleReference = () => `WP${Date.now().toString(36).toUpperCase()}${randomBytes(6).toString('hex').toUpperCase()}`;
const REFERENCES = /WP[0-9A-Z]{18,}/g;

/**
 * Le hash du CMI ne couvre que les valeurs, triées par nom de champ : les noms ne sont pas signés. Des champs renommés sans changer
 * l'ordre gardent donc une signature juste, et une référence saisie dans une adresse pourrait devenir « oid ». La vraie référence, elle,
 * reste toujours parmi les valeurs signées : une autre que « oid » trahit un message détourné.
 * HASHPARAMSVAL colle les valeurs sans séparateur : « oid » peut y être suivi d'autres caractères.
 */
const uneSeuleReference = (params: Record<string, string>) => Object.values(params).every((v) => (valeurSignee(v).match(REFERENCES) ?? []).every((r) => r.startsWith(params.oid ?? '')));

export function computeHash(params: Record<string, string>, storeKey: string, opts: { decode?: boolean } = {}): string {
  const keys = Object.keys(params)
    .filter((k) => {
      const l = k.toLowerCase();
      return l !== 'hash' && l !== 'encoding';
    })
    .sort(natCompare);
  let plain = '';
  for (const k of keys) {
    const v = params[k] ?? '';
    plain += `${esc(opts.decode ? valeurSignee(v) : v)}|`;
  }
  plain += esc(storeKey);
  return createHash('sha512').update(plain, 'utf8').digest('base64');
}

export function verifyHash(params: Record<string, string>, storeKey: string): boolean {
  const entry = Object.entries(params).find(([k]) => k.toLowerCase() === 'hash');
  const received = entry?.[1] ?? '';
  if (!received || !storeKey) return false;
  return safeEqual(received, computeHash(params, storeKey, { decode: true })) && uneSeuleReference(params);
}

export const stripAccents = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_ -]/g, '')
    .trim()
    .slice(0, 60);

type CmiEnv = Pick<typeof env, 'NODE_ENV' | 'CMI_ENABLED' | 'CMI_TEST_AUTORISE' | 'CMI_CLIENT_ID' | 'CMI_STORE_KEY' | 'API_PUBLIC_URL' | 'CMI_TEST_MODE' | 'CMI_GATEWAY_URL'>;

/** Pourquoi le paiement par carte est fermé ; null : ouvert. La passerelle de test compte comme le mode test, même si CMI_TEST_MODE dit non. */
export function cmiClosed(e: CmiEnv = env): 'off' | 'incomplete' | 'test_in_production' | null {
  if (!e.CMI_ENABLED) return 'off';
  if (!e.CMI_CLIENT_ID || !e.CMI_STORE_KEY || !e.API_PUBLIC_URL) return 'incomplete';
  const test = e.CMI_TEST_MODE || new URL(e.CMI_GATEWAY_URL).hostname.startsWith('testpayment.');
  return e.NODE_ENV === 'production' && test && !e.CMI_TEST_AUTORISE ? 'test_in_production' : null;
}

/** État dit une fois au démarrage de l'API : un paiement fermé par erreur de réglage doit se voir. */
export function logCmiState(): void {
  const closed = cmiClosed();
  if (closed === 'incomplete') logger.error('Paiement par carte FERMÉ : CMI_ENABLED=true, mais CMI_CLIENT_ID, CMI_STORE_KEY ou API_PUBLIC_URL manque');
  else if (closed === 'test_in_production') logger.error('Paiement par carte FERMÉ : le mode test du CMI est refusé en production (CMI_TEST_MODE=false et passerelle réelle exigés ; en recette seulement, CMI_TEST_AUTORISE=true)');
  else if (closed === 'off') logger.info('Paiement par carte fermé : CMI_ENABLED n’est pas à « true »');
  else logger.info({ test: env.CMI_TEST_MODE }, 'Paiement par carte ouvert (CMI)');
}

export function cmiConfig() {
  return {
    configured: cmiClosed() === null,
    clientId: env.CMI_CLIENT_ID ?? '',
    storeKey: env.CMI_STORE_KEY ?? '',
    gatewayUrl: env.CMI_GATEWAY_URL,
    testMode: env.CMI_TEST_MODE,
    callbackResponse: env.CMI_CALLBACK_RESPONSE,
    apiUrl: (env.API_PUBLIC_URL ?? '').replace(/\/$/, ''),
    webUrl: env.WEB_URL.replace(/\/$/, ''),
  };
}

/**
 * Coordonnée envoyée à la banque seulement si elle ne peut pas se lire comme un nombre (« 10 », « 1e1 ») : les noms des champs n'étant pas
 * signés, le client pourrait la renommer « amount », payer ce petit montant, puis rendre au message signé ses vrais noms.
 */
const texteSeul = (s: string) => (/[a-z]{2}/i.test(s) ? s : '');

export type CmiForm = { action: string; method: 'POST'; fields: Record<string, string> };

/** Champs du formulaire auto-soumis vers la page de paiement sécurisée du CMI. */
export function buildCmiForm(p: { reference: string; amountCents: number; email: string; phone?: string; name: string; city?: string; address?: string }): CmiForm {
  const cfg = cmiConfig();
  const raw: Record<string, string> = {
    clientid: cfg.clientId,
    amount: (p.amountCents / 100).toFixed(2),
    currency: '504', // dirham marocain (ISO 4217 numérique)
    oid: p.reference,
    okUrl: `${cfg.apiUrl}/api/payments/cmi/ok`,
    failUrl: `${cfg.apiUrl}/api/payments/cmi/fail`,
    callbackUrl: `${cfg.apiUrl}/api/payments/cmi/callback`,
    shopurl: cfg.webUrl,
    hashAlgorithm: 'ver3',
    storetype: '3d_pay_hosting',
    trantype: 'PreAuth',
    lang: 'fr',
    encoding: 'UTF-8',
    rnd: randomBytes(8).toString('hex'),
    email: p.email,
    tel: (p.phone ?? '').replace(/[^\d+]/g, ''),
    BillToName: texteSeul(stripAccents(p.name)),
    BillToStreet1: texteSeul(stripAccents(p.address ?? '')),
    BillToCity: texteSeul(stripAccents(p.city ?? '')),
    // Pas de BillToCountry (facultatif) : son code « 504 » pouvait servir de montant, voir texteSeul
  };
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (v !== '') fields[k] = v;
  fields.hash = computeHash(fields, cfg.storeKey);
  return { action: cfg.gatewayUrl, method: 'POST', fields };
}

/** Réponse texte attendue par le CMI à la fin du rappel serveur. */
export const cmiCallbackReply = (ok: boolean) => (ok ? (cmiConfig().callbackResponse === 'APPROVED' ? 'APPROVED' : 'ACTION=POSTAUTH') : 'FAILURE');

/** Paramètres journalisés : sans le hash ni les champs de signature, numéro de carte toujours masqué par le CMI. */
export function sanitizeParams(params: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    const l = k.toLowerCase();
    if (l === 'hash' || l === 'hashparams' || l === 'hashparamsval' || l === 'storekey') continue;
    out[k] = String(v).slice(0, 300);
  }
  return out;
}
