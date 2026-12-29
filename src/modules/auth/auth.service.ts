import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { textOf } from '../content/content.service.js';
import { attachGuestLeads } from '../leads/leads.service.js';
import type { Db, DbOrTx } from '../../db/client.js';
import { memberships, organizations, users, type User } from '../../db/schema.js';
import { env } from '../../config/env.js';
import { sendMail } from '../../shared/email/mailer.js';
import { personName } from '../../shared/validation/noms.js';
import { AppError } from '../../shared/utils/AppError.js';
import { generateReferralCode, generateToken } from '../../shared/utils/crypto.js';
import type { GoogleProfile } from './google.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { check, enqueueTuples, orgRef, PLATFORM, userRef } from '../authz/authz.service.js';
import { addCredits, getBalance } from '../credits/credits.service.js';
import { getSetting } from '../settings/settings.service.js';
import { renderMail } from '../emails/emails.templates.js';
import { ORG_FOR_ACCOUNT, type RegisterInput } from './auth.schema.js';
import { consumeOtp, issueOtp, otpBlocked, type Purpose } from './otp.service.js';
import { assertNotImitating } from '../organizations/organizations.imitation.js';
import { KEEP_VERSION } from '../organizations/organizations.practice.js';
import { hashPassword, verifyPassword } from './password.js';
import { createSession, passwordMark, revokeAllSessions, type LoginStep, type Tokens } from './session.service.js';
import { forgetDevices, isTrustedDevice, trustDevice } from './devices.service.js';
import { verifySecondFactor } from '../mfa/mfa.service.js';
import { currentTermsVersion, termsRequired } from './terms.js';

type Ctx = { ip?: string | undefined; userAgent?: string | undefined };

/** Réponse identique que le compte existe ou non (pas d'énumération des emails). */
/** Même réponse pour toute adresse (pas d'énumération) ; texte du dictionnaire. */
export const GENERIC_SENT = {
  get message() {
    return textOf('api.compte.code_envoye');
  },
};

/** Parcours sans session : seule réponse à un code refusé, que le compte existe ou non (A07-6). */
const codeRefused = () => AppError.badRequest('OTP_INVALID', 'Code invalide ou expiré. Demandez un nouveau code.');
/** Un code bloqué (trop d'essais) prouverait que le compte existe : rendu comme un code faux. Les autres erreurs passent. */
const hideLock = (err: unknown): never => {
  throw err instanceof AppError && ['OTP_LOCKED', 'OTP_INVALID'].includes(err.code) ? codeRefused() : err;
};

async function findByEmail(db: Db, email: string): Promise<User | undefined> {
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
  return u;
}

/**
 * Compte resté tel qu'il a été lu : à mettre dans l'écriture qui suit une vérification (code, mot de passe, Google). L'équipe a pu changer
 * l'adresse ou désactiver le compte entre les deux : ce que l'ancienne boîte a prouvé ne vaut plus.
 */
const unchanged = (u: User) => and(eq(users.id, u.id), eq(users.email, u.email), eq(users.status, u.status));

/**
 * Envoie un code tout juste créé. Plafond quotidien d'essais atteint : le code serait refusé, l'e-mail l'explique à sa place. Seul
 * le titulaire le lit ; la réponse à l'écran ne change pas (B5, E5).
 */
async function mailCode(db: Db, user: Pick<User, 'id' | 'email' | 'firstName'>, purpose: Purpose, code: string) {
  const template = purpose === 'login' ? 'login_otp' : purpose;
  const key = (await otpBlocked(db, user.id, purpose)) ? 'otp_blocked' : template;
  const mail = await renderMail(db, key, { firstName: user.firstName, ...(key === 'otp_blocked' ? { link: `${env.WEB_URL}/contact` } : { code }) });
  await sendMail({ to: user.email, ...mail, tag: key, userId: user.id, ...(key === 'otp_blocked' ? { priority: 'critical' as const } : {}) });
}

type NewAccount = {
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  phone: string;
  accountType: RegisterInput['accountType'];
  organizationName?: string | undefined;
  city?: string | undefined;
  referralCode?: string | undefined;
  status?: 'pending_email' | 'active';
  googleSub?: string;
};

/** Crée le compte, son parrain éventuel et sa structure (cabinet, agence…) avec les droits OpenFGA. */
async function insertUserWithOrg(tx: DbOrTx, input: NewAccount, ctx: Ctx): Promise<User> {
  let referredById: string | null = null;
  if (input.referralCode) {
    const [sponsor] = await tx.select({ id: users.id }).from(users).where(eq(users.referralCode, input.referralCode));
    referredById = sponsor?.id ?? null;
  }
  const [user] = await tx
    .insert(users)
    .values({
      email: input.email,
      passwordHash: input.passwordHash,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone,
      accountType: input.accountType,
      referralCode: generateReferralCode(),
      referredById,
      status: input.status ?? 'pending_email',
      emailVerifiedAt: input.status === 'active' ? new Date() : null,
      googleSub: input.googleSub ?? null,
      // Créer son compte vaut acceptation (mention sous le bouton) : on garde la preuve (date + versions des textes)
      termsAcceptedAt: new Date(),
      termsVersion: await currentTermsVersion(tx),
    })
    .returning();
  const u = user!;
  const orgType = ORG_FOR_ACCOUNT[input.accountType as keyof typeof ORG_FOR_ACCOUNT];
  if (orgType && input.organizationName) {
    await assertNotImitating(tx, input.organizationName);
    const [org] = await tx.insert(organizations).values({ type: orgType, name: input.organizationName, city: input.city ?? null }).returning({ id: organizations.id });
    await tx.insert(memberships).values({ userId: u.id, organizationId: org!.id, role: 'owner' });
    await enqueueTuples(tx, {
      writes: [
        { user: PLATFORM, relation: 'platform', object: orgRef(org!.id) },
        { user: userRef(u.id), relation: 'owner', object: orgRef(org!.id) },
      ],
    });
  }
  await audit(tx, { actorId: u.id, action: 'auth.register', targetType: 'user', targetId: u.id, ip: ctx.ip, meta: { accountType: input.accountType, google: Boolean(input.googleSub) } });
  return u;
}

/** Crédits de bienvenue et de parrainage, versés une seule fois quand l'email est prouvé. */
async function rewardNewAccount(tx: DbOrTx, user: Pick<User, 'id' | 'referredById'>) {
  const welcome = await getSetting(tx, 'credits.welcome');
  await addCredits(tx, { userId: user.id, amount: welcome, reason: 'welcome', referenceId: 'welcome' });
  if (user.referredById) {
    const sponsorAmount = await getSetting(tx, 'credits.referral.sponsor');
    const refereeAmount = await getSetting(tx, 'credits.referral.referee');
    await addCredits(tx, { userId: user.referredById, amount: sponsorAmount, reason: 'referral_sponsor', referenceId: user.id });
    await addCredits(tx, { userId: user.id, amount: refereeAmount, reason: 'referral_referee', referenceId: user.referredById });
  }
}

export async function register(db: Db, input: RegisterInput, ctx: Ctx) {
  const existing = await findByEmail(db, input.email);
  if (existing) {
    // Compte en attente : on renvoie un code. Compte actif : rien de visible côté client.
    if (existing.status === 'pending_email') {
      // Compte jamais confirmé : c'est la dernière personne qui s'inscrit (et qui recevra le code) qui fixe le mot de passe.
      // Sinon un tiers pourrait créer le compte avec l'adresse d'autrui et garder SON mot de passe après la confirmation.
      await db.update(users).set({ passwordHash: await hashPassword(input.password) }).where(unchanged(existing));
      await resendVerification(db, input.email).catch(() => undefined);
    } else {
      // Même coût de calcul qu'une vraie inscription : le temps de réponse ne révèle pas que l'adresse a un compte
      await hashPassword(input.password);
      logger.info({ userId: existing.id }, 'Inscription sur un email déjà utilisé');
    }
    return GENERIC_SENT;
  }

  const passwordHash = await hashPassword(input.password);
  const code = await db
    .transaction(async (tx) => {
      const u = await insertUserWithOrg(tx, { ...input, passwordHash }, ctx);
      return { user: u, code: await issueOtp(tx, u.id, 'verify_email') };
    })
    .catch((err: unknown) => {
      // Même inscription envoyée deux fois en même temps (double clic) : le premier envoi a créé le compte et son code
      const pg = ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint?: string };
      if (pg.code === '23505' && pg.constraint === 'users_email_uq') return null;
      throw err;
    });
  if (!code) return GENERIC_SENT;

  await mailCode(db, code.user, 'verify_email', code.code);
  return GENERIC_SENT;
}

export async function resendVerification(db: Db, email: string) {
  const user = await findByEmail(db, email);
  if (!user || user.status !== 'pending_email') return GENERIC_SENT;
  try {
    const code = await issueOtp(db, user.id, 'verify_email');
    await mailCode(db, user, 'verify_email', code);
  } catch (err) {
    // Délai entre deux codes non écoulé : même réponse générique
    if (!(err instanceof AppError && err.status === 429)) throw err;
  }
  return GENERIC_SENT;
}

export async function verifyEmail(db: Db, email: string, code: string, ctx: Ctx): Promise<{ user: User; tokens: Tokens; deviceToken: string }> {
  const user = await findByEmail(db, email);
  if (!user || user.status !== 'pending_email') throw codeRefused();
  // Hors transaction : un essai raté doit rester compté
  await consumeOtp(db, user.id, 'verify_email', code).catch(hideLock);

  return db.transaction(async (tx) => {
    const [active] = await tx
      .update(users)
      .set({ status: 'active', emailVerifiedAt: new Date(), lastLoginAt: new Date() })
      .where(unchanged(user))
      .returning();
    if (!active) throw codeRefused();

    await rewardNewAccount(tx, user);
    await attachGuestLeads(tx, active);

    await audit(tx, { actorId: user.id, action: 'auth.email_verified', targetType: 'user', targetId: user.id, ip: ctx.ip });
    const tokens = await createSession(tx, active, ctx);
    // L'appareil qui vient de prouver l'accès à l'email devient de confiance
    const deviceToken = await trustDevice(tx, user.id, ctx.userAgent);
    return { user: active, tokens, deviceToken };
  });
}

export type LoginResult =
  | { kind: 'session'; user: User; tokens: Tokens }
  | { kind: 'challenge'; step: LoginStep; user: User };

/**
 * Connexion en une ou deux étapes :
 * - équipe Wisal avec double authentification → code de l'application (TOTP) ;
 * - appareil inconnu → code envoyé par email ;
 * - appareil de confiance → session immédiate.
 */
export async function login(db: Db, email: string, password: string, ctx: Ctx & { deviceToken?: string | undefined }): Promise<LoginResult> {
  const user = await findByEmail(db, email);
  const ok = await verifyPassword(user?.passwordHash, password);
  if (!user || !ok) {
    await audit(db, { actorId: user?.id ?? null, action: 'auth.login_failed', ip: ctx.ip, meta: { email } });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email ou mot de passe incorrect.');
  }
  // Ces messages n'apparaissent qu'avec le bon mot de passe : pas de fuite d'information
  if (user.status === 'pending_email') throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Confirmez d’abord votre adresse email.');
  if (user.status === 'disabled') throw new AppError(403, 'ACCOUNT_DISABLED', 'Ce compte est désactivé. Contactez l’équipe Wisal.');

  if (user.totpEnabledAt) return { kind: 'challenge', step: 'totp', user };
  if (!(await isTrustedDevice(db, user.id, ctx.deviceToken))) {
    try {
      const code = await issueOtp(db, user.id, 'login');
      await mailCode(db, user, 'login', code);
    } catch (err) {
      // Un code vient d'être envoyé : on poursuit avec celui-ci
      if (!(err instanceof AppError && err.status === 429)) throw err;
    }
    return { kind: 'challenge', step: 'email_otp', user };
  }
  return { kind: 'session', ...(await openSession(db, user, ctx, null)) };
}

async function openSession(db: Db, user: User, ctx: Ctx, mfaVerifiedAt: Date | null) {
  return db.transaction(async (tx) => {
    // Date de modification gardée : une connexion ne change pas la fiche qu'un modérateur a lue. Compte relu sous verrou :
    // mot de passe, adresse ou double authentification changés depuis leur vérification, aucune session que ce changement n'a pas vue
    const [same] = await tx.update(users).set({ lastLoginAt: new Date(), ...KEEP_VERSION }).where(and(unchanged(user), eq(users.passwordHash, user.passwordHash), mfaVerifiedAt ? isNotNull(users.totpEnabledAt) : undefined)).returning({ id: users.id });
    if (!same) throw AppError.unauthorized('Session expirée. Reconnectez-vous.');
    await audit(tx, { actorId: user.id, action: 'auth.login', targetType: 'user', targetId: user.id, ip: ctx.ip, meta: { mfa: Boolean(mfaVerifiedAt) } });
    return { user, tokens: await createSession(tx, user, ctx, undefined, mfaVerifiedAt) };
  });
}

/** Seconde étape : code email (appareil inconnu) ou code TOTP / code de secours (équipe). */
export async function completeLogin(db: Db, challenge: { userId: string; step: LoginStep; passwordMark: string }, code: string, ctx: Ctx) {
  const [user] = await db.select().from(users).where(eq(users.id, challenge.userId));
  if (!user || user.status !== 'active') throw AppError.unauthorized('Session expirée. Reconnectez-vous.');
  if (challenge.passwordMark !== passwordMark(user.passwordHash)) throw AppError.unauthorized('Étape de connexion expirée. Recommencez.');
  if (challenge.step === 'email_otp') {
    await consumeOtp(db, user.id, 'login', code);
    const deviceToken = await trustDevice(db, user.id, ctx.userAgent);
    return { ...(await openSession(db, user, ctx, null)), deviceToken };
  }
  if (!(await verifySecondFactor(db, user.id, code, ctx.ip))) {
    throw AppError.badRequest('MFA_INVALID', 'Code invalide.');
  }
  return { ...(await openSession(db, user, ctx, new Date())), deviceToken: undefined };
}

export async function resendLoginOtp(db: Db, userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user || user.status !== 'active') throw AppError.unauthorized();
  const code = await issueOtp(db, user.id, 'login');
  await mailCode(db, user, 'login', code);
  return GENERIC_SENT;
}

// ------------------------------------------------------------------ Connexion par code e-mail (sans mot de passe)

/**
 * « Recevoir un code par e-mail » : envoie un code de connexion à usage unique (10 minutes, haché, 5 essais).
 * Réponse identique que le compte existe ou non. Seuls les comptes actifs reçoivent un code ; un compte
 * en attente de confirmation reçoit à la place son code de confirmation (même écran côté site).
 */
export async function requestLoginCode(db: Db, email: string, ctx: Ctx) {
  const user = await findByEmail(db, email);
  if (!user || user.status === 'disabled') {
    await audit(db, { actorId: user?.id ?? null, action: 'auth.login_code_requested', ip: ctx.ip, meta: { email, sent: false } });
    return GENERIC_SENT;
  }
  if (user.status === 'pending_email') {
    await resendVerification(db, user.email);
    await audit(db, { actorId: user.id, action: 'auth.login_code_requested', targetType: 'user', targetId: user.id, ip: ctx.ip, meta: { sent: 'verify_email' } });
    return GENERIC_SENT;
  }
  try {
    const code = await issueOtp(db, user.id, 'login_code');
    await mailCode(db, user, 'login_code', code);
    await audit(db, { actorId: user.id, action: 'auth.login_code_requested', targetType: 'user', targetId: user.id, ip: ctx.ip, meta: { sent: true } });
  } catch (err) {
    // Délai entre deux codes non écoulé : même réponse (le site affiche son propre compte à rebours)
    if (!(err instanceof AppError && err.status === 429)) throw err;
  }
  return GENERIC_SENT;
}

export type LoginCodeResult =
  | { kind: 'session'; user: User; tokens: Tokens; deviceToken: string }
  | { kind: 'challenge'; step: 'totp'; user: User };

/**
 * Vérifie le code de connexion. Le code prouve l'accès à l'email (premier facteur) :
 * - client : session ouverte (mêmes cookies que la connexion par mot de passe), appareil de confiance ;
 * - équipe Wisal : la double authentification (TOTP) reste exigée ensuite ; un membre de l'équipe sans TOTP
 *   activé doit passer par son mot de passe (l'email seul ne doit jamais suffire à enrôler un second facteur).
 */
export async function verifyLoginCode(db: Db, email: string, code: string, ctx: Ctx): Promise<LoginCodeResult> {
  const user = await findByEmail(db, email);
  // Compte jamais confirmé : le code reçu est son code de confirmation, qui active le compte et ouvre la session
  if (user?.status === 'pending_email') return { kind: 'session', ...(await verifyEmail(db, email, code, ctx)) };
  if (!user || user.status !== 'active') {
    await audit(db, { actorId: user?.id ?? null, action: 'auth.login_code_failed', ip: ctx.ip, meta: { email, reason: 'compte' } });
    throw codeRefused();
  }
  try {
    // Hors transaction : un essai raté doit rester compté
    await consumeOtp(db, user.id, 'login_code', code);
  } catch (err) {
    await audit(db, { actorId: user.id, action: 'auth.login_code_failed', targetType: 'user', targetId: user.id, ip: ctx.ip, meta: { reason: err instanceof AppError ? err.code : 'erreur' } });
    return hideLock(err);
  }
  if (user.totpEnabledAt) {
    await audit(db, { actorId: user.id, action: 'auth.login_code_totp_required', targetType: 'user', targetId: user.id, ip: ctx.ip });
    return { kind: 'challenge', step: 'totp', user };
  }
  if (user.kind === 'staff') {
    await audit(db, { actorId: user.id, action: 'auth.login_code_failed', targetType: 'user', targetId: user.id, ip: ctx.ip, meta: { reason: 'staff_sans_totp' } });
    throw new AppError(403, 'MFA_SETUP_REQUIRED', 'L’équipe Wisal se connecte avec son mot de passe pour activer la double authentification.');
  }
  return db.transaction(async (tx) => {
    // Date de modification gardée : une connexion ne change pas la fiche qu'un modérateur a lue
    const [same] = await tx.update(users).set({ lastLoginAt: new Date(), ...KEEP_VERSION }).where(unchanged(user)).returning({ id: users.id });
    if (!same) throw codeRefused();
    await audit(tx, { actorId: user.id, action: 'auth.login', targetType: 'user', targetId: user.id, ip: ctx.ip, meta: { method: 'email_code', mfa: false } });
    const tokens = await createSession(tx, user, ctx);
    return { kind: 'session' as const, user, tokens, deviceToken: await trustDevice(tx, user.id, ctx.userAgent) };
  });
}

export async function forgotPassword(db: Db, email: string) {
  const user = await findByEmail(db, email);
  if (!user || user.status !== 'active') return GENERIC_SENT;
  try {
    const code = await issueOtp(db, user.id, 'reset_password');
    await mailCode(db, user, 'reset_password', code);
  } catch (err) {
    // Délai entre deux codes : même réponse générique
    if (!(err instanceof AppError && err.status === 429)) throw err;
  }
  return GENERIC_SENT;
}

export async function resetPassword(db: Db, email: string, code: string, newPassword: string, ctx: Ctx) {
  const user = await findByEmail(db, email);
  if (!user || user.status !== 'active') throw codeRefused();
  await consumeOtp(db, user.id, 'reset_password', code).catch(hideLock);
  const passwordHash = await hashPassword(newPassword);
  await db.transaction(async (tx) => {
    const [same] = await tx.update(users).set({ passwordHash, ...KEEP_VERSION }).where(unchanged(user)).returning({ id: users.id });
    if (!same) throw codeRefused();
    await revokeAllSessions(tx, user.id);
    await forgetDevices(tx, user.id);
    await audit(tx, { actorId: user.id, action: 'auth.password_reset', targetType: 'user', targetId: user.id, ip: ctx.ip });
  });
  return { message: textOf('api.compte.mot_de_passe_modifie') };
}

export async function getProfile(db: Db, userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw AppError.unauthorized();
  const orgs = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      type: organizations.type,
      city: organizations.city,
      verificationStatus: organizations.verificationStatus,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(eq(memberships.userId, userId));
  return {
    ...publicUser(user),
    credits: await getBalance(db, userId),
    organizations: orgs,
    termsAcceptedAt: user.termsAcceptedAt,
    termsRequired: termsRequired(user, await getSetting(db, 'legal.termsVersion')),
    ...(user.kind === 'staff' ? { staffPermissions: await staffPermissions(userId), mfaRequired: await getSetting(db, 'security.staffMfaRequired') } : {}),
  };
}

/** Droits effectifs d'un membre de l'équipe sur la plateforme (relations `can_*` vraies) : menu de l'admin par rôle (admin-02). */
export const STAFF_PERMISSIONS = [
  'can_access_admin', 'can_manage_users', 'can_manage_settings', 'can_moderate', 'can_manage_leads', 'can_edit_content', 'can_manage_catalog',
  'can_manage_notifications', 'can_manage_promotions', 'can_manage_orders', 'can_manage_payments', 'can_supervise_lab', 'can_supervise_career',
  'can_manage_tags', 'can_manage_taxonomy', 'can_manage_content', 'can_manage_wisal_content', 'can_purge_content', 'can_manage_accounts',
  'can_erase_accounts', 'can_view_audit', 'can_view_stats',
] as const;

/** OpenFGA arrêté : 503, jamais une liste vide que l'admin lirait comme « aucun droit ». La session reste en place. */
export async function staffPermissions(userId: string): Promise<string[]> {
  const ok = await Promise.all(STAFF_PERMISSIONS.map((r) => check(userId, r, PLATFORM)));
  return STAFF_PERMISSIONS.filter((_r, i) => ok[i]);
}

/**
 * Acceptation des conditions d'utilisation et de la politique de confidentialité depuis l'espace (#59) : comptes créés
 * par l'équipe (première connexion) ou nouvelle version réglée. Date et version enregistrées comme à l'inscription.
 */
export async function acceptTerms(db: Db, userId: string, ip?: string) {
  await db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u) throw AppError.unauthorized();
    const version = await currentTermsVersion(tx);
    await tx.update(users).set({ termsAcceptedAt: new Date(), termsVersion: version, ...KEEP_VERSION }).where(eq(users.id, userId));
    await audit(tx, { actorId: userId, action: 'auth.terms_accepted', targetType: 'user', targetId: userId, ip, meta: { version, previous: u.termsVersion ?? null, firstAcceptance: !u.termsAcceptedAt } });
  });
  return getProfile(db, userId);
}

/** Champs exposés au client : jamais l'empreinte du mot de passe. */
export function publicUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    phone: u.phone,
    kind: u.kind,
    accountType: u.accountType,
    status: u.status,
    referralCode: u.referralCode,
    emailVerifiedAt: u.emailVerifiedAt,
    mfaEnabled: Boolean(u.totpEnabledAt),
    professionalVerification: u.professionalVerification,
    createdAt: u.createdAt,
  };
}

// ------------------------------------------------------------------ Connexion Google

export type GoogleResult =
  | { kind: 'session'; user: User; tokens: Tokens; deviceToken: string }
  | { kind: 'complete_profile'; profile: GoogleProfile };

/**
 * « Continuer avec Google » (praticiens et autres comptes, jamais l'équipe Wisal).
 * Google prouve l'adresse email : compte en attente activé, appareil de confiance.
 */
export async function loginWithGoogle(db: Db, profile: GoogleProfile, ctx: Ctx): Promise<GoogleResult> {
  const [bySub] = await db.select().from(users).where(eq(users.googleSub, profile.sub));
  const user = bySub ?? (await findByEmail(db, profile.email));
  if (!user) return { kind: 'complete_profile', profile };
  if (user.kind === 'staff') throw new AppError(403, 'GOOGLE_NOT_FOR_STAFF', 'L’équipe Wisal se connecte avec son mot de passe et la double authentification.');
  if (user.status === 'disabled') throw new AppError(403, 'ACCOUNT_DISABLED', 'Ce compte est désactivé. Contactez l’équipe Wisal.');
  // Compte déjà lié : l'identifiant Google fait foi, pas l'adresse (une adresse d'entreprise peut être réattribuée)
  if (user.googleSub && user.googleSub !== profile.sub) {
    await audit(db, { actorId: user.id, action: 'auth.google_mismatch', targetType: 'user', targetId: user.id, ip: ctx.ip });
    throw AppError.conflict('GOOGLE_ACCOUNT_MISMATCH', 'Ce compte Wisal est lié à un autre compte Google. Connectez-vous avec un code reçu par e-mail.');
  }
  return db.transaction(async (tx) => {
    const wasPending = user.status === 'pending_email';
    // Compte jamais confirmé : son mot de passe a pu être choisi par n'importe qui (inscription avec l'adresse d'autrui,
    // « pré-détournement de compte »). Google prouve que l'adresse appartient à la personne qui se connecte maintenant :
    // le mot de passe inconnu est remplacé par une valeur aléatoire (le titulaire en choisit un via « mot de passe oublié »).
    const [u] = await tx
      .update(users)
      .set({
        googleSub: profile.sub,
        // Une connexion ne change pas la fiche qu'un modérateur a lue
        ...KEEP_VERSION,
        lastLoginAt: new Date(),
        ...(wasPending ? { status: 'active' as const, emailVerifiedAt: new Date(), passwordHash: await hashPassword(generateToken(32)) } : {}),
      })
      .where(and(unchanged(user), user.googleSub ? eq(users.googleSub, user.googleSub) : undefined))
      .returning();
    if (!u) throw AppError.unauthorized('Session expirée. Reconnectez-vous.');
    if (wasPending) {
      await rewardNewAccount(tx, user);
      await attachGuestLeads(tx, u);
    }
    await audit(tx, { actorId: user.id, action: 'auth.login_google', targetType: 'user', targetId: user.id, ip: ctx.ip });
    const tokens = await createSession(tx, u, ctx);
    return { kind: 'session' as const, user: u, tokens, deviceToken: await trustDevice(tx, user.id, ctx.userAgent) };
  });
}

/** Prénom ou nom donné par Google, s'il suit la règle de l'inscription. */
export const nameFromGoogle = (value: string | undefined): string | null => personName.safeParse(value).data ?? null;

/** Première connexion Google : le praticien complète son type de compte, téléphone et structure. */
export async function completeGoogleSignup(
  db: Db,
  profile: GoogleProfile,
  input: Omit<RegisterInput, 'email' | 'password' | 'firstName' | 'lastName'> & { firstName?: string | undefined; lastName?: string | undefined },
  ctx: Ctx,
) {
  // Nom donné par Google : même règle que l'inscription. Absent ou refusé, la personne le saisit, avec le même jeton (Z5)
  const [firstName, lastName] = [input.firstName ?? nameFromGoogle(profile.givenName), input.lastName ?? nameFromGoogle(profile.familyName)];
  if (!firstName || !lastName) throw AppError.badRequest('NAME_REQUIRED', 'Saisissez votre prénom et votre nom.');
  if (await findByEmail(db, profile.email)) throw AppError.conflict('ACCOUNT_EXISTS', 'Un compte existe déjà : reconnectez-vous avec Google.');
  const passwordHash = await hashPassword(generateToken(32));
  return db.transaction(async (tx) => {
    const u = await insertUserWithOrg(
      tx,
      { ...input, email: profile.email, firstName, lastName, passwordHash, status: 'active', googleSub: profile.sub },
      ctx,
    );
    await rewardNewAccount(tx, u);
    await attachGuestLeads(tx, u);
    const tokens = await createSession(tx, u, ctx);
    return { user: u, tokens, deviceToken: await trustDevice(tx, u.id, ctx.userAgent) };
  });
}
