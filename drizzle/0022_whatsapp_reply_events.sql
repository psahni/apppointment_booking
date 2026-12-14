CREATE TABLE "whatsapp_reply_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_hash" text NOT NULL,
	"patient_user_id" text,
	"message_kind" text NOT NULL,
	"conversation_state" text NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_reply_message_kind" CHECK ("whatsapp_reply_events"."message_kind" in ('text', 'buttons', 'list')),
	CONSTRAINT "whatsapp_reply_status" CHECK ("whatsapp_reply_events"."status" in ('accepted', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "whatsapp_reply_events" ADD CONSTRAINT "whatsapp_reply_events_patient_user_id_user_id_fk" FOREIGN KEY ("patient_user_id") REFERENCES "patient_auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_reply_events_created_at_idx" ON "whatsapp_reply_events" USING btree ("created_at");
