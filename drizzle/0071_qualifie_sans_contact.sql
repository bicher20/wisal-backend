-- « Qualifié » ne vaut plus un premier contact (29/12/2026) : ranger une demande sans avoir appelé effaçait le rappel promis au client.
-- Un appel, un e-mail ou un message noté, ou l'étape « Contacté », arrête toujours le délai. Un réglage déjà changé par l'équipe ne bouge pas.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
UPDATE "lead_stages" SET "counts_as_contact" = false WHERE "key" = 'qualified' AND "counts_as_contact";
