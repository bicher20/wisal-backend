-- Tags communs : vocabulaire par défaut et reprise des données existantes (sans perte).
-- Normalisation identique à normalizeTag() (src/modules/tags/tags.normalize.ts) : minuscules, accents retirés,
-- ponctuation → espace, pluriel simple (s/x final d'un mot de 4 lettres ou plus) retiré.
CREATE FUNCTION pg_temp.tag_norm(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT trim(regexp_replace(regexp_replace(regexp_replace(
    translate(replace(replace(lower(t), 'œ', 'oe'), 'æ', 'ae'), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'),
    '[^a-z0-9]+', ' ', 'g'), '([a-z0-9]{3,})[sx]( |$)', '\1\2', 'g'), ' +', ' ', 'g'))
$$;
--> statement-breakpoint
CREATE FUNCTION pg_temp.tag_slug(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT left(trim(both '-' from regexp_replace(
    translate(replace(replace(replace(replace(lower(t), 'œ', 'oe'), 'æ', 'ae'), '''', ''), '’', ''), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'),
    '[^a-z0-9]+', '-', 'g')), 80)
$$;
--> statement-breakpoint
-- 1. Vocabulaire par défaut (spécialités = liste Emploi + thèmes cliniques Formation ; thèmes ; compétences ; usages cliniques ; espaces)
INSERT INTO "tags" ("slug", "facet", "label_fr", "norm", "source_keys", "sort_order")
SELECT pg_temp.tag_slug(v.label), v.facet::tag_facet, v.label, pg_temp.tag_norm(v.label), v.keys, v.ord
FROM (VALUES
  ('Omnipratique', 'specialty', ARRAY['career.specialty:general'], 1),
  ('Orthodontie', 'specialty', ARRAY['career.specialty:orthodontics', 'academy.theme:orthodontie'], 2),
  ('Implantologie', 'specialty', ARRAY['career.specialty:implantology', 'academy.theme:implantologie'], 3),
  ('Endodontie', 'specialty', ARRAY['career.specialty:endodontics', 'academy.theme:endodontie'], 4),
  ('Parodontologie', 'specialty', ARRAY['career.specialty:periodontics', 'academy.theme:parodontologie'], 5),
  ('Pédodontie', 'specialty', ARRAY['career.specialty:pediatric', 'academy.theme:pedodontie'], 6),
  ('Prothèse', 'specialty', ARRAY['career.specialty:prosthodontics', 'academy.theme:prothese'], 7),
  ('Esthétique dentaire', 'specialty', ARRAY['career.specialty:aesthetics', 'academy.theme:esthetique'], 8),
  ('Chirurgie orale', 'specialty', ARRAY['career.specialty:surgery', 'academy.theme:chirurgie'], 9),
  ('Imagerie et radioprotection', 'theme', ARRAY['academy.theme:radiologie'], 1),
  ('Hygiène et asepsie', 'theme', ARRAY['academy.theme:hygiene'], 2),
  ('Urgences au cabinet', 'theme', ARRAY['academy.theme:urgences'], 3),
  ('Gestion du cabinet', 'theme', ARRAY['academy.theme:gestion'], 4),
  ('Assistanat dentaire', 'theme', ARRAY['academy.theme:assistanat'], 5),
  ('Numérique et logiciels', 'theme', ARRAY['academy.theme:numerique'], 6),
  ('Installation', 'theme', ARRAY[]::text[], 7),
  ('Financement', 'theme', ARRAY[]::text[], 8),
  ('Réglementation', 'theme', ARRAY[]::text[], 9),
  ('Logiciel de gestion de cabinet', 'skill', ARRAY[]::text[], 1),
  ('Radiologie numérique et cone beam', 'skill', ARRAY[]::text[], 2),
  ('Empreinte optique', 'skill', ARRAY[]::text[], 3),
  ('Aide opératoire à quatre mains', 'skill', ARRAY[]::text[], 4),
  ('Stérilisation et traçabilité', 'skill', ARRAY[]::text[], 5),
  ('Accueil et prise de rendez-vous', 'skill', ARRAY[]::text[], 6),
  ('Facturation AMO et mutuelles', 'skill', ARRAY[]::text[], 7),
  ('Pose d''aligneurs', 'skill', ARRAY[]::text[], 8),
  ('Prophylaxie', 'clinical_use', ARRAY[]::text[], 1),
  ('Anesthésie', 'clinical_use', ARRAY[]::text[], 2),
  ('Restauration composite', 'clinical_use', ARRAY[]::text[], 3),
  ('Empreintes', 'clinical_use', ARRAY[]::text[], 4),
  ('Collage', 'clinical_use', ARRAY[]::text[], 5),
  ('Traitement canalaire', 'clinical_use', ARRAY[]::text[], 6),
  ('Blanchiment', 'clinical_use', ARRAY[]::text[], 7),
  ('Stérilisation', 'clinical_use', ARRAY[]::text[], 8),
  ('Protection individuelle', 'clinical_use', ARRAY[]::text[], 9),
  ('Salle de soins', 'space', ARRAY[]::text[], 1),
  ('Accueil et salle d''attente', 'space', ARRAY[]::text[], 2),
  ('Salle de stérilisation', 'space', ARRAY[]::text[], 3),
  ('Salle de radiologie', 'space', ARRAY[]::text[], 4),
  ('Bureau et administration', 'space', ARRAY[]::text[], 5)
) AS v(label, facet, keys, ord)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- 2. Valeurs libres existantes (tags Actualités → thème, galerie → espace, compétences des profils → compétence).
-- Une valeur déjà présente dans le vocabulaire (même forme normalisée, toutes facettes, synonymes compris) est réutilisée.
CREATE TEMP TABLE tag_raw ON COMMIT DROP AS
  SELECT DISTINCT trim(v) AS raw, 'theme'::tag_facet AS facet FROM media_article_meta, unnest(tags) AS v WHERE trim(v) <> ''
  UNION SELECT DISTINCT trim(v), 'space'::tag_facet FROM inspirations, unnest(tags) AS v WHERE trim(v) <> ''
  UNION SELECT DISTINCT trim(v), 'skill'::tag_facet FROM candidate_profiles, jsonb_array_elements_text(skills) AS v WHERE trim(v) <> '';
--> statement-breakpoint
INSERT INTO "tags" ("slug", "facet", "label_fr", "norm")
SELECT DISTINCT ON (r.facet, pg_temp.tag_norm(r.raw))
  CASE WHEN EXISTS (SELECT 1 FROM tags x WHERE x.slug = pg_temp.tag_slug(r.raw)) THEN pg_temp.tag_slug(r.raw) || '-' || r.facet ELSE pg_temp.tag_slug(r.raw) END,
  r.facet, upper(left(r.raw, 1)) || substr(r.raw, 2), pg_temp.tag_norm(r.raw)
FROM tag_raw r
WHERE pg_temp.tag_norm(r.raw) <> ''
  AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.norm = pg_temp.tag_norm(r.raw) OR pg_temp.tag_norm(r.raw) = ANY (t.synonyms))
ORDER BY r.facet, pg_temp.tag_norm(r.raw), r.raw
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Correspondance valeur libre → tag (priorité : même facette, puis spécialité, puis le plus ancien)
CREATE TEMP TABLE tag_map ON COMMIT DROP AS
  SELECT DISTINCT ON (r.raw, r.facet) r.raw, r.facet, t.id AS tag_id, t.slug
  FROM tag_raw r JOIN tags t ON t.norm = pg_temp.tag_norm(r.raw) OR pg_temp.tag_norm(r.raw) = ANY (t.synonyms)
  ORDER BY r.raw, r.facet, (t.facet = r.facet) DESC, (t.facet = 'specialty') DESC, t.created_at;
--> statement-breakpoint
-- 3. Liaisons
INSERT INTO tag_links (tag_id, target, page_id, origin)
SELECT DISTINCT m.tag_id, 'page'::tag_target, a.page_id, 'manual'::tag_link_origin
FROM media_article_meta a, unnest(a.tags) AS v JOIN tag_map m ON m.raw = trim(v) AND m.facet = 'theme'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO tag_links (tag_id, target, inspiration_id, origin)
SELECT DISTINCT m.tag_id, 'inspiration'::tag_target, i.id, 'manual'::tag_link_origin
FROM inspirations i, unnest(i.tags) AS v JOIN tag_map m ON m.raw = trim(v) AND m.facet = 'space'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO tag_links (tag_id, target, candidate_id, origin)
SELECT DISTINCT m.tag_id, 'candidate'::tag_target, c.user_id, 'manual'::tag_link_origin
FROM candidate_profiles c, jsonb_array_elements_text(c.skills) AS v JOIN tag_map m ON m.raw = trim(v) AND m.facet = 'skill'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO tag_links (tag_id, target, candidate_id, origin)
SELECT DISTINCT t.id, 'candidate'::tag_target, c.user_id, 'derived'::tag_link_origin
FROM candidate_profiles c, jsonb_array_elements_text(c.specialties) AS k JOIN tags t ON ('career.specialty:' || k) = ANY (t.source_keys)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO tag_links (tag_id, target, listing_id, origin)
SELECT DISTINCT t.id, 'listing'::tag_target, l.id, 'derived'::tag_link_origin
FROM listings l, jsonb_array_elements_text(CASE WHEN jsonb_typeof(l.details -> 'specialties') = 'array' THEN l.details -> 'specialties' ELSE '[]'::jsonb END) AS k
JOIN tags t ON ('career.specialty:' || k) = ANY (t.source_keys)
WHERE l.rubric = 'career'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO tag_links (tag_id, target, course_id, origin)
SELECT t.id, 'course'::tag_target, c.id, 'derived'::tag_link_origin
FROM academy_courses c JOIN tags t ON ('academy.theme:' || c.theme) = ANY (t.source_keys)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- 4. Les colonnes texte des articles et de la galerie gardent les slugs (filtres et articles liés existants)
UPDATE media_article_meta a SET tags = COALESCE((
  SELECT array_agg(DISTINCT t.slug ORDER BY t.slug) FROM tag_links l JOIN tags t ON t.id = l.tag_id WHERE l.page_id = a.page_id), '{}')
WHERE cardinality(a.tags) > 0;
--> statement-breakpoint
UPDATE inspirations i SET tags = COALESCE((
  SELECT array_agg(DISTINCT t.slug ORDER BY t.slug) FROM tag_links l JOIN tags t ON t.id = l.tag_id WHERE l.inspiration_id = i.id), '{}')
WHERE cardinality(i.tags) > 0;
