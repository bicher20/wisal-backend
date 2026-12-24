import { sql } from 'drizzle-orm';
import { check } from 'drizzle-orm/pg-core';
import type { Db } from './client.js';

/**
 * Règles que la base refuse depuis la migration 0061 (A08-6). `regle` est l'expression exacte de la contrainte CHECK, lue aussi
 * par le schéma (`reglesDe`) et par le contrôle fait avant la migration : une valeur absente est acceptée.
 */
export const REGLES_DURCISSEMENT: { nom: string; table: string; regle: string }[] = [
  { nom: 'supply_flash_sales_discount_ck', table: 'supply_flash_sales', regle: 'discount_percent between 1 and 90' },
  { nom: 'supply_flash_sales_dates_ck', table: 'supply_flash_sales', regle: 'ends_at > starts_at' },
  { nom: 'supply_promo_codes_value_ck', table: 'supply_promo_codes', regle: 'value > 0' },
  { nom: 'supply_promo_codes_percent_ck', table: 'supply_promo_codes', regle: "kind <> 'percent' or value <= 90" },
  { nom: 'supply_promo_codes_dates_ck', table: 'supply_promo_codes', regle: 'expires_at > starts_at' },
  { nom: 'supply_promo_codes_min_ck', table: 'supply_promo_codes', regle: 'min_subtotal_cents >= 0' },
  { nom: 'listings_price_ck', table: 'listings', regle: 'price >= 0' },
  { nom: 'listings_surface_ck', table: 'listings', regle: 'surface_m2 >= 0' },
  { nom: 'credit_pack_orders_credits_ck', table: 'credit_pack_orders', regle: 'credits > 0' },
  { nom: 'credit_pack_orders_price_ck', table: 'credit_pack_orders', regle: 'price_cents >= 0' },
  { nom: 'credit_pack_orders_status_ck', table: 'credit_pack_orders', regle: "status in ('pending', 'paid', 'cancelled', 'refunded')" },
  { nom: 'payments_currency_ck', table: 'payments', regle: "currency = 'MAD'" },
];

/** Contraintes CHECK d'une table, pour sa déclaration dans le schéma. */
export const reglesDe = (table: string) => REGLES_DURCISSEMENT.filter((r) => r.table === table).map((r) => check(r.nom, sql.raw(r.regle)));

/** Compte les lignes que chaque règle refuserait, avec 20 identifiants au plus. Transaction en lecture seule. */
export async function compterFautives(db: Db) {
  return db.transaction(
    async (tx) => {
      const out: { nom: string; table: string; regle: string; fautives: number; exemples: string[] }[] = [];
      for (const r of REGLES_DURCISSEMENT) {
        const { rows } = await tx.execute<{ id: string; total: number }>(sql`select id, count(*) over ()::int as total from ${sql.identifier(r.table)} where not (${sql.raw(r.regle)}) order by id limit 20`);
        out.push({ ...r, fautives: rows[0]?.total ?? 0, exemples: rows.map((x) => x.id) });
      }
      return out;
    },
    { accessMode: 'read only' },
  );
}

/**
 * Juste avant les migrations : une ligne que la 0061 refuserait arrête la mise à jour avec son nom, au lieu d'une erreur PostgreSQL
 * au milieu de la transaction. Rien n'est modifié et l'API en place continue. Sans objet sur une base neuve, ou une fois les contraintes posées.
 */
export async function refuserFautives(db: Db): Promise<void> {
  const { rows } = await db.execute<{ pretes: number; posees: number }>(sql`select
    (select count(distinct table_name)::int from information_schema.tables where table_schema = 'public' and table_name in (${sql.join([...new Set(REGLES_DURCISSEMENT.map((r) => r.table))].map((t) => sql`${t}`), sql`, `)})) as pretes,
    (select count(*)::int from pg_constraint where conname in (${sql.join(REGLES_DURCISSEMENT.map((r) => sql`${r.nom}`), sql`, `)})) as posees`);
  if (rows[0]!.pretes < new Set(REGLES_DURCISSEMENT.map((r) => r.table)).size || rows[0]!.posees === REGLES_DURCISSEMENT.length) return;
  const refus = (await compterFautives(db)).filter((r) => r.fautives);
  if (!refus.length) return;
  const detail = refus.map((r) => `${r.table} : ${r.fautives} ligne(s) hors de la règle « ${r.regle} » (${r.nom}), par exemple ${r.exemples.slice(0, 5).join(', ')}`).join('\n- ');
  throw new Error(`Migration 0061 refusée avant de commencer, rien n’a été modifié :\n- ${detail}\nListe complète : scripts/controle-durcissement.ts. Corrigez ces lignes une à une, puis relancez.`);
}
