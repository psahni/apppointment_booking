import "server-only";
import { isAPIError } from "better-auth/api";
import { z } from "zod";
import type { NotificationEvent } from "@/db/schema/notifications";
import { BookingError } from "./models";
import type { createDoctorAppointmentsService } from "./doctor-appointments";
import { isTrustedOrigin, jsonPrivate } from "@/platform/http";

const retrySchema = z.object({ appointmentId: z.uuid(), event: z.enum(["booking_created", "appointment_cancelled", "appointment_rescheduled", "reminder_24h", "reminder_2h"]), channel: z.enum(["email", "whatsapp"]) }).strict();

export function createEmailRetryHandler(getService: () => ReturnType<typeof createDoctorAppointmentsService>, getTrustedOrigin: () => string,
  afterRetry: (notification: { appointmentId: string; event: NotificationEvent; channel: "email" | "whatsapp" }) => Promise<void> = async () => {}) {
  return async (request: Request) => {
    if (request.method !== "POST") return jsonPrivate({ error: "Method not allowed." }, 405);
    if (!isTrustedOrigin(request, getTrustedOrigin)) return jsonPrivate({ error: "Request origin is not permitted." }, 403);
    try {
      const value = retrySchema.parse(await request.json());
      const queued = await getService().retryNotification(request.headers, value.appointmentId, value.event, value.channel);
      await afterRetry(queued);
      return jsonPrivate({ status: queued.status });
    } catch (error) {
      if (isAPIError(error) && (error.status === "UNAUTHORIZED" || error.status === "FORBIDDEN")) return jsonPrivate({ error: "Active clinic access is required. Sign in again." }, error.statusCode);
      if (error instanceof BookingError) return jsonPrivate({ code: error.code, error: error.message }, error.statusCode);
      if (error instanceof z.ZodError || error instanceof SyntaxError) return jsonPrivate({ error: "Choose a valid email notice." }, 400);
      return jsonPrivate({ error: "The email notice could not be retried. Refresh the appointment list." }, 503);
    }
  };
}
