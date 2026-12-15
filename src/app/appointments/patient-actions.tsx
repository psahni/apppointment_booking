"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { startNavigationProgress } from "@/components/layout/navigation-progress";
import { Button } from "@/components/ui/button";
import { requestPatientAuth } from "@/modules/identity/client";

export function PatientActions() {
  const router = useRouter();
  const [pending, setPending] = useState(false), [error, setError] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  async function signOut() {
    if (pending) return;
    setPending(true); setError(false);
    try { await requestPatientAuth("sign-out", {}); startNavigationProgress(); router.replace("/login"); router.refresh(); }
    catch { setError(true); setPending(false); }
  }
  return <div className="space-y-2"><div className="flex items-center gap-2"><Button type="button" variant="outline" size="sm" aria-label="Refresh appointments" aria-busy={refreshing || undefined} onClick={() => startRefresh(() => router.refresh())} disabled={pending || refreshing}><RefreshCw aria-hidden="true" className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} /><span className="hidden sm:inline">{refreshing ? "Refreshing…" : "Refresh"}</span></Button><Button type="button" variant="outline" size="sm" onClick={() => void signOut()} loading={pending}>{pending ? "Signing out…" : "Sign out"}</Button></div>{error && <p role="alert" className="text-xs text-red-800">Unable to sign out. Please try again.</p>}</div>;
}
