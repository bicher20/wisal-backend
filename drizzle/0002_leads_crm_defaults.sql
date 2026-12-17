-- Étapes du pipeline et motifs de perte par défaut (l'équipe Wisal peut en ajouter depuis l'admin)
INSERT INTO "lead_stages" ("key", "label", "position", "kind", "counts_as_contact", "is_system") VALUES
  ('new', 'Nouveau', 10, 'open', false, true),
  ('contacted', 'Contacté', 20, 'open', true, true),
  ('qualified', 'Qualifié', 30, 'open', true, true),
  ('transferred', 'Transmis au partenaire', 40, 'open', true, true),
  ('offer', 'Devis / offre', 50, 'open', true, true),
  ('won', 'Gagné', 90, 'won', true, true),
  ('lost', 'Perdu', 100, 'lost', true, true)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "lead_lost_reasons" ("key", "label", "exclude_from_conversion", "recontact_after_days", "is_system") VALUES
  ('unreachable', 'Injoignable', false, 30, true),
  ('not_serious', 'Pas sérieux', false, NULL, true),
  ('budget', 'Budget insuffisant', false, 90, true),
  ('handled_elsewhere', 'Déjà traité ailleurs', false, NULL, true),
  ('out_of_zone', 'Hors zone', false, NULL, true),
  ('duplicate', 'Doublon', true, NULL, true),
  ('other', 'Autre', false, NULL, true)
ON CONFLICT ("key") DO NOTHING;
