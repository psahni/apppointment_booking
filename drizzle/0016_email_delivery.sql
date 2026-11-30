CREATE TABLE "email_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"appointment_id" uuid NOT NULL,
	"event" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"same_day_slots" text[],
	"provider_message_id" text,
	"error_code" text,
	CONSTRAINT "email_appointment_event" UNIQUE("appointment_id","event"),
	CONSTRAINT "email_event" CHECK ("email_notifications"."event" in ('booking_created', 'appointment_cancelled')),
	CONSTRAINT "email_status" CHECK ("email_notifications"."status" in ('pending', 'sending', 'accepted', 'failed', 'uncertain', 'suppressed')),
	CONSTRAINT "email_attempt_count" CHECK ("email_notifications"."attempts" between 0 and 1000)
);
--> statement-breakpoint
CREATE TABLE "email_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"notification_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"provider_message_id" text,
	"error_code" text,
	CONSTRAINT "email_attempt_number" UNIQUE("notification_id","number"),
	CONSTRAINT "email_attempt_status" CHECK ("email_attempts"."status" in ('sending', 'accepted', 'failed', 'uncertain', 'suppressed')),
	CONSTRAINT "email_attempt_number_positive" CHECK ("email_attempts"."number" between 1 and 1000)
);
--> statement-breakpoint
ALTER TABLE "email_notifications" ADD CONSTRAINT "email_notifications_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "email_attempts" ADD CONSTRAINT "email_attempts_notification_id_email_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."email_notifications"("id") ON DELETE cascade ON UPDATE no action;
