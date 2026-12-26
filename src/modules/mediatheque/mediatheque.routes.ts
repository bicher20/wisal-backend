import { Router } from 'express';
import { fileTypeFromBuffer } from 'file-type';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { memoireBornee } from '../../shared/middlewares/reception.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { PLATFORM, requireRelation } from '../authz/authz.service.js';
import * as svc from './mediatheque.service.js';
import { parseVtt } from './captions.js';
import { VIDEO_LIMITS } from './video.js';

/** Médiathèque de l'équipe (rédacteurs) : images et vidéos courtes réutilisables dans toutes les pages. */
export const adminMediathequeRouter = Router();
adminMediathequeRouter.use(requireAuth, requireRelation('can_edit_content', () => PLATFORM));

const upload = multer({ storage: memoireBornee(), limits: { fileSize: VIDEO_LIMITS.maxInputBytes, files: 1, fields: 5 } });
// Sous-titres : multer coupe à 1 Mo ; la limite des sous-titres, plus basse, est vérifiée par parseVtt avec un message précis
const captionsUpload = multer({ storage: memoireBornee(), limits: { fileSize: 1024 * 1024, files: 1, fields: 0 } });
const idParams = z.object({ id: z.uuid() });
const text = (max: number) => z.string().trim().max(max);

/** Image ou vidéo, d'après le contenu du fichier (jamais d'après son nom). */
async function kindOf(buffer: Buffer): Promise<'image' | 'video'> {
  const t = await fileTypeFromBuffer(buffer);
  if (t?.mime.startsWith('video/')) return 'video';
  if (t?.mime.startsWith('image/')) return 'image';
  throw AppError.badRequest('UNSUPPORTED_FILE', 'Format non accepté : image (JPEG, PNG, WebP, AVIF) ou vidéo (MP4, MOV, WebM).');
}

adminMediathequeRouter.get(
  '/',
  validate({ query: z.object({ key: z.string().regex(/^cms\/[a-z0-9-]+$/).optional(), q: z.string().max(100).optional(), kind: z.enum(['image', 'video']).optional(), unused: z.enum(['0', '1']).optional(), page: z.coerce.number().int().min(1).max(500).default(1), perPage: z.coerce.number().int().min(1).max(100).default(40) }) }),
  async (req, res) => {
    const q = req.validatedQuery as { key?: string; q?: string; kind?: 'image' | 'video'; unused?: '0' | '1'; page: number; perPage: number };
    res.json(await svc.listAssets(db, { ...q, unused: q.unused === undefined ? undefined : q.unused === '1' }));
  },
);

adminMediathequeRouter.post('/', upload.single('file'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const meta = z.object({ title: text(120).optional(), alt: text(200).optional() }).parse(req.body ?? {});
  res.status(201).json(await svc.uploadAsset(db, req.file.buffer, await kindOf(req.file.buffer), meta, req.auth!.userId));
});

adminMediathequeRouter.post('/cleanup', validate({ body: z.strictObject({ dryRun: z.boolean().default(true) }) }), async (req, res) => {
  res.json(await svc.cleanupUnused(db, req.auth!.userId, req.body.dryRun));
});

adminMediathequeRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.assetDetail(db, String(req.params.id)));
});

adminMediathequeRouter.patch(
  '/:id',
  validate({ params: idParams, body: z.strictObject({ title: text(120).optional(), alt: text(200).optional(), focalX: z.number().int().min(0).max(100).optional(), focalY: z.number().int().min(0).max(100).optional() }) }),
  async (req, res) => {
    res.json(await svc.updateAsset(db, String(req.params.id), req.body, req.auth!.userId));
  },
);

/** Remplacement partout où le média est utilisé (même type : une image par une image, une vidéo par une vidéo). */
adminMediathequeRouter.post('/:id/replace', validate({ params: idParams }), upload.single('file'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  const detail = await svc.assetDetail(db, String(req.params.id));
  if ((await kindOf(req.file.buffer)) !== detail.kind) throw AppError.badRequest('KIND_MISMATCH', detail.kind === 'image' ? 'Remplacez une image par une image.' : 'Remplacez une vidéo par une vidéo.');
  res.json(await svc.replaceAsset(db, String(req.params.id), req.file.buffer, req.auth!.userId));
});

/** Sous-titres WebVTT d'une vidéo (fichier .vtt, UTF-8) : remplacés à chaque envoi, retirés par DELETE. */
adminMediathequeRouter.put('/:id/captions', validate({ params: idParams }), captionsUpload.single('file'), async (req, res) => {
  if (!req.file) throw AppError.badRequest('NO_FILE', 'Aucun fichier reçu.');
  res.json(await svc.setCaptions(db, String(req.params.id), parseVtt(req.file.buffer), req.auth!.userId));
});

adminMediathequeRouter.delete('/:id/captions', validate({ params: idParams }), async (req, res) => {
  res.json(await svc.removeCaptions(db, String(req.params.id), req.auth!.userId));
});

adminMediathequeRouter.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await svc.deleteAsset(db, String(req.params.id), req.auth!.userId);
  res.status(204).end();
});
