import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DbOrTx } from '../../db/client.js';
import { settings } from '../../db/schema.js';
import { KINDS, type Kind } from '../projets/projets.constants.js';

/**
 * Réglages modifiables par l'équipe Wisal. Chaque clé a un schéma et une valeur par défaut :
 * une valeur absente en base = valeur par défaut. Ajouter une clé ici suffit à la rendre réglable.
 */
/** Une catégorie de notification de l'équipe : adresses validées, en minuscules, sans doublon (20 au plus). */
const teamCategorySchema = z.object({
  enabled: z.boolean(),
  recipients: z
    .array(z.string().trim().toLowerCase().pipe(z.email({ message: 'Adresse email invalide.' })))
    .max(20, '20 adresses au plus par catégorie.')
    .transform((list) => [...new Set(list)]),
});

/** Texte en français et en arabe (pages légales arabes). */
const bilingual = (max: number) => z.object({ fr: z.string().trim().min(1).max(max), ar: z.string().trim().min(1).max(max) });
/** Numéro international : « + », chiffres, espaces, points ou tirets ; 8 à 15 chiffres. */
const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9 .-]{8,24}$/, 'Numéro au format international, par exemple +212 6 61 94 31 27.')
  .refine((v) => /^\d{8,15}$/.test(v.replace(/\D/g, '')), 'Numéro au format international, par exemple +212 6 61 94 31 27.');
/** Préfixe d'adresse du site (« / », « /supply », « /espace/commandes »). */
const pathPrefix = z.string().trim().regex(/^\/[a-z0-9\-/]{0,80}$/, 'Adresse commençant par « / » (minuscules, chiffres, tirets).');

export const SETTINGS = {
  /**
   * Plafonds d'envoi d'e-mails (offre gratuite Resend : 100/jour, 3 000/mois).
   * proMode : offre Pro de Resend (pas de limite par jour) → seul le plafond mensuel s'applique (50 000 sur l'offre Pro).
   * engagementDeferPct / marketingDeferPct : au-delà de ce % du plafond du jour (ou du mois), ces e-mails sont reportés.
   * alertPct : alerte de l'équipe (centre de notifications) au franchissement de ce % du jour ou du mois.
   */
  'emails.quota': {
    schema: z.object({
      proMode: z.boolean().default(false),
      dailyCap: z.number().int().min(1).max(1_000_000),
      monthlyCap: z.number().int().min(1).max(10_000_000),
      engagementDeferPct: z.number().int().min(10).max(100).default(80),
      marketingDeferPct: z.number().int().min(10).max(100).default(50),
      alertPct: z.number().int().min(10).max(100),
    }),
    default: { proMode: false, dailyCap: 100, monthlyCap: 3000, engagementDeferPct: 80, marketingDeferPct: 50, alertPct: 80 },
  },
  /** Career : relance du recruteur quand une candidature reste sans réponse (jours). */
  'career.applicationReminderDays': { schema: z.number().int().min(1).max(30), default: 3 },
  /** Crédits offerts à l'inscription (décision du 27/12/2026 : 10). Au-delà : achat d'un pack ou demande à l'équipe. */
  'credits.welcome': { schema: z.number().int().min(0).max(1000), default: 10 },
  'credits.referral.sponsor': { schema: z.number().int().min(0).max(1000), default: 3 },
  'credits.referral.referee': { schema: z.number().int().min(0).max(1000), default: 2 },
  /** Double authentification obligatoire pour l'équipe Wisal (espace admin). */
  'security.staffMfaRequired': { schema: z.boolean(), default: true },
  /** Coût en crédits des actions payantes (Career : débloquer un CV). */
  'credits.costs': { schema: z.object({ cvUnlock: z.number().int().min(0).max(100) }), default: { cvUnlock: 1 } },
  /** Packs de crédits proposés (payés par virement, crédités par l'équipe ; paiement en ligne plus tard). */
  'credits.packs': {
    schema: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{2,30}$/), label: z.string().min(2).max(60), credits: z.number().int().min(1).max(10_000), priceMad: z.number().int().min(0) })).max(10),
    default: [
      // Prix provisoires TTC (décision 19/12) : l'équipe Wisal les ajuste dans Admin → Paramètres.
      { key: 'starter', label: 'Découverte', credits: 10, priceMad: 290 },
      { key: 'pro', label: 'Pro', credits: 50, priceMad: 1190 },
      { key: 'cabinet', label: 'Cabinet', credits: 150, priceMad: 2990 },
    ] as { key: string; label: string; credits: number; priceMad: number }[],
  },
  /** Wisal Design / Build : nombre maximum de professionnels à qui une demande peut être transmise. */
  'designbuild.maxForwards': { schema: z.number().int().min(1).max(10), default: 3 },
  /** Invitations dans une structure (A07-7) : envois par jour et par structure, invitations ouvertes, envois par adresse et par jour, envois par destinataire toutes structures confondues. */
  'organizations.invitationLimits': {
    schema: z.object({ perDay: z.number().int().min(1).max(500), open: z.number().int().min(1).max(500), perAddress: z.number().int().min(1).max(20), perRecipient: z.number().int().min(1).max(50) }),
    default: { perDay: 20, open: 50, perAddress: 3, perRecipient: 5 },
  },
  'organizations.autoPublishAfterApproval': { schema: z.boolean(), default: true },
  /** Mode de contact par défaut des nouvelles annonces : via l'équipe Wisal ou direct (téléphone visible). */
  'listings.defaultContactMode': { schema: z.enum(['wisal', 'direct']), default: 'wisal' as 'wisal' | 'direct' },
  /** Estimation indicative d'un cabinet : coefficients appliqués au chiffre d'affaires annuel (réglables par l'équipe Wisal). */
  'transfer.valuation': {
    schema: z.object({
      revenueMultipleLow: z.number().min(0).max(5),
      revenueMultipleHigh: z.number().min(0).max(5),
      seniorityBonusPerYear: z.number().min(0).max(0.05),
      seniorityBonusMax: z.number().min(0).max(0.5),
      chairBonus: z.number().min(0).max(0.2),
    }),
    default: { revenueMultipleLow: 0.4, revenueMultipleHigh: 0.7, seniorityBonusPerYear: 0.01, seniorityBonusMax: 0.1, chairBonus: 0.03 },
  },
  /** Formules de rémunération proposées par Wisal pour l'accompagnement d'une cession ; l'équipe choisit la formule active. */
  'transfer.feeFormulas': {
    schema: z.object({
      active: z.string(),
      formulas: z.array(
        z.object({
          key: z.string().regex(/^[a-z_]{2,40}$/),
          label: z.string().min(2).max(80),
          fixedFeeMad: z.number().int().min(0),
          successFeePercent: z.number().min(0).max(20),
          description: z.string().max(500),
        }),
      ).min(1),
    }).refine((v) => v.formulas.some((f) => f.key === v.active), 'La formule active doit exister.'),
    default: {
      active: 'mixed',
      formulas: [
        { key: 'free_listing', label: 'Annonce simple', fixedFeeMad: 0, successFeePercent: 0, description: 'Publication anonyme et mise en relation, sans accompagnement.' },
        { key: 'mixed', label: 'Accompagnement', fixedFeeMad: 15000, successFeePercent: 3, description: 'Forfait d’accompagnement + commission au succès.' },
        { key: 'success_only', label: 'Au succès', fixedFeeMad: 0, successFeePercent: 5, description: 'Aucun frais tant que la cession n’est pas signée.' },
      ],
    },
  },
  /** Taux indicatifs affichés dans le simulateur Finance (jamais présentés comme une offre). */
  'finance.indicativeRates': {
    schema: z.object({
      credit: z.object({ min: z.number().min(0).max(30), max: z.number().min(0).max(30) }),
      leasing: z.object({ min: z.number().min(0).max(30), max: z.number().min(0).max(30) }),
      maxDebtRatio: z.number().min(0.1).max(0.7),
      updatedLabel: z.string().max(80),
    }),
    default: { credit: { min: 5.5, max: 7.5 }, leasing: { min: 6, max: 8.5 }, maxDebtRatio: 0.4, updatedLabel: 'Fourchette indicative, à confirmer par le partenaire' },
  },
  /** Pièces à préparer pour une demande de financement, selon la situation du praticien. */
  'finance.documentsChecklist': {
    schema: z.record(z.enum(['installed', 'installing', 'student']), z.array(z.string().min(2).max(160)).max(30)),
    default: {
      installed: ['Pièce d’identité', 'Diplôme et inscription à l’Ordre', 'Trois derniers bilans ou déclarations fiscales', 'Six derniers relevés bancaires professionnels', 'Devis ou compromis de l’objet à financer'],
      installing: ['Pièce d’identité', 'Diplôme et inscription à l’Ordre', 'Trois derniers bulletins de salaire ou attestations de revenus', 'Six derniers relevés bancaires', 'Devis ou compromis de l’objet à financer', 'Prévisionnel d’activité (si disponible)'],
      student: ['Pièce d’identité', 'Attestation de scolarité ou diplôme', 'Devis de l’équipement ou du projet'],
    } as Record<'installed' | 'installing' | 'student', string[]>,
  },
  /**
   * Étape « Démarches et autorisations » d'un projet de cabinet. NON PUBLIÉE par défaut : rien n'est montré tant qu'un professionnel n'a pas
   * relu la liste. Un point publié exige son organisme, son lien officiel et sa date de vérification ; `reviewedBy` reste interne.
   */
  'projects.formalities': {
    schema: z
      .strictObject({
        published: z.boolean(),
        reviewedBy: z.string().trim().max(160),
        items: z
          .array(
            z.strictObject({
              title: z.string().trim().min(3).max(160),
              description: z.string().trim().max(600),
              authority: z.string().trim().max(160),
              url: z.union([z.literal(''), z.url({ protocol: /^https$/, message: 'Adresse complète, qui commence par https://' }).max(300)]),
              verifiedAt: z.union([z.literal(''), z.iso.date()]),
              kinds: z.array(z.enum(KINDS)).max(KINDS.length),
              published: z.boolean(),
            }),
          )
          .max(60),
      })
      .superRefine((v, ctx) => {
        v.items.forEach((x, i) => {
          if (x.published && !(x.authority && x.url && x.verifiedAt && x.kinds.length)) ctx.addIssue({ code: 'custom', path: ['items', i, 'published'], message: 'Un point publié doit avoir son organisme, son lien officiel, sa date de vérification et au moins un type de projet.' });
        });
        if (v.published && !v.reviewedBy) ctx.addIssue({ code: 'custom', path: ['reviewedBy'], message: 'Indiquez le professionnel qui a validé la liste avant de la publier.' });
        if (v.published && !v.items.some((x) => x.published)) ctx.addIssue({ code: 'custom', path: ['published'], message: 'Publiez au moins un point avant de publier la liste.' });
      }),
    default: { published: false, reviewedBy: '', items: [] } as { published: boolean; reviewedBy: string; items: { title: string; description: string; authority: string; url: string; verifiedAt: string; kinds: Kind[]; published: boolean }[] },
  },
  /** Prix Equip : coefficient global appliqué au prix de base (marge/remise), arrondi. */
  'equip.pricing': {
    schema: z.object({ globalCoefficient: z.number().min(0.1).max(10), roundTo: z.number().int().min(1).max(10_000) }),
    default: { globalCoefficient: 1, roundTo: 10 },
  },
  /** Catalogue All Medical Dental : prévu techniquement, désactivé par défaut. */
  'equip.allMedicalDental': { schema: z.object({ enabled: z.boolean() }), default: { enabled: false } },
  /** Demande identique renvoyée dans ce délai (heures) : rattachée à la première (A06-6). 0 : jamais. */
  'leads.duplicateWindowHours': { schema: z.number().int().min(0).max(720), default: 24 },
  /** Délai de premier contact (minutes ouvrées) par rubrique. */
  'leads.slaMinutes': {
    schema: z.record(z.string(), z.number().int().min(5).max(10_080)),
    default: {
      finance: 60,
      transfer: 60,
      immo: 240,
      equip: 240,
      career: 480,
      academy: 480,
      design: 240,
      build: 240,
      supply: 240,
      campus: 480,
      lab: 240,
      media: 480,
    } as Record<string, number>,
  },
  /** Heures ouvrées de l'équipe Wisal (heure du Maroc) et jours fériés. */
  'leads.businessHours': {
    schema: z.object({
      days: z.record(z.enum(['1', '2', '3', '4', '5', '6', '7']), z.tuple([z.number().min(0).max(24), z.number().min(0).max(24)])),
      holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
      timeZone: z.string(),
    }),
    default: {
      // Décision du 21/12/2026 (Marouane) : l'équipe travaille 7 j/7, de 9 h à 19 h (heures modifiables dans l'admin)
      days: { '1': [9, 19], '2': [9, 19], '3': [9, 19], '4': [9, 19], '5': [9, 19], '6': [9, 19], '7': [9, 19] },
      holidays: [
        '2027-01-01', '2027-01-11', '2027-01-14', '2027-05-01', '2027-07-30', '2027-08-14',
        '2027-08-20', '2027-08-21', '2027-11-06', '2027-11-18',
      ],
      timeZone: 'Africa/Casablanca',
    } as { days: Partial<Record<'1' | '2' | '3' | '4' | '5' | '6' | '7', [number, number]>>; holidays: string[]; timeZone: string },
  },
  /**
   * Délai de rappel promis : horaires, jours fériés et objectif en minutes. SEULE source (décision du 27/12/2026) des textes qui l'annoncent
   * (`{rappel}`, voir leads.promesse.ts), de la date limite donnée pour une demande, et de la mesure (leads.response.ts). Distinct du délai
   * d'alerte interne par rubrique (`leads.slaMinutes`, `leads.businessHours`). Changer ce réglage change les textes et recalcule les mesures.
   */
  'leads.responseHours': {
    schema: z.object({
      days: z
        .partialRecord(z.enum(['1', '2', '3', '4', '5', '6', '7']), z.tuple([z.number().min(0).max(24), z.number().min(0).max(24)]).refine(([a, b]) => b > a))
        .refine((d) => Object.keys(d).length > 0),
      holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100),
      timeZone: z.string().refine((tz) => {
        try {
          new Intl.DateTimeFormat('fr', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }),
      targetMinutes: z.number().int().min(5).max(10_080),
    }),
    default: {
      // Décision du 21/12/2026 : l'équipe rappelle sous 2 h, 7 j/7, de 9 h à 19 h. La promesse affichée et sa mesure ont les mêmes horaires
      days: { '1': [9, 19], '2': [9, 19], '3': [9, 19], '4': [9, 19], '5': [9, 19], '6': [9, 19], '7': [9, 19] },
      holidays: [
        '2027-01-01', '2027-01-11', '2027-01-14', '2027-05-01', '2027-07-30', '2027-08-14',
        '2027-08-20', '2027-08-21', '2027-11-06', '2027-11-18',
      ],
      timeZone: 'Africa/Casablanca',
      targetMinutes: 120,
    } as { days: Partial<Record<'1' | '2' | '3' | '4' | '5' | '6' | '7', [number, number]>>; holidays: string[]; timeZone: string; targetMinutes: number },
  },
  /**
   * Ancien réglage unique des adresses de l'équipe (remplacé par « notifications.team »).
   * Conservé en lecture : tant que « notifications.team » n'est pas enregistré, ses adresses servent aux 4 catégories.
   */
  'leads.teamEmails': { schema: z.array(z.email()).max(50), default: [] as string[] },
  /**
   * Notifications email de l'équipe, par catégorie : activée ou non, et destinataires.
   * Sans destinataire ou désactivée : aucun email, mais l'événement reste dans le centre de notifications de l'admin.
   */
  'notifications.team': {
    schema: z.object({
      new_lead: teamCategorySchema,
      overdue_callback: teamCategorySchema,
      chat_message: teamCategorySchema,
      daily_summary: teamCategorySchema,
      /** Cartes : seuil du quota gratuit Google atteint. Absent des réglages enregistrés avant son ajout : reprend « Résumé quotidien ». */
      map_quota: teamCategorySchema.optional(),
      /** E-mails : seuil d'alerte du plafond Resend (jour ou mois) atteint. Absent : reprend « Résumé quotidien ». */
      email_quota: teamCategorySchema.optional(),
      /** Automatisations (#55) : rapport hebdomadaire, échec de sauvegarde, file de modération. Absent : reprend « Résumé quotidien ». */
      weekly_report: teamCategorySchema.optional(),
      backup_alert: teamCategorySchema.optional(),
      moderation_queue: teamCategorySchema.optional(),
      /** Droits d'accès non appliqués (outbox). Sans destinataire : envoyés aux super administrateurs. */
      system_alert: teamCategorySchema.optional(),
      /** Achat payé par carte puis annulé ou refusé. Absent : reprend « Résumé quotidien ». */
      payment_refund: teamCategorySchema.optional(),
    }),
    default: {
      new_lead: { enabled: true, recipients: [] },
      overdue_callback: { enabled: true, recipients: [] },
      chat_message: { enabled: true, recipients: [] },
      daily_summary: { enabled: true, recipients: [] },
      map_quota: { enabled: true, recipients: [] },
      email_quota: { enabled: true, recipients: [] },
      weekly_report: { enabled: true, recipients: [] },
      backup_alert: { enabled: true, recipients: [] },
      moderation_queue: { enabled: true, recipients: [] },
      system_alert: { enabled: true, recipients: [] },
      payment_refund: { enabled: true, recipients: [] },
    } as Record<'new_lead' | 'overdue_callback' | 'chat_message' | 'daily_summary' | 'map_quota' | 'email_quota' | 'weekly_report' | 'backup_alert' | 'moderation_queue' | 'system_alert' | 'payment_refund', { enabled: boolean; recipients: string[] }>,
  },
  /** Nombre d'annonces « À la une » affichées au-dessus des résultats (0 = encart masqué). */
  /** Titre et description SEO par rubrique (pages d'accueil des rubriques), modifiables par la rédaction. */
  'seo.rubrics': {
    schema: z.partialRecord(z.enum(['immo', 'transfer', 'finance', 'equip', 'career', 'campus', 'academy', 'design', 'build', 'supply', 'lab', 'media']), z.object({ title: z.string().trim().max(70).optional(), description: z.string().trim().max(170).optional(), ogImage: z.string().max(300).optional(), noindex: z.boolean().optional() })),
    default: {} as Partial<Record<string, { title?: string; description?: string; ogImage?: string; noindex?: boolean }>>,
  },
  /**
   * Pages catégories (#51 : /immo/type/…, /career/metier/…, /equip/categorie/…, /academy/theme/…) : sous ce nombre de
   * contenus publiés, la page existe mais n'est pas indexée (noindex) ni dans le plan du site (pas de page mince).
   */
  'seo.categoryMinItems': { schema: z.number().int().min(1).max(50), default: 3 },
  'promotions.maxFeatured': { schema: z.number().int().min(0).max(3), default: 3 },
  /**
   * « À la une » vendu en ligne aux annonceurs (paiement CMI) : formules durée / prix / priorité dans la rotation.
   * Prix 0 = formule non vendue en ligne (comme les packs de crédits) : l'équipe fixe les prix dans l'admin.
   */
  'promotions.offers': {
    schema: z
      .array(z.object({ key: z.string().regex(/^[a-z0-9_]{2,30}$/), label: z.string().min(2).max(60), days: z.number().int().min(1).max(90), priceMad: z.number().int().min(0).max(100_000), priority: z.number().int().min(1).max(10) }))
      .max(6),
    default: [
      // Prix provisoires TTC (décision 19/12) : l'équipe Wisal les ajuste dans Admin → Paramètres.
      { key: 'semaine', label: '7 jours', days: 7, priceMad: 149, priority: 5 },
      { key: 'mois', label: '30 jours', days: 30, priceMad: 449, priority: 5 },
    ] as { key: string; label: string; days: number; priceMad: number; priority: number }[],
  },
  /** Academy : paiement par carte des formations payantes (sinon règlement direct à l'organisateur) et délais. */
  'academy.payments': {
    schema: z.object({ online: z.boolean(), waitlistPayHours: z.number().int().min(2).max(168) }),
    default: { online: true, waitlistPayHours: 48 },
  },
  /**
   * Supply : identité du vendeur affichée sur la boutique, les reçus et les devis.
   * Champs vides (défaut, décision du 21/12/2026) : mentions légales, e-mail et téléphone repris de l'identité de la
   * société (`company.identity`, ICE et IF seulement s'ils sont renseignés) et du contact public (`contact.public`).
   */
  'supply.seller': {
    schema: z.object({ name: z.string().min(2).max(120), legalMentions: z.string().max(500), contactEmail: z.string().max(200), contactPhone: z.string().max(40) }),
    default: { name: 'ALL MEDICAL SARL AU', legalMentions: '', contactEmail: '', contactPhone: '' },
  },
  /** Supply : TVA. Prix saisis TTC ; taux par défaut des nouveaux produits et taux appliqué aux frais de livraison (points de base). */
  'supply.vat': {
    schema: z.object({ defaultRateBp: z.number().int().min(0).max(10_000), shippingRateBp: z.number().int().min(0).max(10_000) }),
    default: { defaultRateBp: 2000, shippingRateBp: 2000 },
  },
  /** Supply : livraison gratuite au-delà d'un montant (centimes) ; frais par défaut pour une ville non listée (null = ville refusée). */
  'supply.shipping': {
    schema: z.object({ freeThresholdCents: z.number().int().min(0), defaultFeeCents: z.number().int().min(0).nullable() }),
    default: { freeThresholdCents: 90_000, defaultFeeCents: 5_000 } as { freeThresholdCents: number; defaultFeeCents: number | null },
  },
  /** Supply : moyens de paiement proposés et durée de validité des devis. */
  'supply.checkout': {
    schema: z.object({ cod: z.boolean(), cmi: z.boolean(), quoteValidityDays: z.number().int().min(1).max(90) }),
    default: { cod: true, cmi: true, quoteValidityDays: 15 },
  },
  /**
   * Version des conditions d'utilisation à faire accepter (#59) : changer la valeur (ex. « 2 ») fait réaccepter les CGU et
   * la politique de confidentialité à chaque client à sa prochaine visite de l'espace. À ne changer que pour une
   * modification importante des textes (une correction de forme ne demande pas de nouvelle acceptation).
   */
  'legal.termsVersion': { schema: z.string().trim().regex(/^[A-Za-z0-9._-]{1,20}$/, 'Lettres, chiffres, point, tiret (20 caractères au plus).'), default: 'v1' },
  /**
   * Identité légale de l'éditeur (décision du 21/12/2026) : mentions légales, CGU, CGV, confidentialité (jetons
   * {{societe.*}} des pages légales), pied des e-mails, reçus et devis PDF. ICE et IF vides = ligne non affichée.
   * Jamais de numéro de CIN ni de date de naissance du gérant (extrait du RC) : aucun champ prévu pour cela.
   */
  'company.identity': {
    schema: z.object({
      name: z.string().trim().min(2).max(120),
      legalForm: bilingual(160),
      capitalMad: z.number().int().min(0).max(1_000_000_000_000),
      rcNumber: z.string().trim().max(40),
      rcCity: bilingual(80),
      rcCourt: bilingual(160),
      address: bilingual(250),
      publicationDirector: bilingual(160),
      ice: z.string().trim().regex(/^(\d{15})?$/, 'ICE : 15 chiffres (laisser vide s’il n’est pas encore connu).'),
      taxId: z.string().trim().regex(/^(\d{4,12})?$/, 'IF : chiffres uniquement (laisser vide s’il n’est pas encore connu).'),
    }),
    default: {
      name: 'ALL MEDICAL',
      legalForm: { fr: 'société à responsabilité limitée à associé unique (SARL AU)', ar: 'شركة ذات مسؤولية محدودة ذات شريك وحيد' },
      capitalMad: 100_000,
      rcNumber: '39985',
      rcCity: { fr: 'Meknès', ar: 'مكناس' },
      rcCourt: { fr: 'Tribunal de première instance de Meknès', ar: 'المحكمة الابتدائية بمكناس' },
      address: { fr: 'Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès, Maroc', ar: 'زنقة 13 رقم C4، حي مولاي إسماعيل RCD، مكناس، المغرب' },
      publicationDirector: { fr: 'M. Mouhsine Chbiki, gérant', ar: 'السيد محسن شبيكي، المسير' },
      ice: '',
      taxId: '',
    },
  },
  /**
   * Contact public de l'équipe Wisal (décision du 21/12/2026) : téléphone (aussi WhatsApp), e-mails et horaires affichés
   * sur le site, dans les textes légaux (jetons {{contact.*}}), sur les reçus et dans les mentions de paiement.
   */
  'contact.public': {
    schema: z.object({
      phone: phoneSchema,
      email: z.string().trim().toLowerCase().pipe(z.email({ message: 'Adresse e-mail invalide.' })),
      privacyEmail: z.string().trim().toLowerCase().pipe(z.email({ message: 'Adresse e-mail invalide.' })),
      hours: bilingual(80),
    }),
    default: {
      phone: '+212 6 61 94 31 27',
      email: 'contact@wisal.ma',
      privacyEmail: 'donnees@wisal.ma',
      hours: { fr: '7 j/7, 9 h – 19 h', ar: 'طيلة أيام الأسبوع، من 9 صباحاً إلى 7 مساءً' },
    },
  },
  /**
   * Bouton WhatsApp flottant du site et bouton « paiement via WhatsApp » (décision du 21/12/2026) : simple lien wa.me
   * (aucun script tiers, aucun cookie). Messages préremplis par contexte : page ({lien}), annonce ({titre}, {lien}), commande ({reference}), paiement ({titre} = ce qui est réglé).
   * Pages : préfixes d'adresses où le bouton s'affiche (« / » = tout le site) puis préfixes exclus.
   */
  'whatsapp.widget': {
    schema: z.object({
      enabled: z.boolean(),
      number: phoneSchema,
      messages: z.object({
        page: z.string().trim().min(2).max(300),
        listing: z.string().trim().min(2).max(300),
        order: z.string().trim().min(2).max(300),
        payment: z.string().trim().min(2).max(300),
      }),
      include: z.array(pathPrefix).min(1).max(30),
      exclude: z.array(pathPrefix).max(30),
      paymentButton: z.boolean(),
    }),
    default: {
      enabled: true,
      number: '+212 6 61 94 31 27',
      messages: {
        page: 'Bonjour Wisal.ma, j’ai une question ({lien}).',
        listing: 'Bonjour Wisal.ma, je vous contacte au sujet de « {titre} » : {lien}',
        order: 'Bonjour Wisal.ma, j’ai une question sur ma commande {reference}.',
        payment: 'Bonjour Wisal.ma, je souhaite régler {titre} : pouvez-vous m’envoyer les coordonnées bancaires ou répondre à ma question sur le paiement ?',
      },
      include: ['/'],
      exclude: ['/connexion', '/inscription', '/mot-de-passe-oublie', '/conditions/accepter', '/apercu'],
      paymentButton: true,
    },
  },
  /** Paiements en ligne : délai avant qu'un paiement non abouti soit considéré abandonné (stock rendu). */
  /**
   * Journal des e-mails (tech-07, loi 09-08) : durée de conservation des lignes (adresse, objet, statut), en mois.
   * Au-delà, les lignes sont supprimées chaque nuit par le worker. Défaut 12 mois, à faire valider par le conseil juridique.
   */
  'emails.retentionMonths': { schema: z.number().int().min(1).max(120), default: 12 },
  'payments.expiryMinutes': { schema: z.number().int().min(10).max(24 * 60), default: 60 },
  /**
   * Cartes et adresses : mode (auto = Google tant que le seuil n'est pas atteint), seuil de bascule et
   * plafonds gratuits mensuels par SKU Google (source : developers.google.com/maps/billing-and-pricing/pricing-categories,
   * consultée le 17/12/2026 : 10 000 par SKU Essentials, 5 000 par SKU Pro, 1 000 par SKU Enterprise).
   */
  'geo.providers': {
    schema: z.object({
      mode: z.enum(['auto', 'google', 'selfhosted']),
      thresholdPct: z.number().int().min(10).max(100),
      caps: z.object({
        dynamic_maps: z.number().int().min(0).max(10_000_000),
        autocomplete_requests: z.number().int().min(0).max(10_000_000),
        place_details_essentials: z.number().int().min(0).max(10_000_000),
        geocoding: z.number().int().min(0).max(10_000_000),
      }),
    }),
    default: {
      mode: 'auto' as 'auto' | 'google' | 'selfhosted',
      thresholdPct: 80,
      caps: { dynamic_maps: 10_000, autocomplete_requests: 10_000, place_details_essentials: 10_000, geocoding: 10_000 },
    },
  },
  /**
   * Stockage léger (docs/rubriques/stockage.md) — photos : qualité WebP (grande taille et vignette) et plus grand côté
   * conservé. Les originaux ne sont jamais gardés ; les tailles servies à l'écran sont produites par le site (next/image).
   */
  'storage.images': {
    schema: z.object({ quality: z.number().int().min(60).max(95), thumbQuality: z.number().int().min(50).max(90), maxPx: z.number().int().min(800).max(2560) }),
    default: { quality: 80, thumbQuality: 75, maxPx: 1600 },
  },
  /**
   * Tailles maximales des envois, en Mo (jamais au-dessus des plafonds techniques : photo 10, document 25, Lab 50, vidéo 80).
   * cvMb : CV et lettres (Career), plus bas que les autres documents.
   */
  'storage.limits': {
    schema: z.object({
      imageMb: z.number().int().min(1).max(10),
      documentMb: z.number().int().min(1).max(25),
      cvMb: z.number().int().min(1).max(25),
      labFileMb: z.number().int().min(1).max(50),
      videoMb: z.number().int().min(5).max(80),
    }),
    default: { imageMb: 10, documentMb: 25, cvMb: 5, labFileMb: 50, videoMb: 80 },
  },
  /**
   * Documents : optimisation à l'enregistrement (PDF via qpdf + photos internes réduites, scans JPEG sans métadonnées,
   * PNG sans perte, empreintes 3D compressées sans perte) et dédoublonnage par empreinte SHA-256.
   */
  'storage.documents': {
    schema: z.object({
      compressPdf: z.boolean(),
      pdfImageMaxPx: z.number().int().min(1200).max(4000),
      pdfJpegQuality: z.number().int().min(60).max(95),
      optimizeImages: z.boolean(),
      compress3d: z.boolean(),
      dedupe: z.boolean(),
    }),
    default: { compressPdf: true, pdfImageMaxPx: 2500, pdfJpegQuality: 80, optimizeImages: true, compress3d: true, dedupe: true },
  },
  /**
   * Cycle de vie des fichiers (la durée de la corbeille est le réglage `trash.retentionDays`) : CV des candidatures
   * sans nouvelle depuis N mois (loi 09-08 ; 0 = désactivé tant que le conseil juridique n'a pas validé la durée),
   * fichiers temporaires abandonnés, médias inutilisés de la médiathèque (0 = jamais supprimés automatiquement).
   */
  'storage.retention': {
    schema: z.object({
      cvApplicationMonths: z.number().int().min(0).max(120),
      tempHours: z.number().int().min(1).max(168),
      unusedMediaDays: z.number().int().min(0).max(365),
    }),
    // Décision du 21/12/2026 : candidatures et CV effacés 24 mois sans nouvelle (usage des référentiels de recrutement)
    default: { cvApplicationMonths: 24, tempHours: 24, unusedMediaDays: 0 },
  },
  /**
   * Corbeille commune (#66) : nombre de jours pendant lesquels un contenu supprimé reste restaurable avant d'être
   * effacé définitivement (fichiers compris). S'applique aux contenus mis à la corbeille APRÈS le changement : la date
   * d'effacement d'un élément déjà dans la corbeille ne change pas (pas d'effacement surprise).
   */
  'trash.retentionDays': { schema: z.number().int().min(7).max(365), default: 30 },
  /**
   * Journal d'audit (#65) : durée de conservation, en mois (5 ans par défaut ; 12 mois au moins). Au-delà, les lignes
   * sont supprimées chaque nuit par le worker — seule suppression autorisée : le journal reste en ajout seul
   * (modification et suppression refusées par la base en dehors de cette purge).
   */
  'audit.retentionMonths': { schema: z.number().int().min(12).max(120), default: 60 },
  /**
   * Conservation limitée des dossiers clos (loi 09-08), livrée désactivée. `approvalRef` : référence de l'avis juridique, exigée pour
   * activer, comme un essai à blanc récent (contrôlé par la route). `excludedReferences` : dossiers à garder (litige).
   */
  'privacy.retention': {
    schema: z
      .strictObject({
        enabled: z.boolean(),
        months: z.number().int().min(36).max(120),
        approvalRef: z.string().trim().min(3).max(200).nullable(),
        excludedReferences: z.array(z.string().trim().min(3).max(200)).max(1000),
      })
      .refine((v) => !v.enabled || v.approvalRef !== null, { path: ['approvalRef'], message: 'Indiquez la référence de l’avis juridique avant d’activer la purge.' }),
    default: { enabled: false, months: 36, approvalRef: null as string | null, excludedReferences: [] as string[] },
  },
  /**
   * Studio visuel (lot L-MEDIA) : budget mensuel de génération d'images et coût estimé d'une image par fournisseur, dans la
   * devise du fournisseur. Aucun prix supposé : le coût OpenAI est vide tant que l'équipe ne l'a pas saisi d'après la grille
   * du jour, et toute génération OpenAI est alors refusée. Au-delà du plafond du mois, refus net.
   */
  'visuels.budget': {
    schema: z.object({
      plafondMensuel: z.number().min(0).max(100_000),
      devise: z.string().trim().min(1).max(10),
      coutParImage: z.object({
        factice: z.number().min(0).max(100),
        sdcpp: z.number().min(0).max(100),
        openai: z.number().min(0).max(100).nullable(),
      }),
    }),
    default: { plafondMensuel: 0, devise: 'USD', coutParImage: { factice: 0, sdcpp: 0, openai: null } } as {
      plafondMensuel: number;
      devise: string;
      coutParImage: { factice: number; sdcpp: number; openai: number | null };
    },
  },
  /**
   * Studio visuel : termes refusés dans les précisions et le prompt final (sans accents ni casse). Une image générée
   * n'illustre jamais un patient, un avant/après, une marque ou un logo, un témoignage ni une certification.
   */
  'visuels.termesInterdits': {
    schema: z.array(z.string().trim().min(2).max(40)).max(200),
    default: ['patient', 'patiente', 'avant/après', 'avant-après', 'avant après', 'before/after', 'logo', 'marque', 'témoignage', 'certification', 'certifié', 'radiographie', 'prestataire'],
  },
  /**
   * Mesure d'audience (Umami auto-hébergé, sans cookie) et Search Console — écran Statistiques → Réglages.
   * disabledEvents : événements du plan de marquage coupés (docs/rubriques/statistiques.md) ; hosts : domaines du site
   * dont les pages sont mesurées (les autres sont ignorées : recette, copies) ; retentionMonths : purge des données
   * Umami plus anciennes ; searchConsole.siteUrl : propriété Search Console (« sc-domain:wisal.ma » ou une URL).
   */
  'stats.tracking': {
    schema: z.strictObject({
      enabled: z.boolean(),
      pageviews: z.boolean(),
      webVitals: z.boolean(),
      /** Part des visites dont les Core Web Vitals sont mesurés (%). */
      webVitalsSamplePct: z.number().int().min(0).max(100),
      respectDoNotTrack: z.boolean(),
      excludeStaff: z.boolean(),
      excludeExamples: z.boolean(),
      disabledEvents: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(50).transform((l) => [...new Set(l)]),
      hosts: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]{3,100}$/)).min(1).max(10),
      retentionMonths: z.number().int().min(1).max(60),
      cacheMinutes: z.number().int().min(0).max(1440),
      searchConsole: z.strictObject({
        siteUrl: z.string().trim().max(200).regex(/^(sc-domain:[a-z0-9.-]+|https?:\/\/[^\s]+)$/),
        inspectPages: z.number().int().min(0).max(100),
        cacheMinutes: z.number().int().min(5).max(1440),
      }),
      weeklyReport: z.boolean(),
    }),
    default: {
      enabled: true,
      pageviews: true,
      webVitals: true,
      webVitalsSamplePct: 100,
      respectDoNotTrack: true,
      excludeStaff: true,
      excludeExamples: true,
      disabledEvents: [] as string[],
      hosts: ['wisal.ma', 'www.wisal.ma'],
      retentionMonths: 25,
      cacheMinutes: 5,
      searchConsole: { siteUrl: 'sc-domain:wisal.ma', inspectPages: 20, cacheMinutes: 360 },
      weeklyReport: true,
    },
  },
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]['schema']>;

export async function getSetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  const def = SETTINGS[key];
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  if (!row) return def.default as SettingValue<K>;
  const parsed = def.schema.safeParse(row.value);
  return (parsed.success ? parsed.data : def.default) as SettingValue<K>;
}

export async function setSetting<K extends SettingKey>(
  db: DbOrTx,
  key: K,
  value: unknown,
  actorId: string,
): Promise<SettingValue<K>> {
  const parsed = SETTINGS[key].schema.parse(value) as SettingValue<K>;
  await db
    .insert(settings)
    .values({ key, value: parsed, updatedById: actorId })
    .onConflictDoUpdate({ target: settings.key, set: { value: parsed, updatedById: actorId } });
  return parsed;
}

/** Vrai si la clé a été enregistrée en base (et pas seulement sa valeur par défaut). */
export async function isSettingStored(db: DbOrTx, key: SettingKey): Promise<boolean> {
  const [row] = await db.select({ key: settings.key }).from(settings).where(eq(settings.key, key));
  return Boolean(row);
}
