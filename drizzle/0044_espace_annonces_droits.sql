-- Suppression définitive depuis l'espace (19/12/2026) : droits OpenFGA des objets existants.
-- Reventes de praticiens : le vendeur devient « owner » du produit ; formations d'organismes : l'organisme.
-- Les annonces (listings) ont déjà leur relation « owner ». Un message d'outbox par objet (OpenFGA limite la taille
-- d'une écriture) ; écriture idempotente (doublons ignorés par le worker).
INSERT INTO "outbox" ("topic", "payload")
SELECT 'authz.tuples', jsonb_build_object(
  'writes', jsonb_build_array(jsonb_build_object('user', 'user:' || p."seller_id", 'relation', 'owner', 'object', 'product:' || p."id")),
  'deletes', '[]'::jsonb)
FROM "products" p
WHERE p."seller_type" = 'practitioner' AND p."seller_id" IS NOT NULL;
--> statement-breakpoint
INSERT INTO "outbox" ("topic", "payload")
SELECT 'authz.tuples', jsonb_build_object(
  'writes', jsonb_build_array(jsonb_build_object('user', 'organization:' || c."organization_id", 'relation', 'organization', 'object', 'course:' || c."id")),
  'deletes', '[]'::jsonb)
FROM "academy_courses" c
WHERE c."organization_id" IS NOT NULL;
