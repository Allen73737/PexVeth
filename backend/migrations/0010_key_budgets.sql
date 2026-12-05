ALTER TABLE "api_keys" ADD COLUMN "monthly_budget_cents" integer;--> statement-breakpoint
ALTER TABLE "api_requests" ADD COLUMN "cost_micros" integer;