import "server-only";
import { isAPIError } from "better-auth/api";
import { ZodError } from "zod";
import { SchedulingError } from "@/modules/scheduling/models";
import type { createClinicBookingAvailability } from "./clinic-booking";
import type { createBookingService } from "./service";
import type { BookingReceipt } from "./models";
import { BookingError } from "./models";
import { isTrustedOrigin, jsonPrivate } from "@/platform/http";

function failure(error: unknown) {
  if (isAPIError(error) && (error.status === "UNAUTHORIZED" || error.status === "FORBIDDEN"))
    return jsonPrivate({ error: "Active clinic access is required. Sign in again." }, error.statusCode);
  if (error instanceof BookingError) return jsonPrivate({ code: error.code, error: error.message }, error.statusCode);
  if (error instanceof SchedulingError) return jsonPrivate({ error: error.message }, error.statusCode);
  if (error instanceof ZodError || error instanceof SyntaxError)
    return jsonPrivate({ error: "Check the date, selected time, patient name, email and phone number." }, 400);
  return jsonPrivate({ error: "Booking could not be checked. Retry the same confirmation or check the agenda." }, 503);
}

export function createClinicBookingHandler(getService: () => ReturnType<typeof createBookingService>, getTrustedOrigin: () => string, afterConfirmation: (receipt: BookingReceipt) => Promise<void> = async () => {}) {
  return async (request: Request) => {
    if (request.method !== "POST") return jsonPrivate({ error: "Method not allowed." }, 405);
    try {
      if (!isTrustedOrigin(request, getTrustedOrigin))
        return jsonPrivate({ error: "Request origin is not permitted." }, 403);
      const input: unknown = await request.json();
      // Shared service resolves the clinic principal and commits before returning.
      const receipt = await getService().bookForClinic(request.headers, input);
      try { await afterConfirmation(receipt); }
      catch { console.warn("Appointment confirmed; post-commit notification dispatch failed (POST_COMMIT_FAILURE)."); }
      return jsonPrivate({ receipt });
    } catch (error) { return failure(error); }
  };
}

export function createClinicAvailabilityHandler(getService: () => ReturnType<typeof createClinicBookingAvailability>) {
  return async (request: Request) => {
    if (request.method !== "GET") return jsonPrivate({ error: "Method not allowed." }, 405);
    const params = new URL(request.url).searchParams;
    try {
      return jsonPrivate(await getService().view(
        request.headers,
        params.get("date") ?? undefined,
        params.get("excludeAppointmentId") ?? undefined,
        params.get("visitTypeId") ?? undefined,
      ));
    }
    catch (error) { return failure(error); }
  };
}
