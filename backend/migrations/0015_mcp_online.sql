ALTER TABLE "mcp_servers" ADD COLUMN "transport" text DEFAULT 'stdio' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "secrets" text;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "secret_names" jsonb DEFAULT '[]'::jsonb NOT NULL;