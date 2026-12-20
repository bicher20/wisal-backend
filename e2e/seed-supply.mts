// Données de démonstration Supply (base de dev de la branche feat/supply). Usage : cd <backend> && npx tsx <dossier e2e>/seed-supply.mts
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const sharp = createRequire(`${process.cwd()}/package.json`)('sharp');
const B = process.cwd();
const { db } = await import(`${B}/src/db/client.ts`);
const s = await import(`${B}/src/db/schema.ts`);
const { processImage } = await import(`${B}/src/modules/uploads/images.ts`);
const { storage } = await import(`${B}/src/shared/storage/storage.ts`);

const { eq, and } = await import('drizzle-orm');

/*
 * Idempotent et NON destructif (20/12, QUALITE-FINALE) : l'ancienne version vidait le catalogue et la vue
 * `supply_categories` (devenue une vue sur la taxonomie, #50) — un DELETE sur la vue effaçait les termes de taxonomie.
 * Désormais : catégories = termes `supply.category` créés s'ils manquent ; produits, villes, code promo et vente flash
 * créés seulement s'ils n'existent pas. Relançable sans perte (catalogue d'exemple et fictif conservés).
 */
const cat = async (name: string, slug: string, parentId?: string) => {
  const [found] = await db.select().from(s.taxonomyTerms).where(and(eq(s.taxonomyTerms.scheme, 'supply.category'), eq(s.taxonomyTerms.slug, slug)));
  if (found) return found;
  return (await db.insert(s.taxonomyTerms).values({ scheme: 'supply.category', code: slug.replace(/-/g, '_'), slug, labelFr: name, parentId }).returning())[0];
};
const hyg = await cat('Hygiène et protection', 'hygiene');
const gants = await cat('Gants', 'gants', hyg.id);
const resto = await cat('Restauration', 'restauration');
const emp = await cat('Empreintes', 'empreintes');
const endo = await cat('Endodontie', 'endodontie');

const COLORS = ['#dbe7f3', '#e3f6f5', '#eef2f7', '#f1f5f9'];
async function image(productId: string, i: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><rect width="900" height="900" fill="${COLORS[i % 4]}"/><rect x="250" y="220" width="400" height="460" rx="24" fill="#054a87" opacity="0.85"/><rect x="300" y="300" width="300" height="80" rx="10" fill="#fff"/></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const img = await processImage(png);
  const key = `supply/${productId}/${randomUUID()}`;
  await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
  await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
  await db.insert(s.supplyProductImages).values({ productId, storageKey: key, width: img.width, height: img.height, position: 0 });
}

type V = { sku: string; label: string; price: number; stock: number; tiers?: [number, number][] };
async function product(n: number, name: string, slug: string, brand: string, categoryId: string, desc: string, variants: V[]) {
  const [existing] = await db.select().from(s.supplyProducts).where(eq(s.supplyProducts.slug, slug));
  if (existing) return existing;
  const [p] = await db.insert(s.supplyProducts).values({ name, slug, brand, categoryId, description: desc, status: 'active', featured: n < 2 }).returning();
  for (const [i, v] of variants.entries()) {
    const [row] = await db.insert(s.supplyVariants).values({ productId: p.id, sku: v.sku, label: v.label, priceCents: v.price, stock: v.stock, position: i }).returning();
    for (const [minQty, unitPriceCents] of v.tiers ?? []) await db.insert(s.supplyPriceTiers).values({ variantId: row.id, minQty, unitPriceCents });
  }
  await image(p.id, n);
  return p;
}

const g = await product(0, 'Gants d’examen nitrile non poudrés (boîte de 100)', 'gants-nitrile-non-poudres', 'Demo Medical', gants.id, '<p>Gants nitrile ambidextres, sans latex ni poudre.</p><ul><li>Boîte de 100</li><li>Tailles S à L</li></ul>', [
  { sku: 'GN-S', label: 'Taille S', price: 6500, stock: 200, tiers: [[10, 5900], [50, 5400]] },
  { sku: 'GN-M', label: 'Taille M', price: 6500, stock: 300, tiers: [[10, 5900], [50, 5400]] },
  { sku: 'GN-L', label: 'Taille L', price: 6500, stock: 4 },
]);
await product(1, 'Masques chirurgicaux type IIR (boîte de 50)', 'masques-chirurgicaux-iir', 'Demo Medical', hyg.id, '<p>Masques 3 plis, barrette nasale.</p>', [{ sku: 'MSK-IIR', label: 'Boîte de 50', price: 4500, stock: 120, tiers: [[5, 4000]] }]);
const c = await product(2, 'Composite universel nano-hybride (seringue 4 g)', 'composite-nano-hybride-4g', 'Demo Dental', resto.id, '<p>Composite photopolymérisable pour restaurations antérieures et postérieures.</p>', [
  { sku: 'CMP-A2', label: 'Teinte A2', price: 32000, stock: 40 },
  { sku: 'CMP-A3', label: 'Teinte A3', price: 32000, stock: 25 },
]);
await product(3, 'Silicone A d’empreinte light (2 × 50 ml)', 'silicone-a-light', 'Demo Dental', emp.id, '<p>Silicone par addition, consistance fluide.</p>', [{ sku: 'SIL-L', label: '2 × 50 ml', price: 39000, stock: 0 }]);
await product(4, 'Limes endodontiques K (boîte de 6)', 'limes-k-boite-6', 'Demo Endo', endo.id, '<p>Limes K en acier inoxydable, 25 mm.</p>', [
  { sku: 'LK-15', label: 'ISO 15', price: 5500, stock: 60, tiers: [[6, 4900]] },
  { sku: 'LK-20', label: 'ISO 20', price: 5500, stock: 60, tiers: [[6, 4900]] },
]);
await product(5, 'Pointes papier stériles (boîte de 200)', 'pointes-papier-200', 'Demo Endo', endo.id, '<p>Pointes papier absorbantes calibrées.</p>', [{ sku: 'PP-25', label: 'ISO 25', price: 3000, stock: 80 }]);

for (const [city, feeCents] of [['Casablanca', 3000], ['Rabat', 4000], ['Marrakech', 5000]] as const) {
  const [c] = await db.select().from(s.supplyShippingCities).where(eq(s.supplyShippingCities.city, city));
  if (!c) await db.insert(s.supplyShippingCities).values({ city, feeCents });
}
const [promo] = await db.select().from(s.supplyPromoCodes).where(eq(s.supplyPromoCodes.code, 'BIENVENUE10'));
if (!promo) await db.insert(s.supplyPromoCodes).values({ code: 'BIENVENUE10', kind: 'percent', value: 10, oncePerCustomer: true });
const [oldFs] = await db.select().from(s.supplyFlashSales).where(eq(s.supplyFlashSales.name, 'Semaine endodontie'));
if (oldFs) await db.update(s.supplyFlashSales).set({ startsAt: new Date(Date.now() - 3600e3), endsAt: new Date(Date.now() + 7 * 86400e3) }).where(eq(s.supplyFlashSales.id, oldFs.id));
else {
  const [fs] = await db.insert(s.supplyFlashSales).values({ name: 'Semaine endodontie', discountPercent: 15, startsAt: new Date(Date.now() - 3600e3), endsAt: new Date(Date.now() + 7 * 86400e3) }).returning();
  const endoProducts = await db.select().from(s.supplyProducts).where(eq(s.supplyProducts.categoryId, endo.id));
  for (const p of endoProducts) await db.insert(s.supplyFlashSaleProducts).values({ flashSaleId: fs.id, productId: p.id });
}
void g; void c;
console.log('seed supply ok');
process.exit(0);
