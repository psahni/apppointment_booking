ALTER TABLE "notifications" RENAME COLUMN "available_at" TO "scheduled_send_at";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notification_event";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notification_event" CHECK ("notifications"."event" in ('booking_created', 'appointment_cancelled', 'appointment_rescheduled', 'reminder_24h', 'reminder_2h'));--> statement-breakpoint
CREATE INDEX "notifications_pending_due_idx" ON "notifications" ("channel", "scheduled_send_at", "id") WHERE "status" = 'pending';
