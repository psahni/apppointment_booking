CREATE TABLE "patient_whatsapp_identities" (
	"patient_user_id" text PRIMARY KEY NOT NULL REFERENCES "patient_auth"."user"("id") ON DELETE cascade,
	"sender_hash" text NOT NULL UNIQUE,
	"phone_ciphertext" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE "whatsapp_login_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL UNIQUE,
	"browser_token_hash" text NOT NULL UNIQUE,
	"status" text DEFAULT 'pending' NOT NULL,
	"patient_user_id" text REFERENCES "patient_auth"."user"("id") ON DELETE cascade,
	"expires_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_login_challenge_status" CHECK ("whatsapp_login_challenges"."status" in ('pending', 'verified', 'consumed')),
	CONSTRAINT "whatsapp_login_challenge_state_consistency" CHECK (("whatsapp_login_challenges"."status" = 'pending' and "whatsapp_login_challenges"."patient_user_id" is null and "whatsapp_login_challenges"."verified_at" is null and "whatsapp_login_challenges"."consumed_at" is null) or ("whatsapp_login_challenges"."status" = 'verified' and "whatsapp_login_challenges"."patient_user_id" is not null and "whatsapp_login_challenges"."verified_at" is not null and "whatsapp_login_challenges"."consumed_at" is null) or ("whatsapp_login_challenges"."status" = 'consumed' and "whatsapp_login_challenges"."patient_user_id" is not null and "whatsapp_login_challenges"."verified_at" is not null and "whatsapp_login_challenges"."consumed_at" is not null)),
	CONSTRAINT "whatsapp_login_challenge_expiry" CHECK ("whatsapp_login_challenges"."expires_at" > "whatsapp_login_challenges"."created_at")
);--> statement-breakpoint
CREATE INDEX "whatsapp_login_challenges_expires_at_idx" ON "whatsapp_login_challenges" ("expires_at");
