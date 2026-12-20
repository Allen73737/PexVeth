CREATE TABLE "deletions" (
	"owner_id" text NOT NULL,
	"kind" text NOT NULL,
	"entity_id" text NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deletions_owner_id_kind_entity_id_pk" PRIMARY KEY("owner_id","kind","entity_id")
);
--> statement-breakpoint
CREATE TABLE "sync_settings" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"folder" text NOT NULL,
	"device" text NOT NULL,
	"passphrase" text NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"last_report" jsonb
);
--> statement-breakpoint
ALTER TABLE "deletions" ADD CONSTRAINT "deletions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_settings" ADD CONSTRAINT "sync_settings_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;