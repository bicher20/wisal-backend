-- Reprise des adresses de l'ancien réglage « leads.teamEmails » dans les 4 catégories de notifications de l'équipe
INSERT INTO "settings" ("key", "value", "updated_at")
SELECT 'notifications.team',
  jsonb_build_object(
    'new_lead', jsonb_build_object('enabled', true, 'recipients', s.value),
    'overdue_callback', jsonb_build_object('enabled', true, 'recipients', s.value),
    'chat_message', jsonb_build_object('enabled', true, 'recipients', s.value),
    'daily_summary', jsonb_build_object('enabled', true, 'recipients', s.value)
  ),
  now()
FROM "settings" s
WHERE s."key" = 'leads.teamEmails' AND jsonb_typeof(s.value) = 'array' AND jsonb_array_length(s.value) > 0
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint
-- Les mises en avant en cours (ancienne colonne featured_until) deviennent des promotions « Sélection Wisal »
INSERT INTO "listing_promotions" ("listing_id", "kind", "priority", "starts_at", "ends_at", "status", "note")
SELECT l."id", 'editorial', 5, now(), l."featured_until", 'active', 'Reprise de l''ancienne mise en avant'
FROM "listings" l
WHERE l."featured_until" IS NOT NULL AND l."featured_until" > now();
