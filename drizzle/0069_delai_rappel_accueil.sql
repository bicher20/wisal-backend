-- Délai de rappel et accord nommé dans les pages (27/12/2026) : « sous 2 heures ouvrées », écrit dans les blocs livrés de l'accueil et du financement,
-- devient {rappel} : l'API y met le délai et les horaires du réglage `leads.responseHours`. La page Financement ne dit plus que le dossier part aux
-- partenaires sans accord. Phrase par phrase : une phrase réécrite par l'équipe, ou une page avec un brouillon en cours, ne change pas.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
WITH "changees" AS (
  UPDATE "cms_pages" SET "blocks" = replace(replace(replace(replace("blocks"::text,
    $wisal$"Sous 2 heures ouvrées. C’est gratuit pour les praticiens."$wisal$, $wisal$"Nous vous rappelons {rappel}. C’est gratuit pour les praticiens."$wisal$),
    $wisal$"Sous 2 heures ouvrées, il vérifie le dossier et le présente aux partenaires financiers adaptés."$wisal$, $wisal$"Il vous appelle {rappel} et vérifie le dossier avec vous. Rien ne part à un partenaire financier sans votre accord."$wisal$),
    $wisal$"Crédit ou leasing pour un local, une reprise, de l’équipement ou des travaux : simulez, déposez votre dossier, un conseiller Wisal le présente aux partenaires adaptés."$wisal$, $wisal$"Crédit ou leasing pour un local, une reprise, de l’équipement ou des travaux : simulez, déposez votre dossier. Un conseiller Wisal l’étudie avec vous et ne le présente qu’aux partenaires que vous acceptez."$wisal$),
    $wisal$"Réponse sous 2 h ouvrées"$wisal$, $wisal$"Réponse {rappel_court}"$wisal$)::jsonb,
    "version" = "version" + 1, "updated_at" = now()
  WHERE "type" = 'page' AND "locale" = 'fr' AND "draft" IS NULL
    AND ("blocks"::text LIKE $wisal$%"Sous 2 heures ouvrées. C’est gratuit pour les praticiens."%$wisal$
      OR "blocks"::text LIKE $wisal$%"Sous 2 heures ouvrées, il vérifie le dossier et le présente aux partenaires financiers adaptés."%$wisal$
      OR "blocks"::text LIKE $wisal$%"Crédit ou leasing pour un local, une reprise, de l’équipement ou des travaux : simulez, déposez votre dossier, un conseiller Wisal le présente aux partenaires adaptés."%$wisal$
      OR "blocks"::text LIKE $wisal$%"Réponse sous 2 h ouvrées"%$wisal$)
  RETURNING *
)
INSERT INTO "cms_page_versions" ("page_id", "version", "snapshot") SELECT "id", "version", jsonb_build_object('title', "title", 'slug', "slug", 'excerpt', "excerpt", 'coverKey', "cover_key", 'rubric', "rubric", 'city', "city", 'blocks', "blocks", 'seo', "seo") FROM "changees" ON CONFLICT ("page_id", "version") DO NOTHING;
