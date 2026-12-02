import "server-only";
import { isAPIError } from "better-auth/api";
import { z } from "zod";
import { BookingError } from "./models";
import type { createDoctorAppointmentsService } from "./doctor-appointments";

const retrySchema = z.object({ appointmentId: z.uuid(), event: z.enum(["booking_created", "appointment_cancelled"]), channel: z.enum(["email", "whatsapp"]) }).strict();

export function createEmailRetryHandler(getService: () => ReturnType<typeof createDoctorAppointmentsService>, getTrustedOrigin: () => string,
  afterRetry: (notification: { appointmentId: string; event: "booking_created" | "appointment_cancelled"; channel: "email" | "whatsapp" }) => Promise<void> = async () => {}) {
  return async (request: Request) => {
    const respond = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
    if (request.method !== "POST") return respond({ error: "Method not allowed." }, 405);
    if (request.headers.get("origin") !== new URL(getTrustedOrigin()).origin) return respond({ error: "Request origin is not permitted." }, 403);
    try {
      const value = retrySchema.parse(await request.json());
      const queued = await getService().retryNotification(request.headers, value.appointmentId, value.event, value.channel);
      await afterRetry(queued);
      return respond({ status: queued.status });
    } catch (error) {
      if (isAPIError(error) && (error.status === "UNAUTHORIZED" || error.status === "FORBIDDEN")) return respond({ error: "Active clinic access is required. Sign in again." }, error.statusCode);
      if (error instanceof BookingError) return respond({ code: error.code, error: error.message }, error.statusCode);
      if (error instanceof z.ZodError || error instanceof SyntaxError) return respond({ error: "Choose a valid email notice." }, 400);
      return respond({ error: "The email notice could not be retried. Refresh the appointment list." }, 503);
    }
  };
}
