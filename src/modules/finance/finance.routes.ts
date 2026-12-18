import { termLabels } from '../taxonomy/taxonomy.cache.js';
import { Router } from 'express';
import multer from 'multer';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { leads } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM } from '../authz/authz.service.js';
import { getDocument, listDocuments, MAX_DOCUMENT_BYTES, signedLink, storeDocument } from '../documents/documents.service.js';
import { createLead } from '../leads/leads.service.js';
import { getSetting } from '../settings/settings.service.js';
import { capacitySchema, FINANCE_OBJECTS, FINANCE_TYPES, financeRequestSchema, simulateSchema, SITUATIONS } from './finance.schema.js';
import { capacity, simulate } from './finance.service.js';

export const financeRouter = Router();
const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 5 } });
const DISCLAIMER = 'Simulation indicative, sans valeur d’offre. Le taux, la durée et l’accord dépendent de l’étude de votre dossier par le partenaire financier.';

financeRouter.get('/meta', async (_req, res) => {
  const rates = await getSetting(db, 'finance.indicativeRates');
  res.json({ objects: termLabels('finance.object', FINANCE_OBJECTS), types: FINANCE_TYPES, situations: SITUATIONS, indicativeRates: rates, disclaimer: DISCLAIMER });
});

financeRouter.get('/documents-checklist', validate({ query: z.object({ situation: z.enum(['installed', 'installing', 'student']) }) }), async (req, res) => {
  const q = req.validatedQuery as { situation: 'installed' | 'installing' | 'student' };
  const list = await getSetting(db, 'finance.documentsChecklist');
  res.json({ situation: q.situation, documents: list[q.situation] ?? [] });
});

financeRouter.post('/simulate', validate({ body: simulateSchema }), async (req, res) => {
  const rates = await getSetting(db, 'finance.indicativeRates');
  const type = req.body.type as 'credit' | 'leasing';
  const annualRate = req.body.annualRate ?? (rates[type].min + rates[type].max) / 2;
  res.json({ ...simulate({ ...req.body, annualRate }), disclaimer: DISCLAIMER });
});

financeRouter.post('/capacity', validate({ body: capacitySchema }), async (req, res) => {
  const rates = await getSetting(db, 'finance.indicativeRates');
  const annualRate = req.body.annualRate ?? (rates.credit.min + rates.credit.max) / 2;
  res.json({ ...capacity({ ...req.body, annualRate, maxDebtRatio: rates.maxDebtRatio }), disclaimer: DISCLAIMER });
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
  });
  res.status(201).json({ id: lead.id, reference: lead.reference });
});

/** Demandeur ou équipe Wisal autorisée sur le lead. */
async function assertLeadDocAccess(leadId: string, userId: string) {
  const [lead] = await db.select({ id: leads.id, requesterId: leads.requesterId, rubric: leads.rubric }).from(leads).where(eq(leads.id, leadId));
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

financeRouter.get('/documents/:docId/link', requireAuth, validate({ params: z.object({ docId: z.uuid() }) }), async (req, res) => {
  const doc = await getDocument(db, String(req.params.docId));
  if (doc.contextType !== 'lead') throw AppError.notFound();
  await assertLeadDocAccess(doc.contextId, req.auth!.userId);
  res.json(signedLink(doc.id, req.auth!.userId));
});
