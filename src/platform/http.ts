import "server-only";

export function jsonPrivate(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", Vary: "Cookie" },
  });
}

export function isTrustedOrigin(request: Request, getTrustedOrigin: () => string) {
  return request.headers.get("origin") === new URL(getTrustedOrigin()).origin;
}
