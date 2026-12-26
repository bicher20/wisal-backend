-- Données synthétiques des mesures de performance (lot PERF) : volumes et raisons dans README.md. Lancé par remplir.mjs.
-- Tout est inventé : noms de famille fabriqués, adresses en « .test » (domaine réservé, RFC 2606), aucune donnée réelle.
-- Reproductible : chaque valeur vient d'un hachage du numéro de ligne et d'un numéro de tirage, jamais de random(). Seules les dates
-- suivent le jour du remplissage (une annonce en ligne doit l'être encore). `mesures.echelle` : 1 = volumes complets.
-- Une seule transaction : une erreur ne laisse rien.

DO $$ BEGIN
  IF current_database() !~ 'mesures' THEN RAISE EXCEPTION 'Base refusée : % (son nom doit contenir « mesures »)', current_database(); END IF;
  IF EXISTS (SELECT 1 FROM users) OR EXISTS (SELECT 1 FROM listings) THEN RAISE EXCEPTION 'Base refusée : elle contient déjà des comptes ou des annonces'; END IF;
END $$;

-- ---------------------------------------------------------------- Outils
CREATE FUNCTION pg_temp.h(i bigint, tirage bigint, n bigint) RETURNS int LANGUAGE sql IMMUTABLE AS
  $$ SELECT ((hashint8extended(i, tirage) & 9223372036854775807) % n)::int $$;
CREATE FUNCTION pg_temp.pick(a text[], i bigint, tirage bigint) RETURNS text LANGUAGE sql IMMUTABLE AS
  $$ SELECT a[1 + ((hashint8extended(i, tirage) & 9223372036854775807) % cardinality(a))::int] $$;
CREATE FUNCTION pg_temp.id(genre text, i bigint) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  -- Forme d’un UUID de version 4 : l’API refuse les autres
  $$ SELECT overlay(overlay(md5('wisal-mesures:' || genre || ':' || i) PLACING '4' FROM 13) PLACING 'a' FROM 17)::uuid $$;
CREATE FUNCTION pg_temp.vol(n int) RETURNS int LANGUAGE sql STABLE AS
  $$ SELECT greatest(20, ceil(n * current_setting('mesures.echelle')::numeric))::int $$;
CREATE FUNCTION pg_temp.jour() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT date_trunc('day', now()) $$;

CREATE TEMP TABLE v ON COMMIT DROP AS SELECT
  pg_temp.vol(20000) AS comptes, pg_temp.vol(6000) AS structures, pg_temp.vol(50000) AS annonces, pg_temp.vol(30000) AS demandes,
  pg_temp.vol(14000) AS fournitures, pg_temp.vol(6000) AS equipements, pg_temp.vol(110000) AS emails, pg_temp.vol(30000) AS outbox,
  pg_temp.vol(40000) AS journal, pg_temp.vol(40000) AS notifications, pg_temp.vol(8000) AS avis, pg_temp.vol(5000) AS commandes, pg_temp.vol(300) AS articles;

-- ---------------------------------------------------------------- Lieux : 10 villes, 8 quartiers chacune, carrés de 2,5 km de côté environ
CREATE TEMP TABLE quartiers ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY c.rang, q.ord)::int AS n, c.ville, c.poids, q.nom, q.ord::int AS ord,
       c.lat + (((q.ord - 1) / 4) - 0.5) * 0.024 AS lat, c.lng + (((q.ord - 1) % 4) - 1.5) * 0.026 AS lng
FROM (VALUES
  (1, 'Casablanca', 33.573, -7.605, 34, ARRAY['Maârif','Gauthier','Anfa','Bourgogne','Racine','Hay Hassani','Sidi Maârouf','Aïn Sebaâ']),
  (2, 'Rabat', 33.990, -6.850, 14, ARRAY['Agdal','Hay Riad','Hassan','Souissi','Océan','Les Orangers','Akkari','Yacoub El Mansour']),
  (3, 'Marrakech', 31.634, -8.010, 12, ARRAY['Guéliz','Hivernage','Médina','Targa','Daoudiate','Massira','Semlalia','Sidi Ghanem']),
  (4, 'Tanger', 35.770, -5.820, 10, ARRAY['Centre-ville','Malabata','Iberia','Marshan','Boukhalef','Mesnana','Val Fleuri','Moujahidine']),
  (5, 'Fès', 34.030, -5.010, 8, ARRAY['Ville nouvelle','Route d’Imouzzer','Narjiss','Saada','Zouagha','Médina','Atlas','Champ de course']),
  (6, 'Agadir', 30.420, -9.580, 7, ARRAY['Talborjt','Founty','Hay Mohammadi','Dakhla','Charaf','Les Amicales','Salam','Tikiouine']),
  (7, 'Meknès', 33.890, -5.550, 5, ARRAY['Hamria','Plaisance','Marjane','Bassatine','Zitoune','Sidi Bouzekri','Toulal','Médina']),
  (8, 'Oujda', 34.680, -1.910, 4, ARRAY['Centre-ville','Hay Al Qods','Lazaret','Village Toba','Andalous','Hay Salam','Angad','Médina']),
  (9, 'Kénitra', 34.260, -6.580, 3, ARRAY['Centre-ville','Mimosas','Bir Rami','Val Fleuri','Maghreb Arabi','La Cigogne','Ouled Oujih','Ismaïlia']),
  (10, 'Tétouan', 35.570, -5.370, 3, ARRAY['Centre-ville','Wilaya','Touabel','Mhannech','Boujarah','Saniat Rmel','Touta','Médina'])
) AS c(rang, ville, lat, lng, poids, noms), unnest(c.noms) WITH ORDINALITY AS q(nom, ord);

INSERT INTO neighborhoods (id, city, slug, name_fr, geom, source)
SELECT pg_temp.id('quartier', n), ville, 'quartier-' || ord, nom, ST_Multi(ST_MakeEnvelope(lng - 0.013, lat - 0.012, lng + 0.013, lat + 0.012, 4326)), 'manuel' FROM quartiers;

-- Un tirage dans `lieux` (k de 0 à nb - 1) suit le poids des villes
CREATE TEMP TABLE lieux ON COMMIT DROP AS
SELECT (row_number() OVER (ORDER BY q.n, g) - 1)::int AS k, q.* FROM quartiers q, generate_series(1, q.poids) g;
CREATE UNIQUE INDEX ON lieux (k);
ANALYZE lieux;
CREATE TEMP TABLE nb ON COMMIT DROP AS SELECT count(*)::int AS lieux FROM lieux;

-- ---------------------------------------------------------------- Comptes et structures (les premiers comptes ont une structure)
CREATE TEMP TABLE mots ON COMMIT DROP AS SELECT
  ARRAY['Salma','Yassine','Imane','Karim','Nadia','Omar','Leïla','Hamza','Zineb','Rachid','Aïcha','Samir','Houda','Mehdi','Kenza','Tarik'] AS prenoms,
  ARRAY['Benzarfil','Talmouqi','El Fardissi','Cherqabi','Zemrouni-Test','Bouchfalaq','Ait Lomri','Kandilofi','Messardane','Oulhabib-Test','Tazroubi','Hajjamouri','Lazgouni','Sefraqui','Berkhassi','Daoudaris','Iznatari','Moulzadi','Rguibane','Fassimoun'] AS noms;

INSERT INTO users (id, email, password_hash, first_name, last_name, phone, kind, account_type, status, email_verified_at, referral_code, terms_accepted_at, terms_version, created_at, updated_at)
SELECT pg_temp.id('compte', i), 'compte.' || i || '@mesures.wisal.test', 'aucun-mot-de-passe', pg_temp.pick(m.prenoms, i, 1), pg_temp.pick(m.noms, i, 2), '+21260' || lpad((i % 10000000)::text, 7, '0'), 'customer',
  (CASE WHEN i <= v.structures THEN pg_temp.pick(ARRAY['practitioner','practitioner','practitioner','practitioner','practitioner','practitioner','agency','supplier','lab','training_org'], i, 3)
        ELSE pg_temp.pick(ARRAY['practitioner','practitioner','practitioner','candidate','candidate','candidate','student','student','owner','buyer'], i, 3) END)::account_type,
  (CASE WHEN pg_temp.h(i, 4, 100) < 95 THEN 'active' ELSE 'pending_email' END)::user_status, t.cree, 'MES' || lpad(i::text, 9, '0'), t.cree, 'conditions:v1', t.cree, t.cree
FROM v, mots m, generate_series(1, v.comptes) i, LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 5, 700 * 1440)) AS cree) t;

INSERT INTO organizations (id, type, name, city, verification_status, created_at, updated_at)
SELECT pg_temp.id('structure', i), (CASE u.account_type WHEN 'practitioner' THEN 'cabinet' ELSE u.account_type::text END)::organization_type,
  (CASE u.account_type WHEN 'practitioner' THEN 'Cabinet ' WHEN 'agency' THEN 'Agence ' WHEN 'supplier' THEN 'Fournitures ' WHEN 'lab' THEN 'Laboratoire ' ELSE 'Institut ' END) || u.last_name || ' ' || i,
  l.ville, (CASE WHEN pg_temp.h(i, 7, 100) < 70 THEN 'approved' WHEN pg_temp.h(i, 7, 100) < 97 THEN 'pending' ELSE 'rejected' END)::verification_status, u.created_at, u.created_at
FROM v CROSS JOIN nb CROSS JOIN generate_series(1, v.structures) i JOIN users u ON u.id = pg_temp.id('compte', i) JOIN lieux l ON l.k = pg_temp.h(i, 6, nb.lieux);
INSERT INTO memberships (user_id, organization_id, role) SELECT pg_temp.id('compte', i), pg_temp.id('structure', i), 'owner' FROM v, generate_series(1, v.structures) i;

-- Six commerciaux fictifs, à tour de rôle sur chaque rubrique : l'envoi d'une demande passe par l'attribution, comme en vrai
INSERT INTO users (id, email, password_hash, first_name, last_name, phone, kind, account_type, status, email_verified_at, referral_code)
SELECT pg_temp.id('commercial', i), 'commercial.' || i || '@mesures.wisal.test', 'aucun-mot-de-passe', pg_temp.pick(m.prenoms, i, 8), 'Équipe-Test ' || i, '+21260' || lpad(i::text, 7, '9'), 'staff', 'practitioner', 'active', now(), 'MESCOM' || i
FROM mots m, generate_series(1, 6) i;
INSERT INTO staff_grants (user_id, relation) SELECT pg_temp.id('commercial', i), 'sales' FROM generate_series(1, 6) i;
INSERT INTO lead_routing_rules (rubric, assignee_ids) SELECT r, ARRAY(SELECT pg_temp.id('commercial', i) FROM generate_series(1, 6) i) FROM unnest(enum_range(NULL::rubric)) r;

-- ---------------------------------------------------------------- Annonces : 56 % immobilier, 32 % emploi, 12 % cession ; 70 % en ligne
CREATE TEMP TABLE phrases ON COMMIT DROP AS SELECT ARRAY[
  'Situé au premier étage d’un immeuble récent avec ascenseur et gardien.', 'Les arrivées d’eau et les évacuations sont déjà en place dans chaque salle.',
  'La salle d’attente est lumineuse et donne sur une rue calme.', 'Une salle de stérilisation séparée respecte la marche en avant.',
  'Le quartier compte plusieurs écoles, une pharmacie et un laboratoire d’analyses.', 'Le stationnement est facile et le tramway passe à deux minutes.',
  'Patientèle fidèle, agenda rempli sur six semaines.', 'Le matériel est entretenu chaque année par un technicien agréé.',
  'La radiologie panoramique a été changée il y a deux ans.', 'Climatisation réversible et faux plafond dans toutes les pièces.',
  'Équipe stable de trois personnes, formée aux protocoles d’hygiène.', 'Accès pour personnes à mobilité réduite dès l’entrée.',
  'Le compteur électrique supporte un compresseur et une aspiration centralisée.', 'Une visite est possible en semaine sur rendez-vous.',
  'Le bail professionnel est renouvelable, sans travaux à prévoir.', 'Logiciel de gestion et dossiers patients informatisés.',
  'Façade visible depuis le boulevard, enseigne autorisée.', 'Deux fauteuils installés, un troisième est prévu au plan.',
  'Convient à un orthodontiste, un implantologue ou un cabinet de groupe.', 'Horaires aménageables et formation continue prise en charge.',
  'Accompagnement proposé pendant les premiers mois.', 'Charges de copropriété modérées, eau comprise.',
  'Le local technique abrite déjà le compresseur et la pompe d’aspiration.', 'Isolation phonique entre les salles de soins.'] AS p;

INSERT INTO listings (id, rubric, transaction, category, status, title, slug, description, city, district, lat, lng, location_source, price, price_unit, surface_m2, details, owner_id, organization_id, contact_mode, published_at, expires_at, views_count, contacts_count, created_at, updated_at)
SELECT pg_temp.id('annonce', i), r.rubrique::rubric, x.type, x.categorie, s.statut::listing_status, x.titre, r.rubrique || '-' || lower(regexp_replace(wisal_unaccent(l.ville), '[^a-zA-Z]', '', 'g')) || '-' || i,
  (SELECT string_agg(f.p[1 + pg_temp.h(i, 100 + g, cardinality(f.p))], ' ' ORDER BY g) FROM phrases f, generate_series(1, 5 + pg_temp.h(i, 20, 8)) g),
  l.ville, l.nom, p.lat, p.lng, 'pin_confirmed', x.prix, x.unite, x.surface, x.details,
  pg_temp.id('compte', o.n), CASE WHEN o.n <= v.structures THEN pg_temp.id('structure', o.n) END, 'wisal',
  CASE WHEN s.statut IN ('published', 'expired', 'archived') THEN d.debut END, CASE WHEN s.statut IN ('published', 'expired', 'archived') THEN d.debut + interval '60 days' END,
  pg_temp.h(i, 21, 900), pg_temp.h(i, 22, 25), d.debut - interval '1 day', d.debut
FROM v CROSS JOIN nb CROSS JOIN generate_series(1, v.annonces) i
CROSS JOIN LATERAL (SELECT CASE WHEN pg_temp.h(i, 10, 100) < 56 THEN 'immo' WHEN pg_temp.h(i, 10, 100) < 88 THEN 'career' ELSE 'transfer' END AS rubrique) r
CROSS JOIN LATERAL (SELECT CASE WHEN h < 70 THEN 'published' WHEN h < 82 THEN 'expired' WHEN h < 88 THEN 'archived' WHEN h < 94 THEN 'draft' WHEN h < 97 THEN 'rejected' ELSE 'pending_review' END AS statut FROM pg_temp.h(i, 11, 100) h) s
CROSS JOIN LATERAL (SELECT pg_temp.jour() - CASE WHEN s.statut = 'published' THEN make_interval(mins => pg_temp.h(i, 12, 58 * 1440)) ELSE interval '61 days' + make_interval(mins => pg_temp.h(i, 12, 600 * 1440)) END AS debut) d
-- Une annonce sur trois vient des 2 % de comptes les plus actifs (agences)
CROSS JOIN LATERAL (SELECT 1 + CASE WHEN pg_temp.h(i, 13, 3) = 0 THEN pg_temp.h(i, 14, greatest(1, v.structures / 50)) ELSE pg_temp.h(i, 14, v.comptes) END AS n) o
JOIN lieux l ON l.k = pg_temp.h(i, 15, nb.lieux)
CROSS JOIN LATERAL (SELECT CASE WHEN r.rubrique = 'immo' AND pg_temp.h(i, 16, 100) < 95 THEN l.lat + (pg_temp.h(i, 17, 2000) - 1000) * 0.0000115 END AS lat,
                           CASE WHEN r.rubrique = 'immo' AND pg_temp.h(i, 16, 100) < 95 THEN l.lng + (pg_temp.h(i, 18, 2000) - 1000) * 0.0000125 END AS lng) p
CROSS JOIN LATERAL (SELECT 30 + pg_temp.h(i, 23, 270) AS surface, pg_temp.pick(ARRAY['rent','rent','rent','sale','lease_transfer','part_time'], i, 24) AS location) base
CROSS JOIN LATERAL (
  SELECT base.location AS type, c.code AS categorie, base.surface,
    c.nom || ' de ' || base.surface || ' m² ' || CASE base.location WHEN 'sale' THEN 'à vendre' WHEN 'rent' THEN 'à louer' WHEN 'part_time' THEN 'à temps partiel' ELSE '— droit au bail' END || ', ' || l.nom AS titre,
    CASE WHEN pg_temp.h(i, 25, 100) < 90 THEN CASE WHEN base.location IN ('sale', 'lease_transfer') THEN base.surface * (9000 + pg_temp.h(i, 26, 14000))::bigint ELSE base.surface * (70 + pg_temp.h(i, 26, 130))::bigint END END AS prix,
    CASE WHEN base.location IN ('sale', 'lease_transfer') THEN 'total' ELSE 'month' END AS unite,
    jsonb_build_object('floor', pg_temp.h(i, 27, 8), 'elevator', pg_temp.h(i, 28, 2) = 0, 'parking', pg_temp.h(i, 29, 3) = 0, 'waterAndDrainage', true, 'roomsPossible', 1 + pg_temp.h(i, 30, 5), 'dentalSuitable', true) AS details
  FROM (VALUES (0, 'bare_premises', 'Local nu'), (1, 'medical_floor', 'Plateau médical'), (2, 'equipped_cabinet', 'Cabinet dentaire équipé'), (3, 'medical_center_unit', 'Local en centre médical'), (4, 'professional_apartment', 'Appartement professionnel'), (5, 'villa', 'Villa à usage professionnel')) c(k, code, nom)
  WHERE r.rubrique = 'immo' AND c.k = pg_temp.h(i, 31, 6)
  UNION ALL
  SELECT t.code, c.code, NULL, c.nom || ' — ' || t.nom || ', ' || l.nom, c.base + pg_temp.h(i, 26, 60) * 100, 'month',
    jsonb_build_object('experienceLevel', pg_temp.pick(ARRAY['student','junior','experienced','senior'], i, 27), 'schedule', pg_temp.pick(ARRAY['full_time','full_time','part_time'], i, 28), 'salaryVisible', pg_temp.h(i, 29, 3) > 0, 'salaryPeriod', 'month', 'salaryMax', c.base + 6000)
  FROM (VALUES (0, 'dentist', 'Chirurgien-dentiste', 15000), (1, 'dental_assistant', 'Assistante dentaire', 4000), (2, 'dental_assistant', 'Assistante dentaire', 4000), (3, 'secretary', 'Secrétaire médicale', 4000), (4, 'prosthetist', 'Prothésiste dentaire', 6000), (5, 'orthodontist', 'Orthodontiste', 20000), (6, 'practice_manager', 'Responsable de cabinet', 8000)) c(k, code, nom, base),
       (VALUES (0, 'cdi', 'CDI'), (1, 'cdi', 'CDI'), (2, 'cdd', 'CDD'), (3, 'replacement', 'remplacement'), (4, 'collaboration', 'collaboration'), (5, 'internship', 'stage')) t(k, code, nom)
  WHERE r.rubrique = 'career' AND c.k = pg_temp.h(i, 31, 7) AND t.k = pg_temp.h(i, 32, 6)
  UNION ALL
  SELECT pg_temp.pick(ARRAY['full_sale','full_sale','progressive_sale','association','collaboration'], i, 32), c.code, base.surface, 'Cabinet ' || c.nom || ' à céder, ' || (1 + pg_temp.h(i, 28, 6)) || ' fauteuils, ' || l.nom, (300 + pg_temp.h(i, 26, 4000)) * 1000::bigint, 'total',
    jsonb_build_object('priceVisible', pg_temp.h(i, 27, 2) = 0, 'chairs', 1 + pg_temp.h(i, 28, 6), 'yearsActive', 2 + pg_temp.h(i, 29, 30), 'revenueRange', pg_temp.pick(ARRAY['lt_500k','500k_1m','1m_2m','2m_4m','gt_4m'], i, 30))
  FROM (VALUES (0, 'general', 'd’omnipratique'), (1, 'orthodontics', 'd’orthodontie'), (2, 'implantology', 'd’implantologie'), (3, 'pediatric', 'de pédodontie'), (4, 'multi', 'de groupe')) c(k, code, nom)
  WHERE r.rubrique = 'transfer' AND c.k = pg_temp.h(i, 31, 5)
) x;

-- Photos : 2 à 5 par annonce (sauf emploi), prises dans 40 clés communes
INSERT INTO listing_photos (id, listing_id, storage_key, width, height, position, variants)
SELECT pg_temp.id('photo' || g, i), pg_temp.id('annonce', i), 'mesures/photo-' || (1 + pg_temp.h(i * 7 + g, 40, 40)), 1600, 1067, g - 1, '{"widths":[480,960],"avif":true}'
FROM v, generate_series(1, v.annonces) i, LATERAL generate_series(1, 2 + pg_temp.h(i, 41, 4)) g WHERE pg_temp.h(i, 10, 100) < 56 OR pg_temp.h(i, 10, 100) >= 88;

INSERT INTO listing_promotions (listing_id, kind, priority, starts_at, ends_at)
SELECT id, (CASE WHEN n % 3 = 0 THEN 'editorial' ELSE 'sponsored' END)::promotion_kind, 1 + (n % 10)::int, now() - interval '3 days', now() + interval '20 days'
FROM (SELECT id, row_number() OVER (PARTITION BY rubric ORDER BY id) n FROM listings WHERE status = 'published') x WHERE n <= 20;

INSERT INTO tag_links (tag_id, target, listing_id)
SELECT DISTINCT ON (l.i, t.id) t.id, 'listing'::tag_target, pg_temp.id('annonce', l.i)
FROM v, generate_series(1, v.annonces) AS l(i), generate_series(1, 2) g, LATERAL (SELECT id, row_number() OVER (ORDER BY slug) - 1 AS k FROM tags WHERE facet IN ('specialty', 'skill') AND status = 'active') t
WHERE pg_temp.h(l.i, 10, 100) BETWEEN 56 AND 87 AND t.k = pg_temp.h(l.i, 42 + g, (SELECT count(*) FROM tags WHERE facet IN ('specialty', 'skill') AND status = 'active'));

-- ---------------------------------------------------------------- Catalogues : fournitures (variantes, prix, photos, avis) et équipement
INSERT INTO taxonomy_terms (id, scheme, code, slug, label_fr, sort_order)
SELECT pg_temp.id('rayon', n), 'supply.category', 'mesures_rayon_' || n, 'rayon-' || n, nom, n
FROM unnest(ARRAY['Gants et protection','Désinfection','Empreinte','Composites','Endodontie','Anesthésie','Usage unique','Prophylaxie']) WITH ORDINALITY x(nom, n);
INSERT INTO taxonomy_terms (id, scheme, parent_id, code, slug, label_fr, sort_order)
SELECT pg_temp.id('sous-rayon', (n - 1) * 5 + g), 'supply.category', pg_temp.id('rayon', n), 'mesures_sous_rayon_' || n || '_' || g, 'rayon-' || n || '-' || g, 'Gamme ' || n || '.' || g, g FROM generate_series(1, 8) n, generate_series(1, 5) g;

CREATE TEMP TABLE marques ON COMMIT DROP AS SELECT ARRAY['Dentexa','Orévia','Klinova','Stomatec','Zahnora','Medipralt','Ivorine','Lumadent','Protexa','Occlusia','Sterivia','Fluorelle'] AS m;
INSERT INTO supply_products (id, slug, name, brand, description, category_id, status, featured, created_at, updated_at)
SELECT pg_temp.id('fourniture', i), 'fourniture-' || i, pg_temp.pick(ARRAY['Gants nitrile','Masques chirurgicaux','Composite photopolymérisable','Alginate à prise rapide','Aiguilles stériles','Fraises diamantées','Limes endodontiques','Désinfectant de surface','Compresses stériles','Silicone d’empreinte','Pâte à polir','Canules d’aspiration'], i, 50) || ' ' || pg_temp.pick(m, i, 51) || ' réf. ' || i,
  pg_temp.pick(m, i, 51), '<p>Produit fictif des mesures. Conditionnement cabinet, conservation à température ambiante.</p>', pg_temp.id('sous-rayon', 1 + pg_temp.h(i, 52, 40)),
  (CASE WHEN pg_temp.h(i, 53, 100) < 88 THEN 'active' WHEN pg_temp.h(i, 53, 100) < 94 THEN 'draft' ELSE 'archived' END)::supply_product_status, pg_temp.h(i, 54, 50) = 0, t.cree, t.cree
FROM v, marques, generate_series(1, v.fournitures) i, LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 55, 500 * 1440)) AS cree) t;
INSERT INTO supply_variants (id, product_id, sku, label, price_cents, stock, position)
SELECT pg_temp.id('variante' || g, i), pg_temp.id('fourniture', i), 'MES-' || lpad(i::text, 6, '0') || '-' || g, 'Boîte de ' || (g * 50), 2500 + pg_temp.h(i, 56, 60000) + g * 500, CASE WHEN pg_temp.h(i * 5 + g, 57, 10) = 0 THEN 0 ELSE 10 + pg_temp.h(i, 58, 400) END, g - 1
FROM v, generate_series(1, v.fournitures) i, LATERAL generate_series(1, 1 + pg_temp.h(i, 59, 3)) g;
INSERT INTO supply_price_tiers (variant_id, min_qty, unit_price_cents) SELECT id, 10, greatest(1, price_cents * 9 / 10) FROM supply_variants WHERE position = 0 AND hashtext(sku) % 3 = 0;
INSERT INTO supply_product_images (id, product_id, storage_key, width, height, position)
SELECT pg_temp.id('image' || g, i), pg_temp.id('fourniture', i), 'mesures/photo-' || (1 + pg_temp.h(i + g, 60, 40)), 1200, 1200, g - 1 FROM v, generate_series(1, v.fournitures) i, LATERAL generate_series(1, 1 + pg_temp.h(i, 61, 3)) g;
INSERT INTO supply_reviews (id, product_id, user_id, rating, comment)
SELECT DISTINCT ON (p, u) pg_temp.id('avis', i), pg_temp.id('fourniture', p), pg_temp.id('compte', u), 3 + pg_temp.h(i, 64, 3), 'Conforme à la description, livraison rapide.'
FROM v, generate_series(1, v.avis) i, LATERAL (SELECT 1 + pg_temp.h(i, 62, v.fournitures) AS p, 1 + pg_temp.h(i, 63, v.comptes) AS u) t ORDER BY p, u, i;
INSERT INTO supply_flash_sales (id, name, discount_percent, starts_at, ends_at) VALUES (pg_temp.id('flash', 1), 'Vente flash des mesures', 15, now() - interval '1 day', now() + interval '20 days');
INSERT INTO supply_flash_sale_products (flash_sale_id, product_id) SELECT pg_temp.id('flash', 1), p.id FROM supply_products p WHERE p.status = 'active' ORDER BY p.id LIMIT 60;
INSERT INTO supply_shipping_cities (city, fee_cents) SELECT DISTINCT ville, 3000 FROM quartiers;
INSERT INTO tag_links (tag_id, target, product_id)
SELECT t.id, 'product'::tag_target, pg_temp.id('fourniture', i) FROM v CROSS JOIN generate_series(1, v.fournitures) i
JOIN (SELECT id, row_number() OVER (ORDER BY slug) - 1 AS k FROM tags WHERE facet = 'clinical_use' AND status = 'active') t ON t.k = pg_temp.h(i, 65, (SELECT count(*) FROM tags WHERE facet = 'clinical_use' AND status = 'active'));

INSERT INTO supply_orders (id, code, user_id, first_name, last_name, email, phone, address, city, subtotal_cents, shipping_cents, total_cents, payment_method, status, seller_name, created_at, updated_at)
SELECT pg_temp.id('commande', i), 'MES-' || lpad(i::text, 8, '0'), u.id, u.first_name, u.last_name, u.email, u.phone, 'Adresse fictive ' || i, 'Casablanca', m.montant, 3000, m.montant + 3000, 'cod',
  pg_temp.pick(ARRAY['pending','confirmed','shipped','delivered','delivered','delivered','cancelled'], i, 66)::supply_order_status, 'Wisal', t.cree, t.cree
FROM v CROSS JOIN generate_series(1, v.commandes) i JOIN users u ON u.id = pg_temp.id('compte', 1 + pg_temp.h(i, 67, v.comptes)), LATERAL (SELECT 5000 + pg_temp.h(i, 68, 200000) AS montant) m, LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 69, 500 * 1440)) AS cree) t;

INSERT INTO products (id, sku, category_id, slug, name, brand, model, description, specs, condition, warranty_months, price_mode, base_price, status, seller_type, seller_id, featured, created_at, updated_at)
SELECT pg_temp.id('equipement', i), 'EQ-' || lpad(i::text, 6, '0'), c.id, 'equipement-' || i, c.label_fr || ' ' || pg_temp.pick(m, i, 71) || ' ' || (100 + i), pg_temp.pick(m, i, 71), 'M' || (100 + pg_temp.h(i, 72, 900)),
  (SELECT string_agg(f.p[1 + pg_temp.h(i, 200 + g, cardinality(f.p))], ' ' ORDER BY g) FROM phrases f, generate_series(1, 6) g),
  jsonb_build_object('Puissance', (300 + pg_temp.h(i, 73, 2000)) || ' W', 'Poids', (5 + pg_temp.h(i, 74, 200)) || ' kg', 'Tension', '230 V'),
  (CASE WHEN pg_temp.h(i, 75, 100) < 75 THEN 'new' WHEN pg_temp.h(i, 75, 100) < 85 THEN 'demo' ELSE 'used' END)::product_condition, 24, pg_temp.pick(ARRAY['shown','shown','from','quote'], i, 76)::price_mode, 2000 + pg_temp.h(i, 77, 300000),
  (CASE WHEN pg_temp.h(i, 78, 100) < 90 THEN 'published' WHEN pg_temp.h(i, 78, 100) < 93 THEN 'pending_review' ELSE 'archived' END)::product_status,
  (CASE WHEN pg_temp.h(i, 75, 100) >= 85 THEN 'practitioner' ELSE 'wisal' END)::seller_type, CASE WHEN pg_temp.h(i, 75, 100) >= 85 THEN pg_temp.id('compte', 1 + pg_temp.h(i, 79, v.comptes)) END, pg_temp.h(i, 80, 60) = 0, t.cree, t.cree
FROM v CROSS JOIN marques CROSS JOIN generate_series(1, v.equipements) i
JOIN (SELECT id, label_fr, row_number() OVER (ORDER BY code) - 1 AS k FROM taxonomy_terms WHERE scheme = 'equip.category' AND status = 'active') c ON c.k = pg_temp.h(i, 70, (SELECT count(*) FROM taxonomy_terms WHERE scheme = 'equip.category' AND status = 'active')),
LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 81, 500 * 1440)) AS cree) t;
INSERT INTO product_photos (id, product_id, storage_key, width, height, position)
SELECT pg_temp.id('photo-equipement' || g, i), pg_temp.id('equipement', i), 'mesures/photo-' || (1 + pg_temp.h(i + g, 82, 40)), 1200, 900, g - 1 FROM v, generate_series(1, v.equipements) i, generate_series(1, 2) g;

-- ---------------------------------------------------------------- Demandes et historique : deux ans, de plus en plus nombreuses
INSERT INTO leads (id, reference, rubric, type, requester_id, guest_name, guest_email, guest_phone, subject_type, subject_id, city, message, data, stage_id, lost_reason_id, assignee_id, source, sla_due_at, first_contact_at, closed_at, created_at, updated_at)
SELECT pg_temp.id('demande', i), 'WSL-MES-' || lpad(i::text, 7, '0'), r.rubrique::rubric, r.type,
  CASE WHEN g.compte THEN pg_temp.id('compte', 1 + pg_temp.h(i, 91, v.comptes)) END, CASE WHEN NOT g.compte THEN pg_temp.pick(m.prenoms, i, 92) || ' ' || pg_temp.pick(m.noms, i, 93) END,
  CASE WHEN NOT g.compte THEN 'visiteur.' || i || '@mesures.wisal.test' END, CASE WHEN NOT g.compte THEN '+21260' || lpad((i % 10000000)::text, 7, '0') END,
  CASE WHEN r.type = 'contact_annonce' THEN 'listing' END, CASE WHEN r.type = 'contact_annonce' THEN pg_temp.id('annonce', 1 + pg_temp.h(i, 94, v.annonces))::text END,
  l.ville, 'Bonjour, je souhaite recevoir plus d’informations et convenir d’un rendez-vous. Message fictif ' || i || '.', jsonb_build_object('listingTitle', 'Annonce fictive ' || i),
  e.id, CASE WHEN e.key = 'lost' THEN (SELECT id FROM lead_lost_reasons ORDER BY key OFFSET pg_temp.h(i, 95, 7) LIMIT 1) END, CASE WHEN pg_temp.h(i, 96, 100) < 92 THEN pg_temp.id('commercial', 1 + pg_temp.h(i, 97, 6)) END,
  CASE WHEN pg_temp.h(i, 98, 2) = 0 THEN '{}'::jsonb ELSE jsonb_build_object('utmSource', pg_temp.pick(ARRAY['google','facebook','instagram','newsletter'], i, 99)) END,
  t.cree + interval '4 hours', CASE WHEN e.key <> 'new' THEN t.contact END, CASE WHEN e.kind <> 'open' THEN t.contact + make_interval(hours => 1 + pg_temp.h(i, 85, 400)) END, t.cree, t.contact
FROM v CROSS JOIN nb CROSS JOIN mots m CROSS JOIN generate_series(1, v.demandes) i
CROSS JOIN LATERAL (SELECT pg_temp.h(i, 84, 100) < 65 AS compte) g
CROSS JOIN LATERAL (SELECT x[1] AS rubrique, x[2] AS type FROM (SELECT string_to_array(pg_temp.pick(ARRAY['immo:contact_annonce','immo:contact_annonce','immo:contact_annonce','transfer:contact_annonce','finance:demande_financement','equip:devis','equip:devis','supply:commande','design:projet','academy:inscription'], i, 83), ':') AS x) y) r
CROSS JOIN LATERAL (SELECT cree, cree + make_interval(mins => 5 + pg_temp.h(i, 87, 36 * 60)) AS contact FROM (SELECT pg_temp.jour() - make_interval(mins => (700 * 1440 * power(pg_temp.h(i, 86, 100000) / 100000.0, 2))::int) AS cree) c) t
JOIN lead_stages e ON e.key = CASE WHEN t.cree > pg_temp.jour() - interval '3 days' THEN 'new' ELSE pg_temp.pick(ARRAY['contacted','contacted','qualified','transferred','offer','won','won','won','lost','lost','lost','lost'], i, 88) END
JOIN lieux l ON l.k = pg_temp.h(i, 89, nb.lieux);

INSERT INTO lead_events (lead_id, type, actor_id, created_at) SELECT id, 'created', requester_id, created_at FROM leads;
INSERT INTO lead_events (lead_id, type, meta, created_at) SELECT id, 'assigned', jsonb_build_object('assigneeId', assignee_id, 'auto', true), created_at FROM leads WHERE assignee_id IS NOT NULL;
INSERT INTO lead_events (lead_id, type, actor_id, body, created_at)
SELECT id, (ARRAY['call','email','whatsapp'])[1 + abs(hashtext(reference)) % 3]::lead_event_type, coalesce(assignee_id, pg_temp.id('commercial', 1)), 'Échange fictif.', first_contact_at FROM leads WHERE first_contact_at IS NOT NULL;

-- ---------------------------------------------------------------- E-mails, outbox, notifications, journal : tables qui grossissent sans arrêt
INSERT INTO email_deliveries (id, template, recipients, subject, status, attempts, max_attempts, priority, audience, sent_at, last_attempt_at, payload, created_at, updated_at)
SELECT pg_temp.id('email', i), pg_temp.pick(ARRAY['lead_received','lead_alert','otp','listing_approved','order_confirmed','search_alert'], i, 110), ARRAY['compte.' || (1 + pg_temp.h(i, 111, v.comptes)) || '@mesures.wisal.test'], 'Message fictif ' || i,
  (CASE WHEN h < 90 THEN 'delivered' WHEN h < 97 THEN 'sent' WHEN h < 99 THEN 'bounced' ELSE 'failed' END)::email_delivery_status, 1, 5, 'business', CASE WHEN pg_temp.h(i, 113, 4) = 0 THEN 'team' ELSE 'user' END, t.cree, t.cree,
  -- Contenu gardé 30 jours, comme en vrai (environ 6 Ko de HTML)
  CASE WHEN t.cree > now() - interval '30 days' THEN jsonb_build_object('subject', 'Message fictif ' || i, 'text', 'Texte fictif', 'html', (SELECT string_agg('<p>' || md5((i * 100 + g)::text) || ' contenu fictif</p>', '') FROM generate_series(1, 110) g)) END, t.cree, t.cree
FROM v, generate_series(1, v.emails) i, LATERAL (SELECT pg_temp.h(i, 112, 100) AS h, pg_temp.jour() - make_interval(mins => pg_temp.h(i, 114, 365 * 1440)) AS cree) t;
INSERT INTO outbox (topic, payload, status, attempts, available_at, created_at, processed_at)
SELECT 'authz.tuples', jsonb_build_object('writes', jsonb_build_array(jsonb_build_object('user', 'user:' || pg_temp.id('compte', i), 'relation', 'owner', 'object', 'listing:' || pg_temp.id('annonce', i)))), 'done', 1, t.cree, t.cree, t.cree
FROM v, generate_series(1, v.outbox) i, LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 115, 200 * 1440)) AS cree) t;
INSERT INTO notifications (user_id, type, title, read_at, created_at)
SELECT pg_temp.id('compte', 1 + pg_temp.h(i, 116, v.comptes)), 'lead.received', 'Demande fictive reçue', CASE WHEN pg_temp.h(i, 117, 3) > 0 THEN t.cree END, t.cree FROM v, generate_series(1, v.notifications) i, LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 118, 365 * 1440)) AS cree) t;
INSERT INTO audit_logs (actor_id, action, target_type, target_id, created_at)
SELECT pg_temp.id('commercial', 1 + pg_temp.h(i, 119, 6)), pg_temp.pick(ARRAY['listing.approved','lead.stage_changed','listing.rejected','settings.updated'], i, 120), 'listing', pg_temp.id('annonce', 1 + pg_temp.h(i, 121, v.annonces))::text, pg_temp.jour() - make_interval(mins => pg_temp.h(i, 122, 365 * 1440)) FROM v, generate_series(1, v.journal) i;

INSERT INTO cms_pages (type, slug, title, excerpt, blocks, status, published_at, created_at, updated_at)
SELECT 'article', 'article-fictif-' || i, pg_temp.pick(ARRAY['Choisir son autoclave','Ouvrir un cabinet','Réussir une empreinte numérique','Recruter une assistante','Financer son matériel'], i, 130) || ' : article fictif ' || i, 'Résumé fictif de l’article.',
  jsonb_build_array(jsonb_build_object('type', 'rich_text', 'html', (SELECT string_agg('<p>' || f.p[1 + pg_temp.h(i, 300 + g, cardinality(f.p))] || '</p>', '') FROM phrases f, generate_series(1, 25) g))), 'published', t.cree, t.cree, t.cree
FROM v, generate_series(1, v.articles) i, LATERAL (SELECT pg_temp.jour() - make_interval(mins => pg_temp.h(i, 131, 500 * 1440)) AS cree) t;
