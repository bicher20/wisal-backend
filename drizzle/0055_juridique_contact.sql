-- Juridique et contact (21/12/2026, décisions de Marouane) : réglages déjà ENREGISTRÉS avec les anciennes valeurs par
-- défaut alignés sur les nouvelles. Une valeur choisie par l'équipe (différente de l'ancien défaut) n'est jamais touchée.
-- 1. Conditions d'utilisation : version provisoire « 1 » → version définitive « v1 » (chaque client accepte la v1).
UPDATE "settings" SET "value" = '"v1"'::jsonb, "updated_at" = now() WHERE "key" = 'legal.termsVersion' AND "value" = '"1"'::jsonb;--> statement-breakpoint
-- 2. Candidatures et CV : durée de conservation activée (24 mois) si elle était restée désactivée (0).
UPDATE "settings" SET "value" = jsonb_set("value", '{cvApplicationMonths}', '24'::jsonb), "updated_at" = now() WHERE "key" = 'storage.retention' AND "value" ->> 'cvApplicationMonths' = '0';--> statement-breakpoint
-- 3. Vendeur Fournitures : ancienne mention « ICE : [à compléter] » → vide (mentions reprises de Paramètres › Société et contact).
UPDATE "settings" SET "value" = jsonb_set("value", '{legalMentions}', '""'::jsonb), "updated_at" = now() WHERE "key" = 'supply.seller' AND "value" ->> 'legalMentions' = 'RC Meknès 39985 · Siège : Meknès · ICE : [à compléter]';--> statement-breakpoint
-- 4. Comptes inactifs : réglage enregistré « désactivé » avec les anciens délais (23 mois) → actif, 24 mois + 30 jours.
UPDATE "automation_rules" SET "enabled" = true, "params" = jsonb_set("params", '{inactiveMonths}', '24'::jsonb), "updated_at" = now() WHERE "key" = 'inactive_accounts' AND "enabled" = false AND coalesce("params" ->> 'inactiveMonths', '23') = '23';
