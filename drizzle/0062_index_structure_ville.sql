-- Ajouté à la main : table occupée plus de 5 s, la migration s'annule au lieu de bloquer l'API ; `migrate` réessaie.
-- Aucune donnée modifiée. L'API précédente fonctionne aussi avec ces index.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE INDEX "listings_ville_idx" ON "listings" USING btree ("rubric",lower("city"),"published_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE "listings"."status" = 'published';--> statement-breakpoint
CREATE INDEX "memberships_organization_idx" ON "memberships" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "outbox_payload_gin" ON "outbox" USING gin ("payload" jsonb_path_ops) WITH (fastupdate=false);