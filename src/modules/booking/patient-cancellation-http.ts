import "server-only";
import { isAPIError } from "better-auth/api";
import { ZodError } from "zod";
import { BookingError, type CancellationReceipt } from "./models";
import type { createPatientCancellationService } from "./patient-cancellation";
import { isTrustedOrigin, jsonPrivate } from "@/platform/http";

export function createPatientCancellationHandler(getService: () => ReturnType<typeof createPatientCancellationService>, getTrustedOrigin: () => string, afterCancellation: (receipt: CancellationReceipt) => Promise<void> = async () => {}) {
  return async (request: Request) => {
    if (request.method !== "POST") return jsonPrivate({ error: "Method not allowed." }, 405);
    try {
      if (!isTrustedOrigin(request, getTrustedOrigin)) return jsonPrivate({ error: "Request origin is not permitted." }, 403);
      const input: unknown = await request.json();
      const appointment = await getService().cancel(request.headers, input);
      try { await afterCancellation(appointment); }
      catch { console.warn("Appointment cancelled; WhatsApp notice remains unresolved (POST_COMMIT_FAILURE)."); }
      return jsonPrivate({ appointment });
    } catch (error) {
      if (isAPIError(error) && error.status === "UNAUTHORIZED") return jsonPrivate({ code: "SIGN_IN_REQUIRED", error: "Sign in to cancel your appointment." }, 401);
      if (error instanceof BookingError) return jsonPrivate({ code: error.code, error: error.message }, error.statusCode);
      if (error instanceof ZodError || error instanceof SyntaxError) return jsonPrivate({ error: "Choose a valid appointment." }, 400);
      return jsonPrivate({ error: "Cancellation couldn’t be checked. Retry cancellation or refresh My appointments." }, 503);
    }
  };
}
