ALTER TABLE "booking_audit" DROP CONSTRAINT "booking_audit_action";--> statement-breakpoint
ALTER TABLE "booking_audit" ADD CONSTRAINT "booking_audit_action" CHECK ("booking_audit"."action" in ('created', 'cancelled', 'completed', 'no_show', 'rescheduled'));--> statement-breakpoint
ALTER TABLE "booking_audit" DROP CONSTRAINT "booking_audit_creation";--> statement-breakpoint
CREATE UNIQUE INDEX "booking_audit_creation" ON "booking_audit" USING btree ("appointment_id", "action") WHERE "booking_audit"."action" <> 'rescheduled';
