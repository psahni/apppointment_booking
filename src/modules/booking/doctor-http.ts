import "server-only";
import { isAPIError } from "better-auth/api";
import { ZodError } from "zod";
import type { createDoctorAppointmentsService } from "./doctor-appointments";
import { BookingError } from "./models";
import { SchedulingError } from "@/modules/scheduling/models";
import type { CancellationReceipt } from "./models";
import { isTrustedOrigin, jsonPrivate } from "@/platform/http";

export function createDoctorAppointmentsHandler(
  getService: () => ReturnType<typeof createDoctorAppointmentsService>,
  getTrustedOrigin: () => string,
  afterCancellation: (receipt: CancellationReceipt) => Promise<void> = async () => {},
  afterReschedule: (receipt: { id: string; startsAt: string; endsAt: string; timezone: string }) => Promise<void> = async () => {},
) {
  return async (request: Request) => {
    try {
      if (request.method === "GET") return jsonPrivate(await getService().view(request.headers, new URL(request.url).searchParams.get("date") ?? undefined));
      if (request.method === "PATCH") {
        if (!isTrustedOrigin(request, getTrustedOrigin)) return jsonPrivate({ error: "Request origin is not permitted." }, 403);
        const input: unknown = await request.json();
        const appointment = await getService().updateStatus(request.headers, input);
        return jsonPrivate({ appointment });
      }
      if (request.method === "PUT") {
        if (!isTrustedOrigin(request, getTrustedOrigin)) return jsonPrivate({ error: "Request origin is not permitted." }, 403);
        const input: unknown = await request.json();
        const appointment = await getService().reschedule(request.headers, input);
        try { await afterReschedule(appointment); }
        catch { console.warn("Appointment rescheduled; email notice remains unresolved (POST_COMMIT_FAILURE)."); }
        return jsonPrivate({ appointment });
      }
      if (request.method !== "POST") return jsonPrivate({ error: "Method not allowed." }, 405);
      if (!isTrustedOrigin(request, getTrustedOrigin)) return jsonPrivate({ error: "Request origin is not permitted." }, 403);
      const input: unknown = await request.json();
      const appointment = await getService().cancel(request.headers, input);
      try { await afterCancellation(appointment); }
      catch { console.warn("Appointment cancelled; WhatsApp notice remains unresolved (POST_COMMIT_FAILURE)."); }
      return jsonPrivate({ appointment });
    } catch (error) {
      if (isAPIError(error) && (error.status === "UNAUTHORIZED" || error.status === "FORBIDDEN")) return jsonPrivate({ error: "Active clinic access is required. Sign in again." }, error.statusCode);
      if (error instanceof BookingError) return jsonPrivate({ code: error.code, error: error.message }, error.statusCode);
      if (error instanceof SchedulingError) return jsonPrivate({ error: error.message }, error.statusCode);
      if (error instanceof ZodError) return jsonPrivate({ error: error.issues[0].message }, 400);
      if (error instanceof SyntaxError) return jsonPrivate({ error: "Invalid request." }, 400);
      return jsonPrivate({ error: "Appointments could not be checked. Refresh the list or retry the same cancellation." }, 503);
    }
  };
}
