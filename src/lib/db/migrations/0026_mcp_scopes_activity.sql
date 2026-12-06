CREATE TABLE "mcp_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"client_name" text NOT NULL,
	"tool" text NOT NULL,
	"is_write" boolean NOT NULL,
	"status" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"input_redacted" jsonb,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "scopes" text[] DEFAULT '{mcp:read,mcp:write}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "mcp_activity" ADD CONSTRAINT "mcp_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_activity_credential_idx" ON "mcp_activity" USING btree ("credential_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_activity_user_idx" ON "mcp_activity" USING btree ("user_id","created_at");