import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { productPhotos, products } from '../../db/schema.js';
import { requireAuth } from '../../shared/middlewares/auth.js';
import { validate } from '../../shared/middlewares/validate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { check, PLATFORM, requireRelation } from '../authz/authz.service.js';
import { corrigerOrigine, DROIT_IMAGE, ORIGINES, TYPES_IMAGE, type TypeImage } from './origine.js';

/** Origine d'une image de catalogue, corrigée par l'équipe : PATCH /api/admin/images/<type>/<id> { origine }. */
export const adminImagesRouter = Router();
adminImagesRouter.use(requireAuth);

const schemas = { params: z.object({ id: z.uuid() }), body: z.strictObject({ origine: z.enum(ORIGINES) }) };

/** Équipement : le catalogue, et la modération pour la revente d'un praticien qu'elle vérifie. */
async function assertProduit(userId: string, photoId: string) {
  if (await check(userId, 'can_manage_catalog', PLATFORM)) return;
  const [p] = await db.select({ seller: products.sellerType }).from(productPhotos).innerJoin(products, eq(products.id, productPhotos.productId)).where(eq(productPhotos.id, photoId));
  if (p?.seller !== 'practitioner' || !(await check(userId, 'can_moderate', PLATFORM))) throw AppError.forbidden();
}

for (const type of TYPES_IMAGE satisfies TypeImage[])
  adminImagesRouter.patch(`/${type}/:id`, requireRelation(type === 'product' ? 'can_access_admin' : DROIT_IMAGE[type], () => PLATFORM), validate(schemas), async (req, res) => {
    const id = String(req.params.id);
    if (type === 'product') await assertProduit(req.auth!.userId, id);
    res.json(await corrigerOrigine(db, type, id, (req.body as { origine: (typeof ORIGINES)[number] }).origine, req.auth!.userId, req.ip));
  });
