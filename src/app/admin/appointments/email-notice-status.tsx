"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { NotificationEvent, NotificationStatus } from "@/db/schema/notifications";

export function EmailNoticeStatus({ appointmentId, channel, event, status, attempts, errorCode }: {
  appointmentId: string; channel: "email" | "whatsapp"; event: NotificationEvent; status: NotificationStatus; attempts: number; errorCode: string | null;
}) {
  const router = useRouter(), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const label = status === "accepted" ? `Accepted by ${channel === "email" ? "email provider" : "Meta"}; delivery is not confirmed` : status === "pending" ? "Queued" : status === "sending" ? "Sending" : status === "uncertain" ? "Delivery uncertain; investigate before any manual action" : status === "suppressed" ? "Not sent" : `Failed${errorCode ? ` (${errorCode})` : ""}`;
  async function retry() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/appointments/notification/retry", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId, event, channel }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Notification retry could not be queued.");
      router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Notification retry could not be queued."); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span>{event === "booking_created" ? "Confirmation" : event === "appointment_rescheduled" ? "Reschedule" : "Cancellation"} {channel === "email" ? "email" : "WhatsApp"}: {label}{status === "failed" ? ` (${attempts}/3 attempts)` : ""}</span>
    {(status === "pending" || status === "failed") && attempts < 3 && <Button type="button" variant="outline" className="h-8 px-2 text-xs" disabled={busy} onClick={retry}>{busy ? "Queueing…" : status === "pending" ? `Send ${channel === "email" ? "email" : "WhatsApp"} now` : `Retry ${channel === "email" ? "email" : "WhatsApp"}`}</Button>}
    {error && <span role="alert" className="text-red-800">{error}</span>}
  </div>;
}
