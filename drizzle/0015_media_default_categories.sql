-- Rubriques éditoriales par défaut de Wisal Media (modifiables dans l'admin)
INSERT INTO "media_categories" ("slug", "name", "description", "sort_order") VALUES
  ('actualites', 'Actualités', 'Les nouvelles du secteur dentaire au Maroc.', 10),
  ('installation', 'S’installer', 'Local, financement, démarches : ouvrir son cabinet pas à pas.', 20),
  ('gestion-du-cabinet', 'Gestion du cabinet', 'Organisation, équipe, patientèle et rentabilité.', 30),
  ('equipement', 'Équipement', 'Choisir, financer et entretenir son matériel.', 40),
  ('formation', 'Formation', 'Congrès, formations continues et carrière.', 50),
  ('reglementation', 'Réglementation', 'Textes, obligations et démarches officielles.', 60)
ON CONFLICT ("slug") DO NOTHING;
