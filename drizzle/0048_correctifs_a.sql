-- CORRECTIFS-A (vérification A→Z du 19/12/2026), données seulement (aucun changement de schéma).
-- parcours-03 : programmes de formation saisis en HTML par les anciens seeds de démonstration → texte brut en
-- paragraphes (le site et le formulaire de l'organisme travaillent en texte). Seules les descriptions qui commencent
-- par une balise <p> sont touchées.
UPDATE "academy_courses"
SET "description" = btrim(regexp_replace(regexp_replace(regexp_replace(replace(replace("description", '&amp;', '&'), '&nbsp;', ' '), '</p>\s*', E'\n\n', 'gi'), '<br\s*/?>', E'\n', 'gi'), '<[^>]+>', '', 'g'), E' \n')
WHERE "description" ~* '^\s*<p[ >]';
--> statement-breakpoint
-- admin-11 : lignes « En file » du journal des e-mails vers des comptes d'exemple (jamais envoyées : aucune boîte réelle).
DELETE FROM "email_deliveries" d
WHERE d."status" = 'queued' AND EXISTS (SELECT 1 FROM unnest(d."recipients") r WHERE lower(r) LIKE '%@exemple.wisal.ma');
