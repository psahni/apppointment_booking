ALTER TABLE "notifications" ADD COLUMN "previous_starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "previous_timezone" text;--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notification_event";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notification_event" CHECK ("notifications"."event" in ('booking_created', 'appointment_cancelled', 'appointment_rescheduled'));
