import { cachedTerms } from '../taxonomy/taxonomy.cache.js';
import { Router } from 'express';
import multer from 'multer';
import PDFDocument from 'pdfkit';
import { listItems, listLabels, refreshContentCache, textOf } from '../content/content.service.js';
import { and, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { documents } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { labOrderLimiter } from '../../shared/middlewares/rateLimit.js';
import { cleEnvoi, envoiUnique } from '../../shared/envoi-unique.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { deleteDocument, documentMaxBytes, getDocument, signedLink, storeDocument } from '../documents/documents.service.js';
import { MAX_IMAGE_BYTES } from '../uploads/images.js';
import { LAB_MAX_FILE_BYTES, LAB_MAX_FILES_PER_ORDER, MATERIALS, ORDER_STATUSES, SHADE_SYSTEMS, WORK_CATEGORIES, WORK_TYPES, DECIDUOUS_TEETH, PERMANENT_TEETH } from './lab.constants.js';
import { cancelSchema, createOrderSchema, directoryQuery, labProfileSchema, messageSchema, ordersQuery, statusSchema } from './lab.schema.js';
import {
  addLabPhoto,
  cancelByDentist,
  changeStatus,
  createOrder,
  deleteLabPhoto,
  directory,
  getMyProfile,
  labBySlug,
  listMessages,
  listOrders,
  loadOrderAsParty,
  myLabs,
  orderClosed,
  orderDetail,
  orderFiles,
  ownSide,
  postMessage,
  staffListOrders,
  upsertProfile,
  type StaffOrdersQuery,
} from './lab.service.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import { fmt } from '../../shared/utils/message.js';

/** Wisal Lab : annuaire public, fiches des laboratoires, bons de travail et leur suivi. */
export const labRouter = Router();

const photoUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 2 } });
const fileUpload = multer({ storage: memoireBornee(), limits: { fileSize: LAB_MAX_FILE_BYTES, files: 1, fields: 2 } });
const id = z.object({ id: z.uuid() });
const orgParams = z.object({ orgId: z.uuid() });

/** Teintiers : nom modifiable (Libellés et listes), teintes fixées par le code. */
function shadeSystems() {
  const names = listLabels('option.teintier_labo', Object.fromEntries(Object.entries(SHADE_SYSTEMS).map(([k, v]) => [k, v.label as string])));
  return Object.fromEntries(Object.entries(names).map(([k, label]) => [k, { ...SHADE_SYSTEMS[k as keyof typeof SHADE_SYSTEMS], label }]));
}

/** Libellés et ordre des types de travaux : taxonomie (écran « Catégories » de l'admin) ; règles (dents) : code. */
function labWorkMeta() {
  const terms = cachedTerms('lab.work');
  if (!terms) return { workCategories: WORK_CATEGORIES, workTypes: WORK_TYPES };
  const workCategories = Object.fromEntries(terms.filter((t) => !t.parentCode && t.code in WORK_CATEGORIES).map((t) => [t.code, t.label]));
  const workTypes = Object.fromEntries(terms.filter((t) => t.parentCode && t.code in WORK_TYPES).map((t) => [t.code, { ...WORK_TYPES[t.code]!, label: t.label }]));
  return { workCategories, workTypes };
}

labRouter.get('/meta', async (_req, res) => {
  await refreshContentCache(db);
  res.json({
    ...labWorkMeta(),
    materials: listLabels('option.materiaux_labo', MATERIALS),
    shadeSystems: shadeSystems(),
    statuses: listLabels('statut.bon_labo', ORDER_STATUSES),
    teeth: { permanent: PERMANENT_TEETH, deciduous: DECIDUOUS_TEETH },
    // Liste unique des villes (Libellés et listes > Villes proposées)
    cities: listItems('villes').map((c) => c.label),
    files: { maxBytes: await documentMaxBytes(db, 'lab'), maxPerOrder: LAB_MAX_FILES_PER_ORDER, accepted: ['stl', 'ply', 'pdf', 'jpg', 'png', 'webp'] },
  });
});

// ------------------------------------------------------------------ Annuaire public

labRouter.get('/labs', validate({ query: directoryQuery }), async (req, res) => {
  res.json(await directory(db, req.validatedQuery as z.infer<typeof directoryQuery>));
});

labRouter.get('/labs/:slug', validate({ params: z.object({ slug: z.string().min(1).max(120) }) }), async (req, res) => {
  res.json(await labBySlug(db, String(req.params.slug)));
});

// ------------------------------------------------------------------ Espace laboratoire

labRouter.get('/my-labs', requireAuth, async (req, res) => {
  res.json({ items: await myLabs(db, req.auth!.userId) });
});

labRouter.get('/my-labs/:orgId/profile', requireAuth, validate({ params: orgParams }), async (req, res) => {
  res.json(await getMyProfile(db, req.auth!.userId, String(req.params.orgId)));
});

labRouter.put('/my-labs/:orgId/profile', requireAuth, validate({ params: orgParams, body: labProfileSchema }), async (req, res) => {
  res.json(await upsertProfile(db, req.auth!.userId, String(req.params.orgId), req.body));
});

labRouter.post('/my-labs/:orgId/photos', requireAuth, validate({ params: orgParams }), photoUpload.single('photo'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucune photo reçue.');
  res.status(201).json(await addLabPhoto(db, req.auth!.userId, String(req.params.orgId), req.file.buffer));
});

labRouter.delete('/my-labs/:orgId/photos/:photoId', requireAuth, validate({ params: z.object({ orgId: z.uuid(), photoId: z.uuid() }) }), async (req, res) => {
  await deleteLabPhoto(db, req.auth!.userId, String(req.params.orgId), String(req.params.photoId));
  res.status(204).end();
});

// ------------------------------------------------------------------ Bons de travail

// Réponse perdue puis nouvel essai : le même bon, jamais une seconde fabrication (clé d'envoi)
labRouter.post('/orders', requireAuth, labOrderLimiter, validate({ body: createOrderSchema }), cleEnvoi, (req, res) => envoiUnique(req, res, async (db) => {
  const order = await createOrder(db, req.auth!.userId, req.body);
  return { status: 201, body: { id: order.id, reference: order.reference } };
}));

labRouter.get('/orders', requireAuth, validate({ query: ordersQuery }), async (req, res) => {
  res.json(await listOrders(db, req.auth!.userId, req.validatedQuery as z.infer<typeof ordersQuery>));
});

labRouter.get('/orders/:id', requireAuth, validate({ params: id }), async (req, res) => {
  const detail = await orderDetail(db, req.auth!.userId, String(req.params.id));
  res.json({ ...detail, files: await orderFiles(db, detail) });
});

labRouter.post('/orders/:id/status', requireAuth, validate({ params: id, body: statusSchema }), async (req, res) => {
  res.json(await changeStatus(db, req.auth!.userId, String(req.params.id), req.body.status, req.body.note));
});

labRouter.post('/orders/:id/cancel', requireAuth, validate({ params: id, body: cancelSchema }), async (req, res) => {
  res.json(await cancelByDentist(db, req.auth!.userId, String(req.params.id), req.body.reason));
});

labRouter.get('/orders/:id/messages', requireAuth, validate({ params: id }), async (req, res) => {
  res.json(await listMessages(db, req.auth!.userId, String(req.params.id)));
});

labRouter.post('/orders/:id/messages', requireAuth, validate({ params: id, body: messageSchema }), cleEnvoi, async (req, res) => {
  const found = await loadOrderAsParty(db, req.auth!.userId, String(req.params.id));
  await envoiUnique(req, res, async (db) => ({ status: 201, body: await postMessage(db, req.auth!.userId, found, req.body.body) }));
});

/** Pièces jointes : empreintes 3D (STL/PLY), photos, PDF. Déposées par le praticien ou le laboratoire, analysées par l'antivirus. */
labRouter.post('/orders/:id/files', requireAuth, validate({ params: id }), fileUpload.single('file'), async (req, res) => {
  const { order } = await loadOrderAsParty(db, req.auth!.userId, String(req.params.id));
  if (order.status === 'cancelled' || order.status === 'delivered') throw AppError.conflict('ORDER_CLOSED', 'Ce bon de travail est clôturé.');
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const [n] = await db.select({ n: count() }).from(documents).where(and(eq(documents.contextType, 'lab_order'), eq(documents.contextId, order.id)));
  if ((n?.n ?? 0) >= LAB_MAX_FILES_PER_ORDER) throw AppError.badRequest('TOO_MANY_FILES', fmt('{max} fichiers maximum par bon de travail.', { max: LAB_MAX_FILES_PER_ORDER }));
  const doc = await storeDocument(
    db,
    { contextType: 'lab_order', contextId: order.id, buffer: req.file.buffer, originalName: req.file.originalname, uploadedById: req.auth!.userId },
    { limit: 'lab', allow3d: true, allowOffice: false },
  );
  res.status(201).json({ id: doc.id, filename: doc.filename, mime: doc.mime, sizeBytes: doc.sizeBytes });
});

/** Pièce retirée par le côté qui l'a déposée (cabinet ou laboratoire), tant que le bon est ouvert (journalisé). */
labRouter.delete('/orders/:id/files/:docId', requireAuth, validate({ params: z.object({ id: z.uuid(), docId: z.uuid() }) }), async (req, res) => {
  const { order, role } = await loadOrderAsParty(db, req.auth!.userId, String(req.params.id));
  const doc = await getDocument(db, String(req.params.docId));
  if (doc.contextType !== 'lab_order' || doc.contextId !== order.id) throw AppError.notFound('Document introuvable.');
  if (!ownSide(doc, order, role)) throw AppError.forbidden('Seul le cabinet ou le laboratoire qui a déposé cette pièce peut la retirer.');
  if (orderClosed(order)) throw AppError.conflict('ORDER_CLOSED', 'Ce bon de travail est clôturé.');
  await deleteDocument(db, doc.id, { actorId: req.auth!.userId });
  res.status(204).end();
});

/** Lien de téléchargement signé (5 min, lié à l'utilisateur), après contrôle des droits sur le bon ; accès journalisé au téléchargement. */
labRouter.get('/files/:docId/link', requireAuth, validate({ params: z.object({ docId: z.uuid() }) }), async (req, res) => {
  const doc = await getDocument(db, String(req.params.docId));
  if (doc.contextType !== 'lab_order') throw AppError.notFound('Document introuvable.');
  await loadOrderAsParty(db, req.auth!.userId, doc.contextId);
  res.json(signedLink(doc.id, req.auth!.userId));
});

/** Bon de travail imprimable (PDF) : à joindre au colis des empreintes physiques. */
labRouter.get('/orders/:id/pdf', requireAuth, validate({ params: id }), async (req, res) => {
  const d = await orderDetail(db, req.auth!.userId, String(req.params.id));
  const o = d.order;
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="bon-de-travail-${o.reference}.pdf"`,
    'Cache-Control': 'private, no-store',
  });
  const pdf = new PDFDocument({ size: 'A4', margin: 50, info: { Title: textOf('pdf.bon.document', { reference: o.reference }), Author: 'Wisal.ma' } });
  pdf.pipe(res);
  const navy = '#02315F';
  pdf.fillColor(navy).font('Helvetica-Bold').fontSize(18).text(textOf('pdf.bon.titre'));
  pdf.moveDown(0.3).font('Helvetica').fontSize(11).fillColor('#334155').text(textOf('pdf.bon.sous_titre', { reference: o.reference, date: new Date(o.createdAt).toLocaleDateString('fr-FR', { timeZone: 'Africa/Casablanca' }) }));
  pdf.moveDown();
  const row = (label: string, value: string | null | undefined) => {
    if (!value) return;
    pdf.font('Helvetica-Bold').fillColor(navy).text(`${label} : `, { continued: true }).font('Helvetica').fillColor('#0e2238').text(value);
  };
  row(textOf('pdf.bon.laboratoire'), d.lab ? `${d.lab.name}${d.lab.city ? ` (${d.lab.city})` : ''}` : null);
  row(textOf('pdf.bon.praticien'), d.dentist ? `${d.dentist.name}${d.dentist.phone ? ` · ${d.dentist.phone}` : ''}` : null);
  row(textOf('pdf.bon.patient'), o.patientRef);
  row(textOf('pdf.bon.travail'), o.workTypeLabel);
  row(textOf('pdf.bon.dents'), o.teeth.length ? o.teeth.join(', ') : null);
  row(textOf('pdf.bon.materiau'), o.materialLabel);
  row(textOf('pdf.bon.teinte'), o.shade ? `${o.shade} (${o.shadeSystem ? SHADE_SYSTEMS[o.shadeSystem as keyof typeof SHADE_SYSTEMS]?.label : ''})` : null);
  row(textOf('pdf.bon.date'), o.dueDate ? new Date(`${o.dueDate}T12:00:00Z`).toLocaleDateString('fr-FR') : null);
  row(textOf('pdf.bon.etape'), o.statusLabel);
  for (const [k, v] of Object.entries(o.details)) row(k, String(v));
  if (o.notes) {
    pdf.moveDown().font('Helvetica-Bold').fillColor(navy).text(textOf('pdf.bon.instructions'));
    pdf.font('Helvetica').fillColor('#0e2238').text(o.notes);
  }
  pdf.moveDown(2).fontSize(9).fillColor('#64748b').text(textOf('pdf.bon.mention'));
  pdf.end();
});

/** Équipe Wisal : supervision des bons de travail (liste minimisée, sans donnée patient). */
export const adminLabRouter = Router();
adminLabRouter.use(requireAuth, requireRelation('can_supervise_lab', () => PLATFORM));
const staffOrdersQuery = z.object({
  status: z.enum(['open', ...(Object.keys(ORDER_STATUSES) as [keyof typeof ORDER_STATUSES, ...(keyof typeof ORDER_STATUSES)[]])]).optional(),
  labOrganizationId: z.uuid().optional(),
  q: z.string().trim().min(2).max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(20),
});
adminLabRouter.get('/orders', validate({ query: staffOrdersQuery }), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.json(await staffListOrders(db, req.validatedQuery as StaffOrdersQuery));
});
