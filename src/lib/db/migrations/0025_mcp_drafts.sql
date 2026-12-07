CREATE TABLE "mcp_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"client_name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"target_ids" text[] NOT NULL,
	"preview" jsonb NOT NULL,
	"expected_name" text NOT NULL,
	"expected_count" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"backup" jsonb,
	"backup_bytes" integer,
	"receipt" jsonb,
	"error" text,
	"expires_at" timestamp NOT NULL,
	"committed_at" timestamp,
	"undo_until" timestamp,
	"undone_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_drafts" ADD CONSTRAINT "mcp_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_drafts_user_status_idx" ON "mcp_drafts" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "mcp_drafts_status_expiry_idx" ON "mcp_drafts" USING btree ("status","expires_at");