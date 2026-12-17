import { parse } from 'csv-parse/sync';
import { fileTypeFromBuffer } from 'file-type';
import readXlsxFile from 'read-excel-file/node';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { equipCategories, products } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { uniqueSlug } from '../../shared/utils/slug.js';
import { audit } from '../audit/audit.service.js';
import { productInput, SERVICES } from './equip.schema.js';

/**
 * Import / mise à jour du catalogue en masse (CSV ou Excel .xlsx), clé = référence (sku).
 * Colonnes du modèle : voir IMPORT_COLUMNS. Mode « simulation » : rien n'est enregistré, le rapport liste les erreurs.
 */
export const IMPORT_COLUMNS = ['reference', 'nom', 'marque', 'modele', 'categorie', 'etat', 'garantie_mois', 'mode_prix', 'prix_base', 'coefficient', 'services', 'caracteristiques', 'description'] as const;

const CONDITION_FR: Record<string, string> = { neuf: 'new', new: 'new', demonstration: 'demo', démonstration: 'demo', demo: 'demo', reconditionne: 'refurbished', reconditionné: 'refurbished', refurbished: 'refurbished', occasion: 'used', used: 'used' };
const PRICE_FR: Record<string, string> = { affiche: 'shown', affiché: 'shown', shown: 'shown', 'a partir de': 'from', 'à partir de': 'from', from: 'from', devis: 'quote', 'sur devis': 'quote', quote: 'quote' };

export function templateCsv(): string {
  const example = ['FAU-001', 'Fauteuil dentaire X5', 'MarqueExemple', 'X5', 'fauteuils', 'neuf', '24', 'à partir de', '185000', '', 'installation|formation|maintenance', 'Éclairage: LED 50 000 lux | Commandes: pédale sans fil', 'Description du produit'];
  const esc = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  // Point-virgule : séparateur ouvert directement par Excel en français ; BOM pour les accents
  return '\uFEFF' + [IMPORT_COLUMNS.join(';'), example.map(esc).join(';')].join('\r\n') + '\r\n';
}

async function readRows(buffer: Buffer): Promise<Record<string, string>[]> {
  const type = await fileTypeFromBuffer(buffer);
  if (type?.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    const sheet = await readXlsxFile(buffer);
    const [header, ...data] = sheet as unknown as unknown[][];
    if (!header) return [];
    const keys = header.map((h) => String(h ?? '').trim().toLowerCase());
    return data.map((row) => Object.fromEntries(keys.map((k, i) => [k, row[i] === null || row[i] === undefined ? '' : String(row[i]).trim()])));
  }
  if (type) throw AppError.badRequest('UNSUPPORTED_FILE', 'Fichier CSV ou Excel (.xlsx) attendu.');
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const delimiter = (text.split('\n')[0] ?? '').includes(';') ? ';' : ',';
  return parse(text, { columns: (h: string[]) => h.map((x) => x.trim().toLowerCase()), delimiter, skip_empty_lines: true, trim: true, relax_column_count: true });
}

export type ImportReport = { dryRun: boolean; total: number; created: number; updated: number; errors: { line: number; reference?: string; message: string }[] };

export async function importCatalog(db: Db, buffer: Buffer, dryRun: boolean, actorId: string): Promise<ImportReport> {
  const rows = await readRows(buffer);
  if (rows.length > 5000) throw AppError.badRequest('TOO_MANY_ROWS', '5 000 lignes maximum par import.');
  const cats = await db.select({ id: equipCategories.id, slug: equipCategories.slug }).from(equipCategories);
  const catBySlug = new Map(cats.map((c) => [c.slug, c.id]));
  const report: ImportReport = { dryRun, total: rows.length, created: 0, updated: 0, errors: [] };

  const valid: { line: number; data: ReturnType<typeof productInput.parse> & { sku: string } }[] = [];
  rows.forEach((r, idx) => {
    const line = idx + 2;
    const reference = r.reference || undefined;
    try {
      if (!reference) throw new Error('Référence manquante.');
      const categoryId = catBySlug.get((r.categorie ?? '').toLowerCase());
      if (!categoryId) throw new Error(`Catégorie inconnue : « ${r.categorie ?? ''} ».`);
      const specs = Object.fromEntries(
        (r.caracteristiques ?? '').split('|').map((p) => p.split(':')).filter((kv) => kv.length >= 2 && kv[0]!.trim()).map(([k, ...v]) => [k!.trim(), v.join(':').trim()]),
      );
      const services = (r.services ?? '').split('|').map((s) => s.trim().toLowerCase()).filter(Boolean).map((s) => ({ installation: 'installation', formation: 'training', maintenance: 'maintenance', garantie: 'extended_warranty', financement: 'financing' })[s] ?? s);
      const parsed = productInput.safeParse({
        sku: reference,
        categoryId,
        name: r.nom,
        brand: r.marque || undefined,
        model: r.modele || undefined,
        description: r.description ?? '',
        specs,
        condition: CONDITION_FR[(r.etat || 'neuf').toLowerCase()] ?? r.etat,
        warrantyMonths: r.garantie_mois ? Number(r.garantie_mois) : undefined,
        priceMode: PRICE_FR[(r.mode_prix || 'sur devis').toLowerCase()] ?? r.mode_prix,
        basePrice: r.prix_base ? Number(String(r.prix_base).replace(/[\s ]/g, '').replace(',', '.')) : undefined,
        coefficient: r.coefficient ? Number(String(r.coefficient).replace(',', '.')) : null,
        services: services.filter((s) => s in SERVICES),
      });
      if (!parsed.success) throw new Error(parsed.error.issues.map((i) => `${i.path.join('.')} : ${i.message}`).join(' ; '));
      if (parsed.data.priceMode !== 'quote' && parsed.data.basePrice === undefined) throw new Error('Prix de base manquant (ou mettre « sur devis »).');
      valid.push({ line, data: { ...parsed.data, sku: reference } });
    } catch (err) {
      report.errors.push({ line, ...(reference ? { reference } : {}), message: (err as Error).message });
    }
  });

  if (report.errors.length > 0 || dryRun) {
    // Tout ou rien : un fichier avec erreurs n'est jamais appliqué partiellement
    for (const v of valid) {
      const [existing] = await db.select({ id: products.id }).from(products).where(eq(products.sku, v.data.sku));
      if (existing) report.updated++;
      else report.created++;
    }
    return { ...report, dryRun: true };
  }

  await db.transaction(async (tx) => {
    for (const v of valid) {
      const [existing] = await tx.select({ id: products.id }).from(products).where(eq(products.sku, v.data.sku));
      if (existing) {
        await tx.update(products).set(v.data).where(eq(products.id, existing.id));
        report.updated++;
      } else {
        await tx.insert(products).values({ ...v.data, slug: uniqueSlug(`${v.data.brand ?? ''} ${v.data.name}`), status: 'draft' });
        report.created++;
      }
    }
    await audit(tx, { actorId, action: 'equip.catalog_imported', meta: { created: report.created, updated: report.updated } });
  });
  return report;
}
