import { termLabels } from '../taxonomy/taxonomy.cache.js';
import { listLabels, refreshContentCache, textOf } from '../content/content.service.js';
import { Router } from 'express';
import multer from 'multer';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { leads } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM } from '../authz/authz.service.js';
import { deleteDocument, getDocument, listDocuments, MAX_DOCUMENT_BYTES, signedLink, storeDocument } from '../documents/documents.service.js';
import { createLead } from '../leads/leads.service.js';
import { getSetting } from '../settings/settings.service.js';
import { capacitySchema, FINANCE_OBJECTS, FINANCE_TYPES, financeRequestSchema, simulateSchema, SITUATIONS } from './finance.schema.js';
import { capacity, simulate } from './finance.service.js';

export const financeRouter = Router();
const docUpload = multer({ storage: memoireBornee(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 5 } });
/** Avertissement des simulations : texte du dictionnaire (finance.avertissement), modifiable dans l'admin. */
const disclaimer = () => textOf('finance.avertissement');

financeRouter.get('/meta', async (_req, res) => {
  await refreshContentCache(db);
  const rates = await getSetting(db, 'finance.indicativeRates');
  res.json({ objects: termLabels('finance.object', FINANCE_OBJECTS), types: listLabels('option.type_financement', FINANCE_TYPES), situations: listLabels('option.situation_financement', SITUATIONS), indicativeRates: rates, disclaimer: disclaimer() });
});

financeRouter.get('/documents-checklist', validate({ query: z.object({ situation: z.enum(['installed', 'installing', 'student']) }) }), async (req, res) => {
  const q = req.validatedQuery as { situation: 'installed' | 'installing' | 'student' };
  const list = await getSetting(db, 'finance.documentsChecklist');
  res.json({ situation: q.situation, documents: list[q.situation] ?? [] });
});

financeRouter.post('/simulate', validate({ body: simulateSchema }), async (req, res) => {
  await refreshContentCache(db);
  const rates = await getSetting(db, 'finance.indicativeRates');
  const type = req.body.type as 'credit' | 'leasing';
  const annualRate = req.body.annualRate ?? (rates[type].min + rates[type].max) / 2;
  res.json({ ...simulate({ ...req.body, annualRate }), disclaimer: disclaimer() });
});

financeRouter.post('/capacity', validate({ body: capacitySchema }), async (req, res) => {
  const rates = await getSetting(db, 'finance.indicativeRates');
  const annualRate = req.body.annualRate ?? (rates.credit.min + rates.credit.max) / 2;
  res.json({ ...capacity({ ...req.body, annualRate, maxDebtRatio: rates.maxDebtRatio }), disclaimer: disclaimer() });
});

financeRouter.post('/requests', requireAuth, validate({ body: financeRequestSchema }), async (req, res) => {
  const b = req.body as z.infer<typeof financeRequestSchema>;
  const lead = await createLead(db, req.auth!.userId, {
    rubric: 'finance',
    type: 'demande_financement',
    city: b.city,
    message: b.message,
    data: { object: b.object, financingType: b.type, amount: b.amount, durationMonths: b.durationMonths ?? null, personalContribution: b.personalContribution ?? null, situation: b.situation },
    source: b.source,
    partnerConsent: b.partnerConsent,
    partnerConsents: b.partnerConsents,
  });
  res.status(201).json({ id: lead.id, reference: lead.reference });
});

/** Demandeur ou équipe Wisal autorisée sur le lead. */
async function assertLeadDocAccess(leadId: string, userId: string) {
  const [lead] = await db.select({ id: leads.id, requesterId: leads.requesterId, rubric: leads.rubric, closedAt: leads.closedAt }).from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.rubric !== 'finance') throw AppError.notFound('Demande introuvable.');
  if (lead.requesterId === userId) return lead;
  if ((await check(userId, 'can_manage_leads', PLATFORM)) || (await check(userId, 'can_manage', `lead:${lead.id}`))) return lead;
  throw AppError.forbidden();
}

financeRouter.post('/requests/:id/documents', requireAuth, validate({ params: z.object({ id: z.uuid() }) }), docUpload.single('file'), async (req, res) => {
  const lead = await assertLeadDocAccess(String(req.params.id), req.auth!.userId);
  if (lead.requesterId !== req.auth!.userId) throw AppError.forbidden('Seul le demandeur dépose ses pièces.');
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const doc = await storeDocument(db, { contextType: 'lead', contextId: lead.id, buffer: req.file.buffer, originalName: req.file.originalname, uploadedById: req.auth!.userId });
  res.status(201).json({ id: doc.id, filename: doc.filename });
});

financeRouter.get('/requests/:id/documents', requireAuth, validate({ params: z.object({ id: z.uuid() }) }), async (req, res) => {
  const lead = await assertLeadDocAccess(String(req.params.id), req.auth!.userId);
  res.json({ items: await listDocuments(db, 'lead', lead.id) });
});

/** Le demandeur retire une pièce déposée par erreur ou à remplacer, tant que sa demande n'est pas clôturée (journalisé). */
financeRouter.delete('/requests/:id/documents/:docId', requireAuth, validate({ params: z.object({ id: z.uuid(), docId: z.uuid() }) }), async (req, res) => {
  const lead = await assertLeadDocAccess(String(req.params.id), req.auth!.userId);
  if (lead.requesterId !== req.auth!.userId) throw AppError.forbidden('Seul le demandeur retire ses pièces.');
  if (lead.closedAt) throw AppError.conflict('REQUEST_CLOSED', 'Cette demande est clôturée : ses pièces ne peuvent plus être retirées.');
  const doc = await getDocument(db, String(req.params.docId));
  if (doc.contextType !== 'lead' || doc.contextId !== lead.id) throw AppError.notFound('Document introuvable.');
  await deleteDocument(db, doc.id, { actorId: req.auth!.userId });
  res.status(204).end();
});

financeRouter.get('/documents/:docId/link', requireAuth, validate({ params: z.object({ docId: z.uuid() }) }), async (req, res) => {
  const doc = await getDocument(db, String(req.params.docId));
  if (doc.contextType !== 'lead') throw AppError.notFound();
  await assertLeadDocAccess(doc.contextId, req.auth!.userId);
  res.json(signedLink(doc.id, req.auth!.userId));
});
