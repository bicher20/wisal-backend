import { sql } from 'drizzle-orm';
import type { Db } from './client.js';

/**
 * Règles que la base refusera après la migration de durcissement (A08-6). `regle` est l'expression exacte de la future
 * contrainte CHECK : comme elle, une valeur absente est acceptée.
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
