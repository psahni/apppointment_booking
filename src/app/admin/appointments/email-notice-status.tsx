"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { NotificationStatus } from "@/db/schema/notifications";

export function EmailNoticeStatus({ appointmentId, event, status, errorCode }: {
  appointmentId: string; event: "booking_created" | "appointment_cancelled"; status: NotificationStatus; errorCode: string | null;
}) {
  const router = useRouter(), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const label = status === "accepted" ? "Accepted by Resend; inbox delivery is not confirmed" : status === "pending" ? "Queued" : status === "sending" ? "Sending" : status === "uncertain" ? "Delivery uncertain; check Resend before retrying" : status === "suppressed" ? "Not sent" : `Failed${errorCode ? ` (${errorCode})` : ""}`;
  async function retry() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/appointments/email/retry", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId, event }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Email retry could not be queued.");
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Email retry could not be queued."); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span>{event === "booking_created" ? "Confirmation email" : "Cancellation email"}: {label}</span>
    {status === "failed" && <Button type="button" variant="outline" className="h-8 px-2 text-xs" disabled={busy} onClick={retry}>{busy ? "Queueing…" : "Retry email"}</Button>}
    {error && <span role="alert" className="text-red-800">{error}</span>}
  </div>;
}
