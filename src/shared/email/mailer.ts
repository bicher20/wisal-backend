import { eq, sql } from 'drizzle-orm';
import { Resend } from 'resend';
import { env, isTest } from '../../config/env.js';
import { isDeletedEmail, isExampleEmail } from '../example-data.js';
import { getEmailQueue } from '../jobs/queues.js';
import { logger } from '../utils/logger.js';
import { resolveLogo, type InlineAttachment } from './design/assets.js';
import { FOOTER_SLOT, renderFooter } from './design/shell.js';
import { EMAIL_FOOTER_DEFAULTS, footerFallback, withPublisher, type EmailFooterTexts } from './design/footer.constants.js';
import { frameText } from './design/text.js';
import { redirectMail } from './redirect.js';
import { audienceFor, isBulk, isCodeTag, journalSubject, normalizePriority, priorityFor, type EmailAudience, type EmailPriority } from './policy.js';

export { EMAIL_PRIORITIES, type EmailPriority } from './policy.js';

export type Mail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  tag?: string;
  /** Ligne du journal des envois (créée par sendMail si absente). */
  deliveryId?: string;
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
  const { data, error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    ...(mail.headers && Object.keys(mail.headers).length ? { headers: mail.headers } : {}),
    ...(mail.attachments?.length ? { attachments: mail.attachments } : {}),
    ...(mail.tag ? { tags: [{ name: 'type', value: mail.tag.replace(/[^A-Za-z0-9_-]/g, '_') }] } : {}),
  });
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
export async function prepareMail(mail: Mail): Promise<Mail> {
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
  const texts = await footerTexts();
  const html = mail.html.includes(FOOTER_SLOT) ? mail.html.replace(FOOTER_SLOT, renderFooter(footer, texts)) : mail.html;
  return { ...mail, html, text: frameText(mail.text, footer, texts), priority, audience, headers, prepared: true };
}

/** Textes du pied de page tels que rédigés dans l'admin (dictionnaire `email.pied.*`, admin-14) ; défauts du code sinon. */
async function footerTexts(): Promise<EmailFooterTexts> {
  try {
    const content = await import('../../modules/content/content.service.js');
    const { db } = await dbModules();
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
 * Envoi effectif (appelé par le worker, ou directement en test) :
 * liste de suppression → plafonds et priorités → envoi → compteurs.
 * Un report (plafond, 429) ne consomme pas de tentative : le worker remet le travail en attente jusqu'à la date indiquée.
 */
export async function deliverMail(input: Mail, attempt = { attempt: 1, maxAttempts: 1 }): Promise<DeliverResult> {
  const mail = await prepareMail(input);
  const priority = mail.priority!;
  const quota = await import('../../modules/emails/emails.service.js');
  const { db } = await dbModules();

  const blocked = await quota.suppressionFor(db, mail.to, priority);
  if (blocked) {
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { suppressed: `Adresse en liste de suppression (${blocked})` });
    logger.info({ tag: mail.tag, reason: blocked }, 'E-mail non envoyé : adresse en liste de suppression');
    return { status: 'suppressed' };
  }

  const decision = await quota.quotaDecision(db, priority);
  if (decision.defer) {
    const until = new Date(decision.until.getTime() + jitter(priority === 'business' ? 30 : 120));
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { deferred: until, reason: decision.reason });
    // Un report pour quota prévient l'équipe, même si aucun envoi n'a franchi le seuil (plafond abaissé : admin-18)
    await quota.checkQuotaThresholds(db).catch((err) => logger.error({ err }, 'alerte quota e-mails : vérification impossible'));
    return { status: 'deferred', deferredUntil: until };
  }

  try {
    const { html, attachments } = await resolveLogo(mail.html);
    // Recette : redirection de tous les envois vers EMAIL_REDIRECT_TO (src/shared/email/redirect.ts)
    const { id } = await transport(redirectMail({ ...mail, html, attachments: [...(mail.attachments ?? []), ...attachments] }));
    await quota.recordSent(db);
    if (mail.deliveryId) await recordAttempt(mail.deliveryId, { ok: true, providerId: id });
    return { status: 'sent', providerId: id };
  } catch (err) {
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
    if (mail.deliveryId) {
      await recordAttempt(mail.deliveryId, { ok: false, error: message, final: attempt.attempt >= attempt.maxAttempts }).catch((e) => logger.error({ err: e }, 'Journal des envois non mis à jour'));
    }
    throw err;
  }
}

/** Nombre de tentatives d'un email en file (doit correspondre à la file BullMQ). */
export const EMAIL_MAX_ATTEMPTS = 5;

/** Contenu conservé pour le renvoi depuis l'admin (jamais pour un code à usage unique). */
const payloadOf = (m: Mail) => (isCodeTag(m.tag) ? null : { subject: m.subject, html: m.html, text: m.text, ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}) });

/** Inscrit l'e-mail au journal (ou complète la ligne créée par l'appelant). Un échec du journal ne bloque pas l'envoi. */
async function journal(mail: Mail): Promise<string | undefined> {
  try {
    const { db, emailDeliveries } = await dbModules();
    const common = { priority: mail.priority!, audience: mail.audience!, payload: payloadOf(mail) };
    if (mail.deliveryId) {
      await db.update(emailDeliveries).set(common).where(eq(emailDeliveries.id, mail.deliveryId));
      return mail.deliveryId;
    }
    const [row] = await db
      .insert(emailDeliveries)
      .values({ template: mail.tag ?? 'autre', recipients: [mail.to], subject: journalSubject(mail.subject, mail.tag), maxAttempts: isTest ? 1 : EMAIL_MAX_ATTEMPTS, ...common })
      .returning({ id: emailDeliveries.id });
    return row?.id;
  } catch (err) {
    logger.error({ err, tag: mail.tag }, 'Journal des envois : ligne non créée');
    return mail.deliveryId;
  }
}

/** Finalise, journalise et met l'e-mail en file (relances automatiques en cas d'échec, reports sans perte). */
export async function sendMail(input: Mail): Promise<DeliverResult | void> {
  // Comptes d'exemple (démo client) : adresses fictives @exemple.wisal.ma, jamais d'envoi réel (ni de quota consommé)
  if (isExampleEmail(input.to)) {
    logger.info({ to: input.to, subject: input.subject, tag: input.tag, ...(env.NODE_ENV === 'development' ? { text: input.text } : {}) }, 'Email vers un compte d’exemple : non envoyé');
    return;
  }
  // Compte supprimé : un envoi serait rejeté et abîmerait la réputation du domaine
  if (isDeletedEmail(input.to)) return;
  const mail = await prepareMail(input);
  const deliveryId = await journal(mail);
  const ready = { ...mail, ...(deliveryId ? { deliveryId } : {}) };
  if (isTest) return deliverMail(ready);
  await getEmailQueue().add('send', ready, deliveryId ? { jobId: deliveryId } : {});
}
