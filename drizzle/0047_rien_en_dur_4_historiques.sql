-- Rien en dur, lot 4 : les phrases d'historique écrites en base deviennent des clés du dictionnaire (historique.*),
-- composées à la lecture (texte modifiable dans l'admin, y compris pour l'historique passé). Une note saisie par
-- l'équipe (texte différent des phrases par défaut) reste une donnée et n'est pas touchée.
UPDATE "project_events" SET "message_key" = CASE "note"
  WHEN 'Demande reçue par l’équipe Wisal.' THEN 'historique.projet.recue'
  WHEN 'Demande annulée par vos soins.' THEN 'historique.projet.annulee'
  WHEN 'Un professionnel vous a envoyé un devis.' THEN 'historique.projet.devis_recu'
  WHEN 'Votre demande a été transmise à un professionnel sélectionné.' THEN 'historique.projet.transmise_un'
  WHEN 'Votre projet est en cours de réalisation.' THEN 'historique.projet.en_cours'
  WHEN 'Projet terminé.' THEN 'historique.projet.termine'
  WHEN 'Demande clôturée par l’équipe Wisal.' THEN 'historique.projet.cloturee'
END, "note" = NULL
WHERE "note" IN ('Demande reçue par l’équipe Wisal.', 'Demande annulée par vos soins.', 'Un professionnel vous a envoyé un devis.', 'Votre demande a été transmise à un professionnel sélectionné.', 'Votre projet est en cours de réalisation.', 'Projet terminé.', 'Demande clôturée par l’équipe Wisal.');
--> statement-breakpoint
UPDATE "project_events" SET "message_key" = 'historique.projet.transmise_plusieurs',
  "message_vars" = jsonb_build_object('nombre', (substring("note" from '^Votre demande a été transmise à ([0-9]+) professionnels sélectionnés\.$'))::int), "note" = NULL
WHERE "note" ~ '^Votre demande a été transmise à [0-9]+ professionnels sélectionnés\.$';
--> statement-breakpoint
UPDATE "supply_order_events" SET "message_key" = CASE "note"
  WHEN 'Commande créée, en attente du paiement par carte' THEN 'historique.commande.creee_carte'
  WHEN 'Commande créée, paiement à la livraison' THEN 'historique.commande.creee_livraison'
  WHEN 'Annulée par le client' THEN 'historique.commande.annulee_client'
  WHEN 'Paiement par carte accepté' THEN 'historique.commande.carte_acceptee'
  WHEN 'Paiement non finalisé dans le délai' THEN 'historique.commande.paiement_expire'
  WHEN 'Paiement invalide' THEN 'historique.commande.paiement_invalide'
  WHEN 'Paiement refusé par la banque' THEN 'historique.commande.paiement_refuse'
  WHEN 'Remboursement effectué' THEN 'historique.commande.rembourse'
END, "note" = NULL
WHERE "note" IN ('Commande créée, en attente du paiement par carte', 'Commande créée, paiement à la livraison', 'Annulée par le client', 'Paiement par carte accepté', 'Paiement non finalisé dans le délai', 'Paiement invalide', 'Paiement refusé par la banque', 'Remboursement effectué');
