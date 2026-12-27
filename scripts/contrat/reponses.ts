/**
 * Réponses des parcours essentiels, écrites d'après les vraies réponses et vérifiées par tests/api-reponses.test.ts.
 * Un schéma liste les champs garantis à l'appelant : une réponse peut en contenir d'autres, qui ne font pas partie du contrat.
 * Ajouter un champ ici oblige à le garder ; ajouter une route oblige à la jouer dans le test.
 */
import { z } from 'zod';

const id = z.uuid();
const s = z.string();
const n = z.number();
const b = z.boolean();
const date = z.iso.datetime();
const nul = <T extends z.ZodType>(t: T) => t.nullable();
const liste = <T extends z.ZodType>(t: T) => z.object({ items: z.array(t) });
const page = <T extends z.ZodType>(t: T) => liste(t).extend({ total: n, page: n, pages: n });
const cree = z.object({ id, slug: s, status: s });
const message = z.object({ message: s });

// ---------------------------------------------------------------- Compte
const utilisateur = z.object({ id, email: s, firstName: s, lastName: s, phone: nul(s), kind: s, accountType: nul(s), status: s, referralCode: nul(s), emailVerifiedAt: nul(date), mfaEnabled: b, createdAt: date });
const connecte = z.object({ user: utilisateur });
const etape = z.object({ step: s });
const profil = utilisateur.extend({ credits: n, organizations: z.array(z.object({ id, name: s, type: s, city: nul(s), verificationStatus: s, role: s })), termsAcceptedAt: nul(date), termsRequired: b });

// ---------------------------------------------------------------- Annonces (Immobilier, Cession, Emploi)
const variante = z.object({ w: n, url: s, type: s });
const carte = z.object({
  id, slug: s, rubric: s, transaction: s, category: s, title: s, city: s, district: nul(s), price: nul(n), priceUnit: nul(s), surfaceM2: nul(n),
  featured: b, verified: b, isExample: b, publisher: nul(s), publishedAt: nul(date), photo: nul(s), photoVariants: z.array(variante), photosCount: n, lat: nul(n), lng: nul(n),
});
/** Toutes les images avec leur origine : pour l'annonceur seulement ; `photos` ne contient que les vraies photos. */
const photoItems = z.array(z.object({ id, large: s, small: s, width: nul(n), height: nul(n), variants: z.array(variante), origine: s })).optional();
const fiche = { photoItems, description: s, contactMode: s, photos: z.array(z.object({ id, large: s, small: s, width: nul(n), height: nul(n), variants: z.array(variante) })) };
const cession = carte.extend({ keyFigures: z.object({ revenueRange: nul(s), chairs: nul(n), yearsActive: nul(n) }) });
const offre = carte.extend({ job: z.object({ experienceLevel: nul(s), schedule: nul(s), salaryMax: nul(n), salaryPeriod: nul(s), startDate: nul(s) }) });

// ---------------------------------------------------------------- Demandes et CRM
/** Où en est une demande : même forme pour le client et pour l'équipe. */
const suite = z.object({
  step: s, stepLabel: s, steps: z.array(z.object({ key: s, state: z.enum(['done', 'waiting', 'next']), at: nul(date), names: z.array(s), label: s, description: s })),
  presentedTo: z.array(s), retained: nul(s), cancelledBy: nul(s), callbackBy: nul(date),
});
const demande = z.object({ id, reference: s, rubric: s, rubricLabel: s, type: s, title: s, status: s, createdAt: date });
const lead = z.object({
  id, reference: s, rubric: s, type: s, city: nul(s), subjectType: nul(s), subjectId: nul(s), stage: s, stageLabel: s, stageKind: s, assigneeId: nul(id), slaDueAt: nul(date), firstContactAt: nul(date),
  closedAt: nul(date), invoicedAt: nul(date), recontactAt: nul(date), followUpAt: nul(date), followUpNote: nul(s), priority: n, createdAt: date, isExample: b,
  requester: nul(z.object({ id, firstName: s, lastName: s, email: s, phone: nul(s) })), guest: nul(z.object({ name: nul(s), email: nul(s), phone: nul(s) })),
  /** À afficher : coordonnées saisies (`form`), sinon celles du compte connecté (`account`). */
  contact: nul(z.object({ name: nul(s), email: nul(s), phone: nul(s), source: z.enum(['form', 'account']) })),
  labels: z.array(z.unknown()),
});
const leadChange = z.object({ id, reference: s, stageId: id, assigneeId: nul(id) });

// ---------------------------------------------------------------- Cession : dossier
const acces = z.object({
  id, listingId: id, listingTitle: s, listingSlug: s, status: s, reopenable: b, message: nul(s), ndaVersion: s, ndaAcceptedAt: date, createdAt: date, closedBy: nul(s), prequalifiedAt: nul(date), revokedAt: nul(date),
  /** Accord du repreneur en vigueur ; sinon, côté cédant : `message` vide, prénom remplacé par un libellé, `buyer.id` = celui de la demande. */
  identityShared: b, shareConsentAt: nul(date), shareWithdrawnAt: nul(date),
  buyer: z.object({ id, firstName: s, lastName: s, accountType: nul(s) }),
});

// ---------------------------------------------------------------- Projets d'aménagement
/** Accords par partenaire (A06-1) : `version` se renvoie avec l'accord, `text` s'affiche tel quel. */
const texteAccord = { version: s, text: s };
const accords = {
  consents: z.array(z.object({ partnerId: id, partnerName: s, grantedAt: date, withdrawnAt: nul(date), offer: nul(z.object(texteAccord)) })),
  consentRequests: z.array(z.object({ partnerId: id, partnerName: s, ...texteAccord })),
  generalConsentAt: nul(date),
};
const attente = { heldAt: nul(date), heldOrganizationId: nul(id) };
const offreDevis = z.object({ forwardId: id, proName: s, amountMad: nul(n), delayWeeks: nul(n), message: s, validUntil: nul(date), documentId: nul(id), quotedAt: date, chosen: b });
const devisRecu = offreDevis.extend({ quoteId: id, profileSlug: s, verified: b });
const projetCrm = z.object({
  id, rubric: s, status: s, chosenAt: nul(date), quotes: z.array(offreDevis.extend({ id })), documents: z.array(z.object({ id, filename: s, mime: s, sizeBytes: n, createdAt: date })),
  forwards: z.array(z.object({ id, proName: s, profileSlug: s, verified: b, status: s, forwardedAt: date, viewedAt: nul(date), respondedAt: nul(date), declineReason: nul(s), consentAt: nul(s) })),
});
const rappel = z.object({ id, followUpAt: nul(date), followUpNote: nul(s), priority: n });
const projet = z.object({ id, reference: s, rubric: s, city: nul(s), status: s, createdAt: date });
const monProjet = projet.extend({ journey: suite, message: nul(s), timeline: z.array(z.object({ type: s, note: nul(s), createdAt: date })), quotes: z.array(devisRecu), documents: z.array(z.unknown()), professionals: z.array(z.object({ forwardId: id, name: s, slug: s, consentAt: nul(date), consent: z.object({ name: s, ...texteAccord }), canConsent: b })) });
const projetRecu = z.object({ forwardId: id, reference: s, rubric: s, city: nul(s), projectStatus: s, status: s, forwardedAt: date });

// ---------------------------------------------------------------- Fournitures
const produit = z.object({ id, isExample: b, slug: s, name: s, brand: nul(s), image: nul(s), priceFromCents: nul(n), compareAtCents: nul(n), multiplePrices: b, inStock: b });
const panier = z.object({
  items: z.array(z.object({ variantId: id, slug: s, productName: s, variantLabel: s, sku: s, qty: n, unitPriceCents: n, lineTotalCents: n, image: nul(s), problem: nul(s), maxQty: n })),
  count: n, subtotalCents: n, freeShippingThresholdCents: nul(n), remainingForFreeShippingCents: nul(n),
});
const commande = z.object({
  code: s, status: s, paymentMethod: s, paymentState: s, createdAt: date, contact: z.object({ firstName: s, lastName: s, email: s, phone: s }),
  shipping: z.object({ address: s, city: s, postalCode: nul(s), trackingNumber: nul(s) }),
  items: z.array(z.object({ productName: s, variantLabel: s, sku: s, unitPriceCents: n, qty: n, lineTotalCents: n })),
  subtotalCents: n, discountCents: n, shippingCents: n, totalCents: n, promoCode: nul(s), cancelReason: nul(s), history: z.array(z.object({ status: s, note: nul(s), at: date })), canCancel: b, canPay: b,
});

// ---------------------------------------------------------------- Formation
const cours = z.object({ id, isExample: b, slug: s, title: s, summary: s, theme: s, format: s, level: s, language: s, audiences: z.array(s), durationHours: nul(n) });
const inscrit = z.object({ id, status: s, createdAt: date, paidOnline: b, paymentDueAt: nul(date) });

// ---------------------------------------------------------------- Bon de laboratoire
const bon = z.object({
  id, reference: s, labOrganizationId: id, patientRef: s, workType: s, workTypeLabel: s, teeth: z.array(n), material: nul(s), materialLabel: nul(s), shadeSystem: nul(s), shade: nul(s), dueDate: nul(s), notes: nul(s),
  status: s, statusLabel: s, cancelReason: nul(s), createdAt: date, updatedAt: date,
});

// ---------------------------------------------------------------- Emploi
const personne = z.object({ id, firstName: s, lastName: s });

export const REPONSES: Record<string, Record<number, z.ZodType>> = {
  'GET /api/auth/csrf': { 200: z.object({ csrfToken: s, idempotency: z.literal(true) }) },
  'POST /api/auth/register': { 202: message },
  'POST /api/auth/verify-email': { 200: connecte },
  'GET /api/auth/me': { 200: profil },
  'POST /api/auth/login': { 202: etape },
  'POST /api/auth/login/verify': { 200: connecte },
  'POST /api/auth/login/code': { 202: message },
  'POST /api/auth/login/code/verify': { 200: connecte },
  'GET /api/notifications': { 200: z.object({ items: z.array(z.object({ id, type: s, title: s, body: nul(s), createdAt: date })), unread: n }) },

  'POST /api/immo/my-listings': { 201: cree },
  'GET /api/immo/my-listings': { 200: liste(carte.extend({ status: s, rejectionReason: nul(s), viewsCount: n, contactsCount: n, expiresAt: nul(date), deletable: b })) },
  'GET /api/immo/listings': { 200: page(carte).extend({ featuredTotal: n, featured: z.array(carte), perPage: n }) },
  'GET /api/immo/listings/{slug}': { 200: carte.extend(fiche) },
  'POST /api/immo/listings/{id}/contact': { 201: z.object({ reference: s, callbackBy: nul(date) }) },
  'GET /api/admin/moderation/listings': { 200: liste(z.object({ id, rubric: s, transaction: s, category: s, status: s, title: s, slug: s, description: s, city: s, price: nul(n), ownerId: id, rejectionReason: nul(s), createdAt: date, updatedAt: date, ...attente })) },
  'POST /api/admin/moderation/listings/{id}/decision': { 200: z.object({ id, slug: s, status: s, rejectionReason: nul(s), publishedAt: nul(date), updatedAt: date, ...attente }) },

  'POST /api/leads': { 201: z.object({ id: nul(id), reference: s, callbackBy: nul(date) }) },
  'GET /api/leads/mine': { 200: liste(demande.extend({ step: s, stepLabel: s, callbackBy: nul(date), consentAsked: b })) },
  'GET /api/leads/mine/{id}': { 200: demande.extend({ journey: suite, projectRequestId: nul(id), city: nul(s), message: nul(s), firstContactAt: nul(date), closedAt: nul(date), documents: z.array(z.unknown()), canAddDocuments: b, ...accords }) },
  'GET /api/admin/crm/leads': { 200: liste(lead).extend({ total: n }) },
  'GET /api/admin/crm/leads/{id}': {
    200: lead.extend({ journey: suite, message: nul(s), data: z.record(s, z.unknown()), partnerConsentAt: nul(date), lostReasonId: nul(id), events: z.array(z.object({ id, type: s, actorId: nul(id), body: nul(s), meta: z.unknown(), actorKind: s, actorName: nul(s), createdAt: date })), projectRequest: nul(projetCrm), clientRequestClosed: b.optional(), cabinetProject: nul(z.object({ id, name: s, kind: s, city: nul(s), steps: z.array(z.object({ key: s, state: s })) })), consents: accords.consents, consentRequests: accords.consentRequests }),
  },
  'POST /api/admin/crm/leads/{id}/activities': { 201: z.object({ id, leadId: id, type: s, body: nul(s), createdAt: date }) },
  'POST /api/admin/crm/leads/{id}/stage': { 200: leadChange },
  'POST /api/admin/crm/leads/{id}/assign': { 200: leadChange },
  'PATCH /api/admin/crm/leads/{id}/follow-up': { 200: rappel },
  'POST /api/admin/crm/leads/{id}/project-choice': { 200: projetCrm },
  'POST /api/admin/crm/leads/{id}/project-reopen': { 200: projetCrm },
  'PATCH /api/admin/crm/leads/{id}/priority': { 200: rappel },

  'POST /api/transfer/my-listings': { 201: cree },
  'GET /api/transfer/listings': { 200: page(cession).extend({ featuredTotal: n, featured: z.array(cession), perPage: n }) },
  'GET /api/transfer/listings/{slug}': { 200: cession.extend(fiche) },
  'POST /api/transfer/listings/{id}/access': { 201: z.object({ id, status: s }) },
  'GET /api/admin/transfer/access-requests': { 200: liste(acces) },
  'POST /api/admin/transfer/access-requests/{id}': { 200: z.object({ id, listingId: id, status: s, prequalifiedAt: nul(date), revokedAt: nul(date) }) },
  'GET /api/transfer/my-access-requests': { 200: liste(acces) },
  'POST /api/transfer/my-listings/{id}/access-requests/{requestId}': { 200: z.object({ id, status: s }) },
  'GET /api/transfer/my-requests': { 200: liste(z.object({ id, listingId: id, listingSlug: s, listingTitle: s, status: s, createdAt: date, suspended: b, shareConsentAt: nul(date) })) },
  'GET /api/transfer/listings/{id}/documents': { 200: z.object({ role: s, saleReason: nul(s), items: z.array(z.object({ id, filename: s })) }) },

  'POST /api/projects': { 201: z.object({ id, reference: s, callbackBy: nul(date) }) },
  'GET /api/projects/mine': { 200: liste(projet.extend({ step: s, stepLabel: s, cabinetProjectId: nul(id), forwardsCount: n, quotesCount: n })) },
  'GET /api/projects/mine/{id}': { 200: monProjet },
  'POST /api/projects/mine/{id}/choose': { 200: monProjet },
  'GET /api/pros/me/requests': { 200: liste(projetRecu.extend({ hasQuote: b, profileName: s })) },
  'GET /api/pros/me/requests/{id}': { 200: projetRecu.extend({ message: nul(s), noteFromWisal: nul(s), contact: nul(z.object({ email: s })), documents: z.array(z.unknown()), quote: z.unknown() }) },

  'GET /api/supply/products': { 200: page(produit) },
  'GET /api/supply/products/{slug}': { 200: produit.extend({ description: nul(s), status: s, category: nul(z.object({ slug: s, name: s })), variants: z.array(z.object({ id, sku: s, label: s, priceCents: n, basePriceCents: n, compareAtCents: nul(n), inStock: b })) }) },
  'POST /api/supply/cart/items': { 200: panier },
  'GET /api/supply/cart': { 200: panier },
  'POST /api/supply/checkout': { 201: z.object({ order: commande, payment: nul(z.object({ reference: s })) }) },
  'GET /api/supply/orders': { 200: liste(z.object({ code: s, status: s, paymentMethod: s, paymentState: s, totalCents: n, createdAt: date, itemsCount: n })) },
  'GET /api/supply/orders/{code}': { 200: commande },
  'POST /api/supply/orders/{code}/cancel': { 200: commande },
  'GET /api/admin/supply/orders': { 200: liste(z.object({ id, code: s, status: s, paymentMethod: s, paymentState: s, firstName: s, lastName: s, email: s, phone: s, city: s, totalCents: n, createdAt: date })).extend({ total: n }) },

  'GET /api/academy/courses': { 200: page(cours.extend({ organizationName: s, nextStartsAt: nul(date), minPrice: nul(n), upcomingSessions: n })).extend({ perPage: n }) },
  'GET /api/academy/courses/{slug}': {
    200: cours.extend({
      description: s, objectives: z.array(s), organization: z.object({ id, name: s, city: nul(s), verified: b }), canManage: b, cardPayment: b,
      sessions: z.array(z.object({ id, startsAt: date, endsAt: date, city: nul(s), venue: nul(s), price: n, capacity: nul(n), seatsLeft: nul(n), full: b, status: s, registrationOpen: b })),
    }),
  },
  'POST /api/academy/sessions/{id}/register': { 201: z.object({ id, status: s, paymentDueAt: nul(date), payment: nul(z.object({ reference: s })) }) },
  'GET /api/academy/my-registrations': { 200: liste(inscrit.extend({ canPay: b, priceMad: nul(n), course: z.object({ id, slug: s, title: s, format: s }), session: nul(z.object({ id, startsAt: date, endsAt: date, city: nul(s), venue: nul(s), status: s })) })) },
  'GET /api/academy/manage/sessions/{id}/registrations': {
    200: z.object({ course: z.object({ id, title: s }), session: z.object({ id, startsAt: date, endsAt: date, capacity: nul(n), status: s }), items: z.array(inscrit.extend({ contactShared: b, message: nul(s), firstName: s, lastName: s, email: nul(s), phone: nul(s) })) }),
  },
  'POST /api/academy/registrations/{id}/cancel': { 200: z.object({ id, status: s }) },

  'GET /api/lab/labs': { 200: page(z.object({ id, slug: s, name: s, city: nul(s), verified: b, isExample: b, acceptsOrders: b, description: nul(s), workTypes: z.array(s), materials: z.array(s), citiesServed: z.array(s), turnaroundDays: nul(n), acceptsDigital: b, photo: nul(s) })) },
  'POST /api/lab/orders': { 201: z.object({ id, reference: s }) },
  'GET /api/lab/orders': { 200: page(bon.extend({ labName: nul(s), dentistName: nul(s), unreadMessages: n })) },
  'GET /api/lab/orders/{id}': {
    200: z.object({ order: bon, lab: nul(z.object({ id, name: s })), dentist: nul(z.object({ name: s })), events: z.array(z.object({ status: s, note: nul(s), createdAt: date })), role: z.object({ isDentist: b, isLab: b, isStaff: b }), allowedTransitions: z.array(s), canCancel: b, files: z.array(z.unknown()) }),
  },
  'POST /api/lab/orders/{id}/status': { 200: bon },

  'POST /api/career/my-jobs': { 201: cree },
  'GET /api/career/jobs': { 200: page(offre).extend({ featuredTotal: n, featured: z.array(offre), perPage: n }) },
  'GET /api/career/jobs/{slug}': { 200: offre.extend({ photoItems, description: s, details: z.record(s, z.unknown()) }) },
  'POST /api/career/jobs/{id}/apply': { 201: z.object({ id, status: s }) },
  'GET /api/career/applications': { 200: liste(z.object({ id, status: s, statusChangedAt: date, createdAt: date, job: nul(z.object({ id, slug: s, title: s, city: s, status: s })), organization: nul(s) })) },
  'GET /api/career/my-jobs/{id}/applications': { 200: liste(z.object({ id, status: s, createdAt: date, candidate: nul(personne) })).extend({ counts: z.record(s, n) }) },
  'GET /api/career/received/{id}': {
    200: z.object({ id, status: s, createdAt: date, coverLetter: nul(s), recruiterNote: nul(s), job: z.object({ id, title: s, slug: s }), candidate: nul(personne.extend({ email: nul(s), phone: nul(s) })), cv: nul(z.object({ id, filename: s, sizeBytes: n, createdAt: date })), timeline: z.array(z.object({ toStatus: s, createdAt: date })) }),
  },
  'GET /api/career/received/{id}/cv-link': { 200: z.object({ url: s, expiresAt: date }) },
};
