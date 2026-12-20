CREATE TABLE "project_chunks" (
	"document_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"model" text NOT NULL,
	"vector" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "embedding_model" text;--> statement-breakpoint
ALTER TABLE "project_chunks" ADD CONSTRAINT "project_chunks_document_id_project_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."project_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_chunks_document_idx" ON "project_chunks" USING btree ("document_id","model");