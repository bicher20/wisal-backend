-- Retour arrière de 0060_accords_invitations : retire les tables et colonnes ajoutées (accords par partenaire, invitations,
-- preuve Academy, dates d'accès au dossier, annonce en attente, révisions).
-- PERTE DE DONNÉES : les preuves d'accord et de retrait disparaissent. À ne plus utiliser après l'ouverture : l'API précédente
-- fonctionne avec cette base (elle ignore les ajouts), ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, APRÈS une sauvegarde vérifiée.
--   W60=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_accords_invitations')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0060=$W60 -f drizzle/rollback/0060_accords_invitations.down.sql
BEGIN;

-- Valable seulement si la migration 0060 est la DERNIÈRE appliquée : Drizzle ne rejoue jamais une migration plus ancienne que
-- la dernière de son journal. Refusé sinon ; dans ce cas, restaurer une sauvegarde complète (docs/09-deploiement.md).
SELECT set_config('wisal.retour_arriere', :'when_0060', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0060 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
  -- Une annonce en attente redeviendrait lisible par son auteur : l'équipe tranche d'abord
  IF EXISTS (SELECT 1 FROM "listings" WHERE "held_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'Retour arrière refusé : des annonces attendent une décision. Attribuez-les d''abord dans l''administration.';
  END IF;
END $garde$;

DROP INDEX "documents_uploader_idx";
DROP INDEX "cms_versions_slug_idx";
ALTER TABLE "supply_promo_codes" DROP COLUMN "revision";
ALTER TABLE "supply_flash_sales" DROP COLUMN "revision";
ALTER TABLE "academy_registrations" DROP COLUMN "contact_notice_version", DROP COLUMN "contact_notice_at";
ALTER TABLE "listings" DROP COLUMN "held_organization_id", DROP COLUMN "held_at";
ALTER TABLE "access_requests" DROP COLUMN "revoked_at", DROP COLUMN "prequalified_at";
DROP TABLE "organization_invitations";
DROP TABLE "lead_consents";
DROP TABLE "partners";
DROP TABLE "consent_texts";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0060';
COMMIT;
