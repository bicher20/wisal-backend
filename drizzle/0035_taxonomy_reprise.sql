-- Taxonomie : listes historiques des rubriques (codes inchangés) + codes présents dans les données (aucune perte).
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('career.profession', 'dentist', 'chirurgien-dentiste', 'Chirurgien-dentiste', 0, false),
  ('career.profession', 'orthodontist', 'orthodontiste', 'Orthodontiste', 1, false),
  ('career.profession', 'oral_surgeon', 'chirurgien-oral-implantologue', 'Chirurgien oral / implantologue', 2, false),
  ('career.profession', 'pediatric_dentist', 'pedodontiste', 'Pédodontiste', 3, false),
  ('career.profession', 'dental_assistant', 'assistant-e-dentaire', 'Assistant(e) dentaire', 4, false),
  ('career.profession', 'secretary', 'secretaire-accueil', 'Secrétaire / accueil', 5, false),
  ('career.profession', 'prosthetist', 'prothesiste-dentaire', 'Prothésiste dentaire', 6, false),
  ('career.profession', 'radiology_tech', 'manipulateur-trice-radio', 'Manipulateur(trice) radio', 7, false),
  ('career.profession', 'sales', 'commercial-e-delegue-e-dentaire', 'Commercial(e) / délégué(e) dentaire', 8, false),
  ('career.profession', 'practice_manager', 'responsable-de-cabinet-ou-de-centre', 'Responsable de cabinet ou de centre', 9, false),
  ('career.profession', 'other', 'autre-metier', 'Autre métier', 10, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'career.profession', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT category AS code FROM listings WHERE category IS NOT NULL AND (rubric = 'career')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'career.profession' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'career.profession', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT profession AS code FROM candidate_profiles WHERE profession IS NOT NULL) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'career.profession' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('career.contract', 'cdi', 'cdi', 'CDI', 0, false),
  ('career.contract', 'cdd', 'cdd', 'CDD', 1, false),
  ('career.contract', 'replacement', 'remplacement', 'Remplacement', 2, false),
  ('career.contract', 'shift', 'vacations-temps-partiel', 'Vacations / temps partiel', 3, false),
  ('career.contract', 'collaboration', 'collaboration-liberale', 'Collaboration libérale', 4, false),
  ('career.contract', 'internship', 'stage', 'Stage', 5, true)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'career.contract', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT transaction AS code FROM listings WHERE transaction IS NOT NULL AND (rubric = 'career')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'career.contract' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'career.contract', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT v AS code FROM candidate_profiles, jsonb_array_elements_text(CASE WHEN jsonb_typeof(contract_types) = 'array' THEN contract_types ELSE '[]'::jsonb END) v WHERE true) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'career.contract' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('campus.event_kind', 'fair', 'salon-forum', 'Salon / forum', 0, false),
  ('campus.event_kind', 'open_day', 'journee-portes-ouvertes', 'Journée portes ouvertes', 1, false),
  ('campus.event_kind', 'congress', 'congres-journee-scientifique', 'Congrès / journée scientifique', 2, false),
  ('campus.event_kind', 'workshop', 'atelier', 'Atelier', 3, false),
  ('campus.event_kind', 'other', 'autre', 'Autre', 4, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'campus.event_kind', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT kind AS code FROM campus_events WHERE kind IS NOT NULL) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'campus.event_kind' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('academy.theme', 'implantologie', 'implantologie', 'Implantologie', 0, false),
  ('academy.theme', 'parodontologie', 'parodontologie', 'Parodontologie', 1, false),
  ('academy.theme', 'endodontie', 'endodontie', 'Endodontie', 2, false),
  ('academy.theme', 'orthodontie', 'orthodontie-et-aligneurs', 'Orthodontie et aligneurs', 3, false),
  ('academy.theme', 'prothese', 'prothese-et-cfao', 'Prothèse et CFAO', 4, false),
  ('academy.theme', 'esthetique', 'dentisterie-esthetique', 'Dentisterie esthétique', 5, false),
  ('academy.theme', 'pedodontie', 'pedodontie', 'Pédodontie', 6, false),
  ('academy.theme', 'chirurgie', 'chirurgie-orale', 'Chirurgie orale', 7, false),
  ('academy.theme', 'radiologie', 'imagerie-et-radioprotection', 'Imagerie et radioprotection', 8, false),
  ('academy.theme', 'hygiene', 'hygiene-et-asepsie', 'Hygiène et asepsie', 9, false),
  ('academy.theme', 'urgences', 'urgences-au-cabinet', 'Urgences au cabinet', 10, false),
  ('academy.theme', 'gestion', 'gestion-du-cabinet', 'Gestion du cabinet', 11, false),
  ('academy.theme', 'assistanat', 'assistanat-dentaire', 'Assistanat dentaire', 12, false),
  ('academy.theme', 'numerique', 'numerique-et-logiciels', 'Numérique et logiciels', 13, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'academy.theme', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT theme AS code FROM academy_courses WHERE theme IS NOT NULL) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'academy.theme' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('immo.category', 'bare_premises', 'local-nu', 'Local nu', 0, false),
  ('immo.category', 'medical_floor', 'plateau-medical', 'Plateau médical', 1, false),
  ('immo.category', 'equipped_cabinet', 'cabinet-deja-equipe', 'Cabinet déjà équipé', 2, false),
  ('immo.category', 'medical_center_unit', 'local-dans-un-centre-medical', 'Local dans un centre médical', 3, false),
  ('immo.category', 'professional_apartment', 'appartement-a-usage-professionnel', 'Appartement à usage professionnel', 4, false),
  ('immo.category', 'villa', 'villa-a-usage-professionnel', 'Villa à usage professionnel', 5, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'immo.category', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT category AS code FROM listings WHERE category IS NOT NULL AND (rubric = 'immo')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'immo.category' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('immo.transaction', 'rent', 'location', 'Location', 0, true),
  ('immo.transaction', 'sale', 'vente', 'Vente', 1, true),
  ('immo.transaction', 'lease_transfer', 'cession-de-droit-au-bail', 'Cession de droit au bail', 2, true),
  ('immo.transaction', 'part_time', 'location-a-temps-partiel-partage-de-cabinet', 'Location à temps partiel / partage de cabinet', 3, true)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'immo.transaction', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT transaction AS code FROM listings WHERE transaction IS NOT NULL AND (rubric = 'immo')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'immo.transaction' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('transfer.practice', 'general', 'omnipratique', 'Omnipratique', 0, false),
  ('transfer.practice', 'orthodontics', 'orthodontie', 'Orthodontie', 1, false),
  ('transfer.practice', 'implantology', 'implantologie', 'Implantologie', 2, false),
  ('transfer.practice', 'pediatric', 'pedodontie', 'Pédodontie', 3, false),
  ('transfer.practice', 'periodontics', 'parodontologie', 'Parodontologie', 4, false),
  ('transfer.practice', 'multi', 'cabinet-de-groupe-centre', 'Cabinet de groupe / centre', 5, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'transfer.practice', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT category AS code FROM listings WHERE category IS NOT NULL AND (rubric = 'transfer')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'transfer.practice' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('transfer.transaction', 'full_sale', 'cession-totale', 'Cession totale', 0, true),
  ('transfer.transaction', 'progressive_sale', 'cession-progressive', 'Cession progressive', 1, true),
  ('transfer.transaction', 'collaboration', 'collaboration-en-vue-de-cession', 'Collaboration en vue de cession', 2, true),
  ('transfer.transaction', 'association', 'association-entree-au-capital', 'Association (entrée au capital)', 3, true),
  ('transfer.transaction', 'wanted', 'recherche-de-cabinet-repreneur', 'Recherche de cabinet (repreneur)', 4, true)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'transfer.transaction', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT transaction AS code FROM listings WHERE transaction IS NOT NULL AND (rubric = 'transfer')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'transfer.transaction' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('design.service', 'space_planning', 'plan-damenagement-et-circulation', 'Plan d’aménagement et circulation', 0, false),
  ('design.service', 'interior_design', 'architecture-interieure', 'Architecture intérieure', 1, false),
  ('design.service', 'sterilization_room', 'conception-de-la-salle-de-sterilisation', 'Conception de la salle de stérilisation', 2, false),
  ('design.service', 'radiology_room', 'conception-de-la-salle-de-radiologie', 'Conception de la salle de radiologie', 3, false),
  ('design.service', 'furniture', 'mobilier-sur-mesure', 'Mobilier sur mesure', 4, false),
  ('design.service', 'lighting', 'eclairage', 'Éclairage', 5, false),
  ('design.service', 'signage', 'signaletique-et-identite-du-cabinet', 'Signalétique et identité du cabinet', 6, false),
  ('design.service', 'permits', 'dossiers-administratifs-et-autorisations', 'Dossiers administratifs et autorisations', 7, false),
  ('design.service', 'project_management', 'suivi-de-chantier', 'Suivi de chantier', 8, false),
  ('design.service', '3d_rendering', 'rendus-3d', 'Rendus 3D', 9, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'design.service', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT v AS code FROM pro_profiles, unnest(services) v WHERE true AND ('design' = any(rubrics))) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'design.service' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'design.service', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT v AS code FROM project_requests, jsonb_array_elements_text(CASE WHEN jsonb_typeof(details -> 'services') = 'array' THEN details -> 'services' ELSE '[]'::jsonb END) v WHERE true AND (rubric = 'design')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'design.service' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('build.trade', 'dental_plumbing', 'plomberie-dentaire-arrivees-evacuations-aspiration', 'Plomberie dentaire (arrivées, évacuations, aspiration)', 0, false),
  ('build.trade', 'electricity', 'electricite-et-courants-faibles', 'Électricité et courants faibles', 1, false),
  ('build.trade', 'radiation_protection', 'radioprotection-blindage-des-salles', 'Radioprotection (blindage des salles)', 2, false),
  ('build.trade', 'hvac', 'climatisation-et-ventilation', 'Climatisation et ventilation', 3, false),
  ('build.trade', 'joinery', 'menuiserie-et-agencement', 'Menuiserie et agencement', 4, false),
  ('build.trade', 'flooring', 'sols-et-revetements', 'Sols et revêtements', 5, false),
  ('build.trade', 'painting', 'peinture-et-finitions', 'Peinture et finitions', 6, false),
  ('build.trade', 'partitions', 'cloisons-et-faux-plafonds', 'Cloisons et faux plafonds', 7, false),
  ('build.trade', 'compressed_air', 'air-comprime-et-compresseur', 'Air comprimé et compresseur', 8, false),
  ('build.trade', 'turnkey', 'travaux-cle-en-main-tous-corps-detat', 'Travaux clé en main (tous corps d’état)', 9, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'build.trade', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT v AS code FROM pro_profiles, unnest(services) v WHERE true AND ('build' = any(rubrics))) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'build.trade' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'build.trade', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT v AS code FROM project_requests, jsonb_array_elements_text(CASE WHEN jsonb_typeof(details -> 'trades') = 'array' THEN details -> 'trades' ELSE '[]'::jsonb END) v WHERE true AND (rubric = 'build')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'build.trade' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('finance.object', 'premises', 'achat-du-local', 'Achat du local', 0, false),
  ('finance.object', 'transfer', 'reprise-de-cabinet', 'Reprise de cabinet', 1, false),
  ('finance.object', 'equipment', 'equipement', 'Équipement', 2, false),
  ('finance.object', 'works', 'travaux-damenagement', 'Travaux d’aménagement', 3, false),
  ('finance.object', 'cash', 'tresorerie-dinstallation', 'Trésorerie d’installation', 4, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "status")
SELECT 'finance.object', x.code, 'ancien-' || replace(x.code, '_', '-'), x.code, 1000, 'archived' FROM (SELECT DISTINCT data ->> 'object' AS code FROM leads WHERE data ? 'object' AND (rubric = 'finance')) x
WHERE x.code ~ '^[a-z0-9_]{1,60}$' AND NOT EXISTS (SELECT 1 FROM "taxonomy_terms" t WHERE t.scheme = 'finance.object' AND t.code = x.code)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "code", "slug", "label_fr", "sort_order", "locked") VALUES
  ('lab.work', 'fixed', 'prothese-fixe', 'Prothèse fixe', 0, true),
  ('lab.work', 'removable', 'prothese-amovible', 'Prothèse amovible', 1, true),
  ('lab.work', 'ortho', 'orthodontie-et-gouttieres', 'Orthodontie et gouttières', 2, true),
  ('lab.work', 'digital', 'numerique-cfao', 'Numérique (CFAO)', 3, true),
  ('lab.work', 'appliances', 'appareils-et-gouttieres-de-protection', 'Appareils et gouttières de protection', 4, true)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("scheme", "parent_id", "code", "slug", "label_fr", "sort_order", "locked")
SELECT 'lab.work', p.id, v.code, v.slug, v.label, v.ord, v.locked FROM (VALUES
  ('fixed', 'couronne', 'couronne', 'Couronne', 0, true),
  ('fixed', 'bridge', 'bridge', 'Bridge', 1, true),
  ('fixed', 'inlay_onlay', 'inlay-onlay', 'Inlay / onlay', 2, true),
  ('fixed', 'facette', 'facette', 'Facette', 3, true),
  ('fixed', 'couronne_implant', 'couronne-sur-implant', 'Couronne sur implant', 4, true),
  ('fixed', 'pilier_personnalise', 'pilier-implantaire-personnalise', 'Pilier implantaire personnalisé', 5, true),
  ('fixed', 'provisoire', 'provisoire', 'Provisoire', 6, true),
  ('fixed', 'inlay_core', 'inlay-core-faux-moignon', 'Inlay-core / faux moignon', 7, true),
  ('removable', 'complete', 'prothese-complete', 'Prothèse complète', 0, true),
  ('removable', 'partielle_metallique', 'partielle-metallique-stellite', 'Partielle métallique (stellite)', 1, true),
  ('removable', 'partielle_flexible', 'partielle-flexible', 'Partielle flexible', 2, true),
  ('removable', 'partielle_resine', 'partielle-resine', 'Partielle résine', 3, true),
  ('removable', 'prothese_implant', 'prothese-amovible-sur-implants', 'Prothèse amovible sur implants', 4, true),
  ('removable', 'reparation', 'reparation-adjonction-rebasage', 'Réparation / adjonction / rebasage', 5, true),
  ('ortho', 'gouttieres_alignement', 'gouttieres-dalignement', 'Gouttières d’alignement', 0, true),
  ('ortho', 'contention', 'contention-fixe-ou-amovible', 'Contention (fixe ou amovible)', 1, true),
  ('ortho', 'appareil_amovible', 'appareil-orthodontique-amovible', 'Appareil orthodontique amovible', 2, true),
  ('digital', 'guide_chirurgical', 'guide-chirurgical-implantaire', 'Guide chirurgical implantaire', 0, true),
  ('digital', 'modele_imprime', 'modele-imprime-3d', 'Modèle imprimé 3D', 1, true),
  ('digital', 'conception_cao', 'conception-cao-seule-fichier', 'Conception CAO seule (fichier)', 2, true),
  ('digital', 'wax_up', 'wax-up-projet-esthetique-numerique', 'Wax-up / projet esthétique numérique', 3, true),
  ('appliances', 'gouttiere_occlusale', 'gouttiere-occlusale-bruxisme', 'Gouttière occlusale (bruxisme)', 0, true),
  ('appliances', 'gouttiere_blanchiment', 'gouttiere-de-blanchiment', 'Gouttière de blanchiment', 1, true),
  ('appliances', 'protege_dents', 'protege-dents-sportif', 'Protège-dents sportif', 2, true),
  ('appliances', 'orthese_ronflement', 'orthese-davancee-mandibulaire', 'Orthèse d’avancée mandibulaire', 3, true)
) AS v(parent, code, slug, label, ord, locked) JOIN "taxonomy_terms" p ON p.scheme = 'lab.work' AND p.code = v.parent
ON CONFLICT DO NOTHING;
