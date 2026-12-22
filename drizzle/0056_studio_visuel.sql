CREATE TYPE "public"."media_origine" AS ENUM('televerse', 'ia', 'capture');--> statement-breakpoint
CREATE TYPE "public"."visuel_statut" AS ENUM('en_attente', 'en_cours', 'proposee', 'validee', 'rejetee', 'echec');--> statement-breakpoint
CREATE TABLE "visuel_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"demandeur_id" uuid,
	"fournisseur" text NOT NULL,
	"modele" text,
	"modele_prompt" text NOT NULL,
	"prompt_final" text NOT NULL,
	"parametres" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"format" text NOT NULL,
	"nb_variantes" integer NOT NULL,
	"statut" "visuel_statut" DEFAULT 'en_attente' NOT NULL,
	"motif" text,
	"cout_estime" double precision,
	"variante_validee" integer,
	"media_asset_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visuel_variantes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"generation_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"cle_stockage" text NOT NULL,
	"largeur" integer NOT NULL,
	"hauteur" integer NOT NULL,
	"octets" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "origine" "media_origine" DEFAULT 'televerse' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "fournisseur" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "modele" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "prompt" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "parametres" jsonb;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "droits" text;--> statement-breakpoint
ALTER TABLE "visuel_generations" ADD CONSTRAINT "visuel_generations_demandeur_id_users_id_fk" FOREIGN KEY ("demandeur_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visuel_variantes" ADD CONSTRAINT "visuel_variantes_generation_id_visuel_generations_id_fk" FOREIGN KEY ("generation_id") REFERENCES "public"."visuel_generations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "visuel_generations_created_idx" ON "visuel_generations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "visuel_generations_statut_idx" ON "visuel_generations" USING btree ("statut");--> statement-breakpoint
CREATE UNIQUE INDEX "visuel_variantes_gen_numero_uq" ON "visuel_variantes" USING btree ("generation_id","numero");