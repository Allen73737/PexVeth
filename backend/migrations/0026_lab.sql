CREATE TABLE "lab_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"set_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"status" text NOT NULL,
	"models" jsonb NOT NULL,
	"judge" text,
	"tries" integer DEFAULT 1 NOT NULL,
	"cases" jsonb NOT NULL,
	"answers" jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lab_sets" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"cases" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lab_runs" ADD CONSTRAINT "lab_runs_set_id_lab_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."lab_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_runs" ADD CONSTRAINT "lab_runs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_sets" ADD CONSTRAINT "lab_sets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_runs_set_idx" ON "lab_runs" USING btree ("set_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "lab_sets_owner_idx" ON "lab_sets" USING btree ("owner_id");