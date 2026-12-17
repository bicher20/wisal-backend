-- Catégories Equip par défaut (l'équipe Wisal en ajoute, renomme ou désactive depuis l'admin)
INSERT INTO "equip_categories" ("slug", "name", "position") VALUES
  ('fauteuils', 'Fauteuils et units', 10),
  ('radiologie', 'Radiologie', 20),
  ('sterilisation', 'Stérilisation et hygiène', 30),
  ('aspiration-compresseurs', 'Aspiration et compresseurs', 40),
  ('numerique', 'Numérique et CFAO', 50),
  ('instruments-rotatifs', 'Instruments rotatifs', 60),
  ('mobilier', 'Mobilier de cabinet', 70)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "equip_categories" ("slug", "name", "position", "parent_id")
SELECT v.slug, v.name, v.position, p.id FROM (VALUES
  ('radiologie-panoramique', 'Panoramiques', 1, 'radiologie'),
  ('radiologie-cone-beam', 'Cone beam (CBCT)', 2, 'radiologie'),
  ('radiologie-capteurs', 'Capteurs et générateurs intra-oraux', 3, 'radiologie'),
  ('sterilisation-autoclaves', 'Autoclaves', 1, 'sterilisation'),
  ('sterilisation-thermodesinfecteurs', 'Thermodésinfecteurs', 2, 'sterilisation'),
  ('numerique-scanners', 'Scanners intra-oraux', 1, 'numerique'),
  ('numerique-usineuses', 'Usineuses et fours', 2, 'numerique'),
  ('numerique-impression-3d', 'Imprimantes 3D', 3, 'numerique'),
  ('instruments-turbines', 'Turbines', 1, 'instruments-rotatifs'),
  ('instruments-contre-angles', 'Contre-angles et pièces à main', 2, 'instruments-rotatifs'),
  ('instruments-micromoteurs', 'Micromoteurs', 3, 'instruments-rotatifs')
) AS v(slug, name, position, parent_slug)
JOIN "equip_categories" p ON p.slug = v.parent_slug
ON CONFLICT ("slug") DO NOTHING;
