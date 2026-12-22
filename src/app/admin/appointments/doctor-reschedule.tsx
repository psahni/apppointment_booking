"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { startNavigationProgress } from "@/components/layout/navigation-progress";
import { Button } from "@/components/ui/button";
import type { AvailableTimes } from "@/modules/scheduling/slots";
import type { SlotChoice } from "@/modules/scheduling/engine";

const subscribeToHydration = () => () => {};

export function DoctorReschedule({
  id,
  name,
  visitLabel,
  currentDate,
  currentTime,
  timezone,
}: {
  id: string;
  name: string;
  visitLabel?: string;
  currentDate: string;
  currentTime: string;
  timezone: string;
}) {
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(currentDate);
  const [availability, setAvailability] = useState<AvailableTimes | null>(null);
  const [selected, setSelected] = useState<SlotChoice | null>(null);
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
  const [error, setError] = useState("");

  async function loadTimes(targetDate: string) {
    setBusy("load");
    setError("");
    setSelected(null);
    try {
      const params = new URLSearchParams({ date: targetDate, excludeAppointmentId: id });
      const response = await fetch(`/api/admin/booking-availability?${params.toString()}`, { cache: "no-store", credentials: "same-origin" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Unable to load available times.");
      setAvailability(data as AvailableTimes);
      setDate((data as AvailableTimes).date || targetDate);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load available times.");
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
      heading.current?.focus();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  function openDialog() {
    setOpen(true);
    setDate(currentDate);
    setSelected(null);
    setError("");
    void loadTimes(currentDate);
  }

  function closeDialog() {
    if (busy === "save") return;
    setOpen(false);
    setSelected(null);
    setError("");
  }

  async function confirm() {
    if (!selected || busy) return;
    setBusy("save");
    setError("");
    try {
      const response = await fetch("/api/admin/appointments", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: id, startsAt: selected.startsAt }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) void loadTimes(date);
        throw new Error(typeof result.error === "string" ? result.error : "Unable to reschedule appointment.");
      }
      setOpen(false);
      startNavigationProgress();
      router.push(`/admin/appointments?date=${encodeURIComponent(date)}`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reschedule appointment.");
    } finally {
      setBusy(null);
    }
  }

  const availableSlots = availability?.slots.filter((slot) => slot.availability === "available") ?? [];

  return (
    <>
      <Button type="button" variant="outline" className="h-9 px-3 text-xs" disabled={!hydrated} onClick={openDialog}>
        Reschedule
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={`reschedule-heading-${id}`}
        onCancel={(event) => {
          event.preventDefault();
          closeDialog();
        }}
        className="m-auto w-full max-w-lg rounded-xl border bg-card p-6 text-card-foreground shadow-lg backdrop:bg-black/40"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id={`reschedule-heading-${id}`} ref={heading} tabIndex={-1} className="text-lg font-semibold focus:outline-none">
            Reschedule appointment
          </h2>
          <Button type="button" variant="outline" className="h-8 px-2 text-xs" disabled={busy === "save"} onClick={closeDialog}>
            Close reschedule
          </Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          {name}{visitLabel ? ` (${visitLabel})` : ""} — currently {currentTime} ({timezone}). The original slot stays reserved until you confirm.
        </p>

        <form
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void loadTimes(date);
          }}
        >
          <label className="block text-sm font-medium">
            New appointment date
            <input
              aria-label="New appointment date"
              type="date"
              required
              value={date}
              disabled={busy !== null}
              onChange={(event) => setDate(event.target.value)}
              className="ui-input mt-1.5 block"
            />
          </label>
          <Button type="submit" variant="outline" loading={busy === "load"} disabled={busy !== null || !date}>
            {busy === "load" ? "Loading…" : "Show times"}
          </Button>
        </form>

        {error && (
          <p role="alert" className="mt-3 text-sm text-red-800">
            {error}
          </p>
        )}

        <div className="mt-4">
          {busy === "load" ? (
            <p className="text-sm text-muted-foreground">Loading available times…</p>
          ) : availability?.closed ? (
            <p role="status" className="text-sm text-muted-foreground">The clinic is closed on this date.</p>
          ) : availableSlots.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">No available times on this date.</p>
          ) : (
            <div role="group" aria-label="Reschedule times" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {availableSlots.map((slot) => (
                <Button
                  key={slot.startsAt}
                  type="button"
                  variant={selected?.startsAt === slot.startsAt ? "default" : "outline"}
                  aria-pressed={selected?.startsAt === slot.startsAt}
                  disabled={busy === "save"}
                  className="h-9 text-xs"
                  onClick={() => setSelected(slot)}
                >
                  {slot.label}
                </Button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap justify-end gap-2 border-t pt-4">
          <Button type="button" variant="outline" disabled={busy === "save"} onClick={closeDialog}>
            Keep current time
          </Button>
          <Button type="button" loading={busy === "save"} disabled={!selected || busy !== null} onClick={confirm}>
            {busy === "save" ? "Rescheduling…" : "Confirm reschedule"}
          </Button>
        </div>
      </dialog>
    </>
  );
}
