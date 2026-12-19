"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { NotificationEvent, NotificationStatus } from "@/db/schema/notifications";

export function EmailNoticeStatus({ appointmentId, channel, event, status, attempts, errorCode, scheduledSendAt, scheduledFuture, timezone }: {
  appointmentId: string; channel: "email" | "whatsapp"; event: NotificationEvent; status: NotificationStatus; attempts: number; errorCode: string | null; scheduledSendAt?: string; scheduledFuture?: boolean; timezone?: string;
}) {
  const router = useRouter(), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const isFutureScheduled = Boolean(scheduledFuture) && status === "pending";
  const formattedSchedule = isFutureScheduled && scheduledSendAt
    ? new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "UTC", dateStyle: "medium", timeStyle: "short" }).format(new Date(scheduledSendAt))
    : "";
  const eventLabel = event === "booking_created"
    ? "Confirmation"
    : event === "appointment_rescheduled"
      ? "Reschedule"
      : event === "reminder_24h"
        ? "24h reminder"
        : event === "reminder_2h"
          ? "2h reminder"
          : "Cancellation";
  const label = status === "accepted"
    ? `Accepted by ${channel === "email" ? "email provider" : "Meta"}; delivery is not confirmed`
    : status === "pending"
      ? (isFutureScheduled ? `Scheduled for ${formattedSchedule}` : "Queued")
      : status === "sending"
        ? "Sending"
        : status === "uncertain"
          ? "Delivery uncertain; investigate before any manual action"
          : status === "suppressed"
            ? "Not sent"
            : `Failed${errorCode ? ` (${errorCode})` : ""}`;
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
  const canTrigger = ((status === "pending" && !isFutureScheduled) || status === "failed") && attempts < 3;
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span suppressHydrationWarning>{eventLabel} {channel === "email" ? "email" : "WhatsApp"}: {label}{status === "failed" ? ` (${attempts}/3 attempts)` : ""}</span>
    {canTrigger && <Button type="button" variant="outline" className="h-8 px-2 text-xs" loading={busy} onClick={retry}>{busy ? "Queueing…" : status === "pending" ? `Send ${channel === "email" ? "email" : "WhatsApp"} now` : `Retry ${channel === "email" ? "email" : "WhatsApp"}`}</Button>}
    {error && <span role="alert" className="text-red-800">{error}</span>}
  </div>;
}
