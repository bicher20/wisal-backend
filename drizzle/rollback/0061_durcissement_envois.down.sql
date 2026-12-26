-- Retour arrière de 0061_durcissement_envois : retire les 12 contraintes CHECK, la table des clés d'envoi et le compte des
-- e-mails ; remet l'ancien index des partenaires (un seul par structure, actif ou non).
-- PERTE DE DONNÉES : clés d'envoi des dernières 24 heures (une écriture rejouée pendant le retour peut être faite deux fois) et
-- compte de chaque e-mail du journal (l'API précédente le retrouve par le modèle et le journal d'audit).
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W61=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_durcissement_envois')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0061=$W61 -f drizzle/rollback/0061_durcissement_envois.down.sql
BEGIN;

-- Valable seulement si la migration 0061 est la DERNIÈRE appliquée : Drizzle ne rejoue jamais une migration plus ancienne que
-- la dernière de son journal. Refusé sinon ; dans ce cas, restaurer une sauvegarde complète (docs/09-deploiement.md).
SELECT set_config('wisal.retour_arriere', :'when_0061', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0061 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
  -- Structure renommée : elle a deux partenaires, chacun avec ses accords. L'ancien index n'en admet qu'un
  IF EXISTS (SELECT 1 FROM "partners" WHERE "organization_id" IS NOT NULL GROUP BY "organization_id" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Retour arrière refusé : une structure renommée a plusieurs partenaires, et leurs accords ne se fusionnent pas. Restaurez une sauvegarde.';
  END IF;
END $garde$;

ALTER TABLE "supply_promo_codes" DROP CONSTRAINT "supply_promo_codes_value_ck", DROP CONSTRAINT "supply_promo_codes_percent_ck", DROP CONSTRAINT "supply_promo_codes_dates_ck", DROP CONSTRAINT "supply_promo_codes_min_ck";
ALTER TABLE "supply_flash_sales" DROP CONSTRAINT "supply_flash_sales_discount_ck", DROP CONSTRAINT "supply_flash_sales_dates_ck";
ALTER TABLE "payments" DROP CONSTRAINT "payments_currency_ck";
ALTER TABLE "credit_pack_orders" DROP CONSTRAINT "credit_pack_orders_credits_ck", DROP CONSTRAINT "credit_pack_orders_price_ck", DROP CONSTRAINT "credit_pack_orders_status_ck";
ALTER TABLE "listings" DROP CONSTRAINT "listings_price_ck", DROP CONSTRAINT "listings_surface_ck";
DROP INDEX "partners_organization_active_uq";
CREATE UNIQUE INDEX "partners_organization_uq" ON "partners" USING btree ("organization_id");
ALTER TABLE "email_deliveries" DROP COLUMN "user_id";
DROP TABLE "idempotency_keys";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0061';
COMMIT;
