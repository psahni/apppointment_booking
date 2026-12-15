"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function AppointmentStatusActions({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"completed" | "no_show" | null>(null);
  const [error, setError] = useState("");

  async function update(status: "completed" | "no_show") {
    setBusy(status);
    setError("");
    try {
      const response = await fetch("/api/admin/appointments", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: id, status }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof result.error === "string" ? result.error : "Status could not be updated. Refresh appointments.");
      }
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Status could not be updated. Refresh appointments.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" className="h-9 px-3 text-xs" loading={busy === "completed"} disabled={busy !== null} onClick={() => update("completed")}>
        {busy === "completed" ? "Saving…" : "Mark completed"}
      </Button>
      <Button type="button" variant="outline" className="h-9 px-3 text-xs" loading={busy === "no_show"} disabled={busy !== null} onClick={() => update("no_show")}>
        {busy === "no_show" ? "Saving…" : "Mark no-show"}
      </Button>
      {error && <span role="alert" className="text-xs text-red-800">{error}</span>}
    </div>
  );
}
