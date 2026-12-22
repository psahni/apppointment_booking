import "server-only";
import { isAPIError } from "better-auth/api";
import { ZodError } from "zod";
import { SchedulingError } from "@/modules/scheduling/models";
import type { createVisitTypesService } from "./visit-types";

export function createVisitTypesHandler(
  getService: () => ReturnType<typeof createVisitTypesService>,
  getTrustedOrigin: () => string,
) {
  return async (request: Request) => {
    const respond = (body: object, status = 200) =>
      Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
    try {
      if (request.method === "GET") return respond({ visitTypes: await getService().list(request.headers) });
      if (request.method !== "PUT") return respond({ error: "Method not allowed." }, 405);
      if (request.headers.get("origin") !== new URL(getTrustedOrigin()).origin) {
        return respond({ error: "Request origin is not permitted." }, 403);
      }
      const visitTypes = await getService().save(request.headers, await request.json());
      return respond({ visitTypes });
    } catch (error) {
      if (error instanceof SchedulingError) return respond({ error: error.message }, error.statusCode);
      if (isAPIError(error) && (error.status === "UNAUTHORIZED" || error.status === "FORBIDDEN")) {
        return respond({ error: "Admin access is required." }, error.statusCode);
      }
      if (error instanceof ZodError) return respond({ error: error.issues[0].message }, 400);
      if (error instanceof SyntaxError) return respond({ error: "Invalid request." }, 400);
      return respond({ error: "Visit types are temporarily unavailable. Please try again." }, 503);
    }
  };
}
