CREATE TABLE "visit_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doctor_id" integer NOT NULL REFERENCES "doctor_profile"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"fee_label" text DEFAULT '' NOT NULL,
	"duration_minutes" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visit_type_single_doctor" CHECK ("visit_types"."doctor_id" = 1),
	CONSTRAINT "visit_type_name_length" CHECK (char_length("visit_types"."name") between 1 and 80),
	CONSTRAINT "visit_type_description_length" CHECK (char_length("visit_types"."description") <= 200),
	CONSTRAINT "visit_type_fee_label_length" CHECK (char_length("visit_types"."fee_label") <= 40),
	CONSTRAINT "visit_type_duration_range" CHECK ("visit_types"."duration_minutes" between 5 and 240),
	CONSTRAINT "visit_type_sort_order" CHECK ("visit_types"."sort_order" >= 0),
	CONSTRAINT "visit_type_default_active" CHECK (not "visit_types"."is_default" or "visit_types"."is_active")
);--> statement-breakpoint
CREATE UNIQUE INDEX "visit_type_single_default" ON "visit_types" ("doctor_id") WHERE "is_default" = true;--> statement-breakpoint
CREATE INDEX "visit_type_doctor_sort" ON "visit_types" ("doctor_id", "sort_order", "created_at");--> statement-breakpoint
INSERT INTO "visit_types" ("doctor_id", "name", "description", "fee_label", "duration_minutes", "sort_order", "is_active", "is_default")
SELECT 1, 'Consultation', '', '', "duration_minutes", 0, true, true
FROM "doctor_profile"
WHERE "id" = 1
ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "visit_type_id" uuid REFERENCES "visit_types"("id") ON DELETE set null;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "visit_type_name" text;--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" DROP CONSTRAINT "whatsapp_conversation_state";--> statement-breakpoint
ALTER TABLE "whatsapp_conversations" ADD CONSTRAINT "whatsapp_conversation_state" CHECK ("whatsapp_conversations"."state" in ('MAIN_MENU', 'WAITING_FOR_NAME', 'WAITING_FOR_EMAIL', 'WAITING_FOR_CODE', 'CONFIRMING_NUMBER_REPLACEMENT', 'SELECTING_VISIT_TYPE', 'SELECTING_DATE', 'SELECTING_SLOT', 'CONFIRMING_BOOKING', 'BOOKING_COMPLETED', 'SUPPORT_REQUESTED', 'SELECTING_CANCELLATION', 'CONFIRMING_CANCELLATION'));
