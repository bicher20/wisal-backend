-- Retour arrière des migrations 0046-0047 (rien en dur, lot 4) : phrases d'historique réécrites en base (texte par défaut),
-- colonnes retirées, migrations désinscrites. Script à lancer à la main, APRÈS une sauvegarde vérifiée :
--   W46=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_rien_en_dur_4')).when)")
--   W47=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_rien_en_dur_4_historiques')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0046=$W46 -v when_0047=$W47 -f drizzle/rollback/0046-0047_rien_en_dur_4.down.sql
BEGIN;

-- Valable seulement si la migration 0047 est la DERNIÈRE appliquée : Drizzle ne rejoue jamais une migration plus ancienne que
-- la dernière de son journal. Refusé sinon ; dans ce cas, restaurer une sauvegarde complète (docs/09-deploiement.md).
SELECT set_config('wisal.retour_arriere', :'when_0047', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0047 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;
UPDATE "project_events" SET "note" = CASE "message_key"
  WHEN 'historique.projet.recue' THEN 'Demande reçue par l’équipe Wisal.'
  WHEN 'historique.projet.annulee' THEN 'Demande annulée par vos soins.'
  WHEN 'historique.projet.devis_recu' THEN 'Un professionnel vous a envoyé un devis.'
  WHEN 'historique.projet.transmise_un' THEN 'Votre demande a été transmise à un professionnel sélectionné.'
  WHEN 'historique.projet.transmise_plusieurs' THEN 'Votre demande a été transmise à ' || ("message_vars"->>'nombre') || ' professionnels sélectionnés.'
  WHEN 'historique.projet.en_cours' THEN 'Votre projet est en cours de réalisation.'
  WHEN 'historique.projet.termine' THEN 'Projet terminé.'
  WHEN 'historique.projet.cloturee' THEN 'Demande clôturée par l’équipe Wisal.'
END WHERE "note" IS NULL AND "message_key" IS NOT NULL;
UPDATE "supply_order_events" SET "note" = CASE "message_key"
  WHEN 'historique.commande.creee_carte' THEN 'Commande créée, en attente du paiement par carte'
  WHEN 'historique.commande.creee_livraison' THEN 'Commande créée, paiement à la livraison'
  WHEN 'historique.commande.annulee_client' THEN 'Annulée par le client'
  WHEN 'historique.commande.carte_acceptee' THEN 'Paiement par carte accepté'
  WHEN 'historique.commande.paiement_expire' THEN 'Paiement non finalisé dans le délai'
  WHEN 'historique.commande.paiement_invalide' THEN 'Paiement invalide'
  WHEN 'historique.commande.paiement_refuse' THEN 'Paiement refusé par la banque'
  WHEN 'historique.commande.rembourse' THEN 'Remboursement effectué'
END WHERE "note" IS NULL AND "message_key" IS NOT NULL;
ALTER TABLE "project_events" DROP COLUMN "message_key", DROP COLUMN "message_vars";
ALTER TABLE "supply_order_events" DROP COLUMN "message_key", DROP COLUMN "message_vars";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at IN (:'when_0046', :'when_0047');
COMMIT;
