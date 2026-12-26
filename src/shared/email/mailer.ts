import { createHash } from 'node:crypto';
import type { JobsOptions } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Resend } from 'resend';
import { env, isTest } from '../../config/env.js';
import type { DbOrTx } from '../../db/client.js';
import type { emailDeliveries as Journal } from '../../db/schema.js';
import { isDeletedEmail, isExampleEmail } from '../example-data.js';
import { fileEmails } from '../jobs/queues.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import { apresEnvoi, transactionEnvoi } from '../envoi-contexte.js';
import { resolveLogo, type InlineAttachment } from './design/assets.js';
import { FOOTER_SLOT, renderFooter } from './design/shell.js';
import { EMAIL_FOOTER_DEFAULTS, footerFallback, withPublisher, type EmailFooterTexts } from './design/footer.constants.js';
import { frameText } from './design/text.js';
import { masquerLiens } from './liens.js';
import { redirectMail } from './redirect.js';
import { audienceFor, contenuGarde, isBulk, isCodeTag, journalSubject, normalizePriority, priorityFor, validiteMin, type EmailAudience, type EmailPriority } from './policy.js';

export { EMAIL_PRIORITIES, type EmailPriority } from './policy.js';

export type Mail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  tag?: string;
  /**
   * Compte dont `to` est l'adresse ; `null` : visiteur, équipe, invité. À fournir à chaque envoi : c'est ce qui permet à l'e-mail de
   * suivre un changement d'adresse et d'être effacé avec le compte (tests/emails-comptes.test.ts vérifie chaque appel).
   */
  userId?: string | null;
  /** Ligne du journal des envois (créée par sendMail si absente). */
  deliveryId?: string;
  /**
   * Clé d'unicité pour un envoi en lot repris après une erreur ou un arrêt (ex. `rappel:j7:<session>:<inscrit>`) : un second
   * appel avec la même clé n'envoie rien.
   */
  cle?: string;
  /**
   * critical | business | engagement | marketing — déduite du tag si absente (src/shared/email/policy.ts).
   * Règle : choisir la priorité la plus basse qui reste juste, pour garder le quota aux e-mails qui rapportent.
   */
  priority?: EmailPriority;
  audience?: EmailAudience;
  /** En-têtes ajoutés (List-Unsubscribe pour les e-mails non transactionnels). */
  headers?: Record<string, string>;
  /** Pièces jointes en ligne (logo en repli). */
  attachments?: InlineAttachment[];
  /** Date de la demande (ms), pour ne pas envoyer un code périmé. Le journal fait foi quand la ligne existe. */
  creeLe?: number;
  /** Vrai une fois le pied de page et la version texte finalisés (évite de les refaire au renvoi). */
  prepared?: boolean;
};

/** Boîte d'envoi en mémoire (tests et développement sans clé Resend). */
export const devOutbox: Mail[] = [];

/** Erreur du fournisseur avec son code (rate_limit_exceeded, daily_quota_exceeded…). */
export class ProviderError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number | null = null,
  ) {
    super(`Resend : ${message}`);
  }
}

/** Messagerie injoignable, muette ou en erreur de son côté : l'e-mail n'est pas en cause et partira plus tard. */
const enPanne = (err: unknown): err is ProviderError => err instanceof ProviderError && (err.statusCode === null || err.statusCode >= 500);
/** Le SDK n'a pas de délai : une messagerie muette occuperait tous les envois cinq minutes, codes de connexion compris. */
const DELAI_TRANSPORT_MS = 20_000;

/** Transport : renvoie l'identifiant du fournisseur, ou lève une erreur. Remplaçable en test. */
export type MailTransport = (mail: Mail) => Promise<{ id: string | null }>;

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : undefined;

const defaultTransport: MailTransport = async (mail) => {
  if (!resend) {
    devOutbox.push(mail);
    // En développement uniquement, le texte (avec le code) est affiché pour tester sans boîte mail
    logger.info({ to: mail.to, subject: mail.subject, tag: mail.tag, ...(env.NODE_ENV === 'development' ? { text: mail.text } : {}) }, 'Email (mode développement, non envoyé)');
    return { id: null };
  }
  let minuterie: NodeJS.Timeout | undefined;
  const muette = new Promise<never>((_r, reject) => {
    minuterie = setTimeout(() => reject(new ProviderError('timeout', `pas de réponse en ${DELAI_TRANSPORT_MS / 1000} s`)), DELAI_TRANSPORT_MS);
  });
  const envoi = resend.emails.send(
    {
      from: env.EMAIL_FROM,
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      ...(mail.headers && Object.keys(mail.headers).length ? { headers: mail.headers } : {}),
      ...(mail.attachments?.length ? { attachments: mail.attachments } : {}),
      ...(mail.tag ? { tags: [{ name: 'type', value: mail.tag.replace(/[^A-Za-z0-9_-]/g, '_') }] } : {}),
    },
    // Réponse perdue ou worker arrêté juste après l'envoi : la reprise ne crée pas de second e-mail (Resend, 24 heures)
    mail.deliveryId ? { idempotencyKey: mail.deliveryId } : {},
  );
  const { data, error } = await Promise.race([envoi, muette]).finally(() => clearTimeout(minuterie));
  if (error) throw new ProviderError(error.name, error.message, error.statusCode ?? null);
  return { id: data?.id ?? null };
};

let transport: MailTransport = defaultTransport;

/** Tests : simuler un fournisseur (erreur, identifiant). Sans argument, rétablit le transport normal. */
export function setMailTransport(t?: MailTransport): void {
  transport = t ?? defaultTransport;
}

const homeUrl = () => env.WEB_URL;
/** Préférences de notification : espace personnel (utilisateurs) ou réglages de l'équipe (admin). */
export const preferencesUrl = (audience: EmailAudience) => (audience === 'team' ? `${env.ADMIN_URL}/parametres/notifications` : `${env.WEB_URL}/espace/notifications`);

/**
 * Finalise un e-mail : priorité et public, pied de page (préférences, désinscription en un clic pour les
 * e-mails non transactionnels avec en-têtes List-Unsubscribe et List-Unsubscribe-Post), version texte encadrée.
 */
export async function prepareMail(mail: Mail, conn?: DbOrTx): Promise<Mail> {
  if (mail.prepared) return mail;
  const priority = normalizePriority(mail.priority) ?? priorityFor(mail.tag);
  const audience = mail.audience ?? audienceFor(mail.tag);
  let unsubscribeUrl: string | undefined;
  const headers = { ...(mail.headers ?? {}) };
  if (isBulk(priority, audience)) {
    const { unsubscribeLink } = await import('../../modules/emails/emails.unsubscribe.js');
    unsubscribeUrl = unsubscribeLink(mail.to);
    headers['List-Unsubscribe'] = `<${unsubscribeUrl}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }
  const footer = { audience, preferencesUrl: preferencesUrl(audience), unsubscribeUrl, homeUrl: homeUrl() };
  const texts = await footerTexts(conn);
  const html = mail.html.includes(FOOTER_SLOT) ? mail.html.replace(FOOTER_SLOT, renderFooter(footer, texts)) : mail.html;
  return { ...mail, html, text: frameText(mail.text, footer, texts), priority, audience, headers, prepared: true };
}

/** Textes du pied de page tels que rédigés dans l'admin (dictionnaire `email.pied.*`, admin-14) ; défauts du code sinon. */
async function footerTexts(conn?: DbOrTx): Promise<EmailFooterTexts> {
  try {
    const content = await import('../../modules/content/content.service.js');
    const db = conn ?? (await dbModules()).db;
    await content.refreshContentCache(db);
    const out = { ...EMAIL_FOOTER_DEFAULTS };
    for (const k of Object.keys(out) as (keyof EmailFooterTexts)[]) out[k] = content.textOf(`email.pied.${k}`);
    // Ligne légale de l'éditeur depuis les réglages (décision du 21/12/2026 : ICE et IF seulement s'ils sont renseignés)
    const { getSetting } = await import('../../modules/settings/settings.service.js');
    const { companyLegalLine } = await import('../../modules/site/site.service.js');
    return withPublisher(out, companyLegalLine(await getSetting(db, 'company.identity')));
  } catch (err) {
    logger.warn({ err }, 'Pied des e-mails : textes du dictionnaire indisponibles, textes par défaut');
    return footerFallback();
  }
}

async function dbModules() {
  const { db } = await import('../../db/client.js');
  const { emailDeliveries } = await import('../../db/schema.js');
  return { db, emailDeliveries };
}

/** Met à jour le journal des envois (import différé : le mailer reste utilisable sans base). */
async function recordAttempt(
  deliveryId: string,
  outcome: { ok: true; providerId: string | null } | { ok: false; error: string; final: boolean } | { deferred: Date; reason: string } | { suppressed: string },
) {
  const { db, emailDeliveries } = await dbModules();
  const attempts = sql`${emailDeliveries.attempts} + 1`;
  const set =
    'ok' in outcome
      ? outcome.ok
        ? { status: 'sent' as const, providerId: outcome.providerId, sentAt: new Date(), lastAttemptAt: new Date(), attempts, lastError: null, deferredUntil: null }
        : { status: outcome.final ? ('failed' as const) : ('queued' as const), lastError: outcome.error.slice(0, 1000), lastAttemptAt: new Date(), attempts }
      : 'deferred' in outcome
        ? { status: 'deferred' as const, deferredUntil: outcome.deferred, lastError: outcome.reason.slice(0, 1000) }
        : { status: 'suppressed' as const, lastError: outcome.suppressed };
  await db.update(emailDeliveries).set(set).where(eq(emailDeliveries.id, deliveryId));
}

export type DeliverResult = { status: 'sent' | 'deferred' | 'suppressed' | 'failed'; deferredUntil?: Date; providerId?: string | null };

/** Délai aléatoire (ms) : étale les envois reportés pour ne pas dépasser la cadence de Resend à la reprise. */
const jitter = (maxMinutes: number) => Math.floor(Math.random() * maxMinutes * 60_000);

/**
 * Reprise après une panne qui n'est pas celle de l'e-mail (base, messagerie) : dix secondes d'abord, cinq minutes au plus, selon l'âge de la
 * demande. Sans compter d'essai : cinq essais ne duraient que deux minutes et demie, et une panne plus longue perdait tout ce qui attendait.
 */
export const repriseApresPanne = (creeLe: number | undefined, maintenant = Date.now()): Date =>
  new Date(maintenant + Math.min(Math.max(10_000, (maintenant - (creeLe ?? maintenant)) / 5), 300_000) + Math.floor(Math.random() * 5000));
/** Au-delà, Resend a presque oublié la clé d'unicité (24 heures) : échec visible, à renvoyer depuis l'admin. */
export const REPRISE_MAX_MS = 23 * 3600_000;

/**
 * Envoi effectif (appelé par le worker, ou directement en test) :
 * liste de suppression → plafonds et priorités → envoi → compteurs.
 * Un report (plafond, 429, messagerie en panne) ne consomme pas de tentative : le worker remet le travail en attente jusqu'à la date indiquée.
 */
export async function deliverMail(input: Mail, attempt = { attempt: 1, maxAttempts: 1 }): Promise<DeliverResult> {
  let mail = await prepareMail(input);
  const priority = mail.priority!;
  const quota = await import('../../modules/emails/emails.service.js');
  const { db, emailDeliveries } = await dbModules();

  // Pendant l'attente (report, panne), le journal a pu changer : compte supprimé, adresse modifiée, envoi annulé. Il fait foi
  const [ligne] = mail.deliveryId
    ? await db.select({ recipients: emailDeliveries.recipients, status: emailDeliveries.status, createdAt: emailDeliveries.createdAt }).from(emailDeliveries).where(eq(emailDeliveries.id, mail.deliveryId))
    : [];
  if (ligne?.recipients.length && ligne.recipients.every(isDeletedEmail)) {
    await recordAttempt(mail.deliveryId!, { suppressed: 'Compte supprimé avant l’envoi' });
    return { status: 'suppressed' };
  }
  if (ligne?.status === 'suppressed') return { status: 'suppressed' };
  const adresse = ligne?.recipients[0];
  if (adresse && adresse.toLowerCase() !== mail.to.toLowerCase()) mail = { ...mail, to: adresse };

  const creeLe = ligne?.createdAt.getTime() ?? mail.creeLe;
  // Une demi-minute de marge : le code est créé juste avant la ligne du journal, et doit encore être lu
  const validite = validiteMin(mail.tag);
  if (validite && creeLe && Date.now() - creeLe > validite * 60_000 - 30_000) {
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { ok: false, error: isCodeTag(mail.tag) ? 'Code périmé avant l’envoi : non envoyé' : 'Invitation expirée avant l’envoi : non envoyée', final: true });
    logger.warn({ tag: mail.tag, deliveryId: mail.deliveryId }, 'Code périmé : non envoyé');
    // Une invitation annonce aussi le compte : personne ne la redemandera, l'équipe doit le savoir
    if (mail.tag === 'staff_invite' || mail.tag === 'account_invite') {
      const { signalerInvitation } = await import('../../modules/emails/emails.invitations.js');
      await signalerInvitation(db, mail.to).catch((err: unknown) => logger.error({ err, deliveryId: mail.deliveryId }, 'Invitation périmée non signalée'));
    }
    return { status: 'failed' };
  }

  const blocked = await quota.suppressionFor(db, mail.to, priority);
  if (blocked) {
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { suppressed: `Adresse en liste de suppression (${blocked})` });
    logger.info({ tag: mail.tag, reason: blocked }, 'E-mail non envoyé : adresse en liste de suppression');
    return { status: 'suppressed' };
  }

  // Compteur en panne : l'e-mail part quand même (un code de connexion ne dépend pas d'une statistique), l'erreur est au journal
  const { decision, rendre } = await quota.reserveSend(db, priority, mail.tag).catch((err: unknown) => {
    logger.error({ err, deliveryId: mail.deliveryId }, 'Quota e-mails illisible : envoi sans le compter');
    return { decision: { defer: false } as const, rendre: async () => undefined };
  });
  if (decision.defer) {
    // Un report pour quota prévient l'équipe, même si aucun envoi n'a franchi le seuil (plafond abaissé : admin-18)
    await quota.checkQuotaThresholds(db).catch((err) => logger.error({ err }, 'alerte quota e-mails : vérification impossible'));
    // Un code reporté serait périmé : échec visible au journal
    if (isCodeTag(mail.tag)) {
      if (mail.deliveryId) await recordAttempt(mail.deliveryId, { ok: false, error: `${decision.reason} (code à usage unique non reporté)`, final: true });
      logger.error({ tag: mail.tag }, 'Part du quota réservée aux connexions : code d’inscription non envoyé');
      return { status: 'failed' };
    }
    const until = new Date(decision.until.getTime() + jitter(priority === 'business' ? 30 : 120));
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { deferred: until, reason: decision.reason });
    return { status: 'deferred', deferredUntil: until };
  }

  let providerId: string | null;
  try {
    const { html, attachments } = await resolveLogo(mail.html);
    // Recette : redirection de tous les envois vers EMAIL_REDIRECT_TO (src/shared/email/redirect.ts)
    ({ id: providerId } = await transport(redirectMail({ ...mail, html, attachments: [...(mail.attachments ?? []), ...attachments] })));
  } catch (err) {
    await rendre().catch((e: unknown) => logger.error({ err: e, deliveryId: mail.deliveryId }, 'E-mail non envoyé, compteur non corrigé'));
    const code = err instanceof ProviderError ? err.code : undefined;
    const message = err instanceof Error ? err.message : String(err);
    // 429 : cadence dépassée → nouvel essai dans quelques secondes ; quota atteint → report, sauf les codes (périmés d'ici là)
    if (code === 'rate_limit_exceeded' || code === 'daily_quota_exceeded' || code === 'monthly_quota_exceeded') {
      if (code !== 'rate_limit_exceeded') await quota.syncQuotaExhausted(db, code === 'daily_quota_exceeded' ? 'day' : 'month');
      if (code !== 'rate_limit_exceeded' && isCodeTag(mail.tag)) {
        if (mail.deliveryId) await recordAttempt(mail.deliveryId, { ok: false, error: `${message} (code à usage unique non reporté)`, final: true });
        logger.error({ tag: mail.tag }, 'Quota Resend atteint : code non envoyé');
        return { status: 'failed' };
      }
      const until =
        code === 'rate_limit_exceeded' ? new Date(Date.now() + 2000 + Math.floor(Math.random() * 8000)) : new Date(quota.nextPeriodStart(code === 'daily_quota_exceeded' ? 'day' : 'month').getTime() + jitter(60));
      if (mail.deliveryId) await recordAttempt(mail.deliveryId, { deferred: until, reason: message });
      return { status: 'deferred', deferredUntil: until };
    }
    // Reprise sans second envoi : même clé d'unicité. Un code périmé d'ici là est arrêté plus haut
    if (mail.deliveryId && enPanne(err) && Date.now() - (creeLe ?? 0) < REPRISE_MAX_MS) {
      const until = repriseApresPanne(creeLe);
      logger.warn({ err, tag: mail.tag, deliveryId: mail.deliveryId }, 'Messagerie en panne : envoi reporté');
      await recordAttempt(mail.deliveryId, { deferred: until, reason: message }).catch((e: unknown) => logger.error({ err: e }, 'Journal des envois non mis à jour'));
      return { status: 'deferred', deferredUntil: until };
    }
    if (mail.deliveryId) {
      await recordAttempt(mail.deliveryId, { ok: false, error: message, final: attempt.attempt >= attempt.maxAttempts }).catch((e) => logger.error({ err: e }, 'Journal des envois non mis à jour'));
    }
    throw err;
  }
  // L'e-mail est parti : une erreur du journal ou du compteur ne doit pas le faire renvoyer (A09-8). Le journal est corrigé
  // plus tard d'après le résultat de la tâche (emails.reprise.ts)
  if (mail.deliveryId) await recordAttempt(mail.deliveryId, { ok: true, providerId }).catch((err: unknown) => logger.error({ err, deliveryId: mail.deliveryId }, 'E-mail envoyé, journal non mis à jour'));
  await quota.checkQuotaThresholds(db).catch((err: unknown) => logger.error({ err, deliveryId: mail.deliveryId }, 'E-mail envoyé, seuils du quota non vérifiés'));
  return { status: 'sent', providerId };
}

/** Nombre de tentatives d'un email en file (doit correspondre à la file BullMQ). */
export const EMAIL_MAX_ATTEMPTS = 5;

/** Contenu conservé pour le renvoi depuis l'admin (jamais pour un code à usage unique ; liens signés masqués, U3). */
const payloadOf = (m: Mail) => (!contenuGarde(m.tag) ? null : { ...masquerLiens({ subject: m.subject, html: m.html, text: m.text }), ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}) });

/**
 * Ordre de passage dans la file (A09-6). Une seule file : deux files doubleraient la cadence autorisée par Resend. Pour
 * BullMQ, une tâche sans priorité passe avant toutes les autres : c'est le cas des e-mails critiques (codes, reçus) et des
 * tâches déjà en file avant ce changement ; ensuite 2, 3, 4.
 */
const RANG: Record<EmailPriority, number | undefined> = { critical: undefined, business: 2, engagement: 3, marketing: 4 };

export function optionsEnvoi(priority: string | undefined, deliveryId?: string): JobsOptions {
  const rang = RANG[normalizePriority(priority) ?? 'business'];
  return { ...(deliveryId ? { jobId: deliveryId } : {}), ...(rang ? { priority: rang } : {}) };
}

/** Identifiant de ligne déduit de la clé d'unicité (forme UUID v8). */
export function idDeCle(cle: string): string {
  const h = createHash('sha256').update(`wisal:mail:${cle}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** `conserve` : le contenu est en base, l'envoi peut être repris sans l'appelant. `deja` : clé déjà utilisée. */
type Inscription = { id?: string | undefined; conserve: boolean; deja?: boolean };

/** Inscrit l'e-mail au journal (ou complète la ligne créée par l'appelant). Un échec du journal ne bloque pas l'envoi. */
async function journal(mail: Mail, tx?: DbOrTx): Promise<Inscription> {
  try {
    const { db: racine, emailDeliveries } = await dbModules();
    const db = tx ?? racine;
    const common = { priority: mail.priority!, audience: mail.audience!, payload: payloadOf(mail), ...(mail.userId === undefined ? {} : { userId: mail.userId }) };
    if (mail.deliveryId) {
      await db.update(emailDeliveries).set(common).where(eq(emailDeliveries.id, mail.deliveryId));
      return { id: mail.deliveryId, conserve: common.payload !== null };
    }
    const [row] = await db
      .insert(emailDeliveries)
      .values({ ...(mail.cle ? { id: idDeCle(mail.cle) } : {}), template: mail.tag ?? 'autre', recipients: [mail.to], subject: journalSubject(mail.subject, mail.tag), maxAttempts: isTest ? 1 : EMAIL_MAX_ATTEMPTS, ...common })
      .onConflictDoNothing()
      .returning({ id: emailDeliveries.id });
    return row ? { id: row.id, conserve: common.payload !== null } : { conserve: false, deja: true };
  } catch (err) {
    // Sans journal, l'unicité ne peut pas être vérifiée : l'appelant reprendra son lot plus tard. Dans une transaction, elle est annulée
    if (mail.cle || tx) throw err;
    logger.error({ err, tag: mail.tag }, 'Journal des envois : ligne non créée');
    return { id: mail.deliveryId, conserve: false };
  }
}

/**
 * Dans une transaction : e-mail finalisé (pied de page compris) et inscrit au journal en même temps que l'action qu'il
 * annonce. Une fois la transaction validée, le remettre à `envoyerInscrits` ; un arrêt entre les deux est rattrapé par la
 * reprise générale (emails.reprise.ts). `null` : adresse d'un compte d'exemple ou supprimé.
 */
export async function inscrireMail(tx: DbOrTx, input: Mail, category: (typeof Journal.$inferInsert)['category'] = null): Promise<Mail | null> {
  if (isExampleEmail(input.to) || isDeletedEmail(input.to)) return null;
  const { emailDeliveries } = await dbModules();
  const mail = await prepareMail(input, tx);
  const [row] = await tx
    .insert(emailDeliveries)
    .values({ category, template: mail.tag ?? 'autre', recipients: [mail.to], subject: journalSubject(mail.subject, mail.tag), maxAttempts: isTest ? 1 : EMAIL_MAX_ATTEMPTS, priority: mail.priority!, audience: mail.audience!, payload: payloadOf(mail), userId: mail.userId ?? null })
    .returning({ id: emailDeliveries.id });
  return { ...mail, deliveryId: row!.id };
}

/** Met en file les e-mails de `inscrireMail`, après la validation. Une erreur n'arrête pas les suivants. */
export async function envoyerInscrits(liste: Mail[]): Promise<void> {
  for (const m of liste) await sendMail(m).catch((err: unknown) => logger.error({ err, deliveryId: m.deliveryId, tag: m.tag }, 'E-mail inscrit au journal, non mis en file : sera repris'));
}

/**
 * Finalise, journalise et met l'e-mail en file (relances automatiques en cas d'échec, reports sans perte).
 * Redis indisponible (A09-3) : si le contenu est au journal, l'e-mail partira par le rapprochement (emails.reprise.ts) et
 * l'appelant continue. Sinon (code à usage unique, jamais conservé), l'erreur est rendue tout de suite à la personne.
 */
export async function sendMail(input: Mail): Promise<DeliverResult | void> {
  // Comptes d'exemple (démo client) : adresses fictives @exemple.wisal.ma, jamais d'envoi réel (ni de quota consommé)
  if (isExampleEmail(input.to)) {
    logger.info({ to: input.to, subject: input.subject, tag: input.tag, ...(env.NODE_ENV === 'development' ? { text: input.text } : {}) }, 'Email vers un compte d’exemple : non envoyé');
    return;
  }
  // Compte supprimé : un envoi serait rejeté et abîmerait la réputation du domaine
  if (isDeletedEmail(input.to)) return;
  // Écriture à clé d'envoi : e-mail inscrit au journal dans sa transaction, mis en file après sa validation
  const tx = transactionEnvoi();
  if (tx) {
    const inscrit = await tx.transaction(async (sp) => {
      const mail = await prepareMail(input, sp);
      return { mail, ...(await journal(mail, sp)) };
    });
    if (!inscrit.deja) apresEnvoi(() => mettreEnFile(inscrit.mail, inscrit), inscrit.conserve ? 'journal' : 'obligatoire');
    return;
  }
  const mail = await prepareMail(input);
  const inscrit = await journal(mail);
  if (inscrit.deja) return;
  return mettreEnFile(mail, inscrit);
}

async function mettreEnFile(mail: Mail, { id: deliveryId, conserve }: Inscription): Promise<DeliverResult | void> {
  const ready = { ...mail, creeLe: Date.now(), ...(deliveryId ? { deliveryId } : {}) };
  if (isTest) return deliverMail(ready);
  try {
    await fileEmails.ajouter('send', ready, optionsEnvoi(ready.priority, deliveryId));
  } catch (err) {
    if (conserve) {
      logger.error({ err, deliveryId, tag: mail.tag }, 'E-mail non mis en file : sera repris depuis le journal');
      return;
    }
    if (deliveryId) await recordAttempt(deliveryId, { ok: false, error: 'File des e-mails indisponible : non envoyé', final: true }).catch((e: unknown) => logger.error({ err: e }, 'Journal des envois non mis à jour'));
    logger.error({ err, deliveryId, tag: mail.tag }, 'E-mail non envoyé : file indisponible');
    throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Service momentanément indisponible. Réessayez dans quelques instants.');
  }
}
