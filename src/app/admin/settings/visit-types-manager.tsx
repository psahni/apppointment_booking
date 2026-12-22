"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Star, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { saveVisitTypesSchema, type VisitType, type VisitTypeInput } from "@/modules/clinic/visit-types-model";

type DraftVisitType = VisitTypeInput & { key: string };

function toDrafts(rows: VisitType[]): DraftVisitType[] {
  return rows.map((row) => ({ ...row, key: row.id }));
}

export function VisitTypesManager({ initial, configured }: { initial: VisitType[]; configured: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState<DraftVisitType[]>(() => toDrafts(initial));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function updateItems(next: DraftVisitType[]) {
    setItems(next.map((item, index) => ({ ...item, sortOrder: index })));
    setError("");
    setNotice("");
  }

  function updateItem(index: number, patch: Partial<DraftVisitType>) {
    updateItems(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  function addItem() {
    if (items.length >= 20) return;
    const hasDefault = items.some((item) => item.isDefault && item.isActive);
    updateItems([
      ...items,
      {
        key: `new-${crypto.randomUUID()}`,
        name: "",
        description: "",
        feeLabel: "",
        durationMinutes: 30,
        sortOrder: items.length,
        isActive: true,
        isDefault: !hasDefault,
      },
    ]);
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const copy = [...items];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    updateItems(copy);
  }

  function setDefault(index: number) {
    if (!items[index]?.isActive) return;
    updateItems(items.map((item, i) => ({ ...item, isDefault: i === index })));
  }

  function toggleActive(index: number) {
    const current = items[index];
    if (!current) return;
    const activeCount = items.filter((item) => item.isActive).length;
    if (current.isActive && activeCount <= 1) {
      setError("Keep at least one active visit type.");
      return;
    }
    const nextActive = !current.isActive;
    const next = items.map((item, i) =>
      i === index ? { ...item, isActive: nextActive, isDefault: nextActive ? item.isDefault : false } : item,
    );
    if (!next.some((item) => item.isDefault && item.isActive)) {
      const replacementIndex = next.findIndex((item) => item.isActive);
      if (replacementIndex >= 0) next[replacementIndex] = { ...next[replacementIndex], isDefault: true };
    }
    updateItems(next);
  }

  function removeDraft(index: number) {
    if (items[index]?.id) return;
    const next = items.filter((_, i) => i !== index);
    if (next.length && !next.some((item) => item.isDefault && item.isActive)) {
      const replacementIndex = next.findIndex((item) => item.isActive);
      if (replacementIndex >= 0) next[replacementIndex] = { ...next[replacementIndex], isDefault: true };
    }
    updateItems(next);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError("");
    setNotice("");
    const payload = {
      visitTypes: items.map((item, index) => ({
        ...(item.id ? { id: item.id } : {}),
        name: item.name,
        description: item.description,
        feeLabel: item.feeLabel,
        durationMinutes: item.durationMinutes,
        sortOrder: index,
        isActive: item.isActive,
        isDefault: item.isDefault,
      })),
    };
    const parsed = saveVisitTypesSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/admin/visit-types", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify(parsed.data),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(result?.visitTypes)) {
        throw new Error(result?.error ?? "Unable to save visit types. Please try again.");
      }
      setItems(toDrafts(result.visitTypes));
      setNotice("Visit types saved.");
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error && failure.message !== "Failed to fetch"
        ? failure.message
        : "Unable to save visit types. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const activeCount = items.filter((item) => item.isActive).length;

  return (
    <section aria-labelledby="visit-types-heading" className="ui-panel mb-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="visit-types-heading" className="text-sm font-semibold">Visit types</h2>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Define the appointment types patients can book (for example, New Consultation 30 min, Follow-up 15 min, Procedure 45 min). Fee labels are informational only; patients pay at the clinic.
          </p>
        </div>
        {configured && (
          <Button type="button" variant="outline" size="sm" disabled={pending || items.length >= 20} onClick={addItem}>
            <Plus aria-hidden="true" className="size-4" />Add visit type
          </Button>
        )}
      </div>

      {!configured ? (
        <p className="mt-4 rounded-lg bg-muted p-4 text-sm text-muted-foreground">
          Save clinic settings below first to configure multiple visit types.
        </p>
      ) : (
        <form onSubmit={save} noValidate aria-busy={pending} className="mt-5 space-y-5">
          <fieldset disabled={pending} className="space-y-4">
            {items.map((item, index) => (
              <div
                key={item.key}
                className={`rounded-lg border p-4 ${item.isActive ? "bg-card" : "bg-muted/60 opacity-80"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-foreground">Visit type {index + 1}</span>
                    {item.isDefault && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-available px-2 py-0.5 font-medium text-primary">
                        <Star aria-hidden="true" className="size-3" />Default
                      </span>
                    )}
                    {!item.isActive && (
                      <span className="rounded-md bg-muted px-2 py-0.5 font-medium text-muted-foreground">
                        Inactive
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Move ${item.name || `visit type ${index + 1}`} up`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp aria-hidden="true" className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Move ${item.name || `visit type ${index + 1}`} down`}
                      disabled={index === items.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown aria-hidden="true" className="size-3.5" />
                    </Button>
                    {!item.isDefault && item.isActive && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setDefault(index)}>
                        Set as default
                      </Button>
                    )}
                    {item.id ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={item.isActive && activeCount <= 1}
                        onClick={() => toggleActive(index)}
                      >
                        {item.isActive ? "Deactivate" : "Reactivate"}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`Remove unsaved visit type ${index + 1}`}
                        onClick={() => removeDraft(index)}
                      >
                        <Trash2 aria-hidden="true" className="size-3.5" />Remove
                      </Button>
                    )}
                  </div>
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="sm:col-span-2">
                    <label htmlFor={`vt-name-${item.key}`} className="text-xs font-medium text-muted-foreground">
                      Name
                    </label>
                    <input
                      id={`vt-name-${item.key}`}
                      type="text"
                      maxLength={80}
                      placeholder="e.g. New Consultation"
                      value={item.name}
                      onChange={(event) => updateItem(index, { name: event.target.value })}
                      className="ui-input mt-1"
                    />
                  </div>
                  <div>
                    <label htmlFor={`vt-duration-${item.key}`} className="text-xs font-medium text-muted-foreground">
                      Duration (minutes)
                    </label>
                    <input
                      id={`vt-duration-${item.key}`}
                      type="number"
                      min={5}
                      max={240}
                      step={1}
                      value={Number.isNaN(item.durationMinutes) ? "" : item.durationMinutes}
                      onChange={(event) =>
                        updateItem(index, {
                          durationMinutes: event.target.value === "" ? NaN : Number(event.target.value),
                        })
                      }
                      className="ui-input mt-1"
                    />
                  </div>
                  <div>
                    <label htmlFor={`vt-fee-${item.key}`} className="text-xs font-medium text-muted-foreground">
                      Fee label (optional)
                    </label>
                    <input
                      id={`vt-fee-${item.key}`}
                      type="text"
                      maxLength={40}
                      placeholder="e.g. ₹500"
                      value={item.feeLabel}
                      onChange={(event) => updateItem(index, { feeLabel: event.target.value })}
                      className="ui-input mt-1"
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-4">
                    <label htmlFor={`vt-desc-${item.key}`} className="text-xs font-medium text-muted-foreground">
                      Short description (optional)
                    </label>
                    <input
                      id={`vt-desc-${item.key}`}
                      type="text"
                      maxLength={200}
                      placeholder="e.g. First-time evaluation and treatment plan"
                      value={item.description}
                      onChange={(event) => updateItem(index, { description: event.target.value })}
                      className="ui-input mt-1"
                    />
                  </div>
                </div>
              </div>
            ))}

            {error && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="rounded-lg border bg-muted p-3 text-sm text-primary">
                {notice}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                Deactivating a visit type hides it from new bookings without changing past or upcoming appointments.
              </p>
              <Button type="submit" loading={pending} className="w-full sm:w-auto">
                {pending ? "Saving…" : "Save visit types"}
              </Button>
            </div>
          </fieldset>
        </form>
      )}
    </section>
  );
}
