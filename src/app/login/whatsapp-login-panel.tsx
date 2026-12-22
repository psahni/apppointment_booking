"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Loader2, MessageCircle, RefreshCw } from "lucide-react";
import { startNavigationProgress } from "@/components/layout/navigation-progress";
import { Button } from "@/components/ui/button";
import {
  pollPatientWhatsAppLogin,
  startPatientWhatsAppLogin,
  type WhatsAppLoginChallenge,
} from "@/modules/identity/client";

const POLL_INTERVAL_MS = 2500;

export function WhatsAppLoginPanel({
  destination = "/appointments",
  onBack,
}: {
  destination?: "/book" | "/appointments";
  onBack: () => void;
}) {
  const router = useRouter();
  const [challenge, setChallenge] = useState<WhatsAppLoginChallenge | null>(null);
  const [status, setStatus] = useState<"loading" | "waiting" | "expired" | "authenticated" | "error">("loading");
  const [error, setError] = useState("");
  const activeRun = useRef(0);

  const start = useCallback(async () => {
    const run = ++activeRun.current;
    setStatus("loading");
    setError("");
    try {
      const next = await startPatientWhatsAppLogin();
      if (activeRun.current !== run) return;
      setChallenge(next);
      setStatus("waiting");
    } catch (failure) {
      if (activeRun.current !== run) return;
      setError(failure instanceof Error && failure.message !== "Failed to fetch"
        ? failure.message
        : "WhatsApp sign-in is temporarily unavailable. Please try again.");
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void start(); }, 0);
    return () => {
      window.clearTimeout(timer);
      activeRun.current += 1;
    };
  }, [start]);

  useEffect(() => {
    if (status !== "waiting") return;
    const run = activeRun.current;
    let cancelled = false;
    let inFlight = false;

    async function check() {
      if (cancelled || inFlight || activeRun.current !== run) return;
      inFlight = true;
      try {
        const result = await pollPatientWhatsAppLogin();
        if (cancelled || activeRun.current !== run) return;
        if (result.status === "authenticated") {
          setStatus("authenticated");
          startNavigationProgress();
          router.replace(destination);
          router.refresh();
        } else if (result.status === "expired") {
          setStatus("expired");
        }
      } catch {
        // Keep waiting across brief network blips until the challenge expires.
      } finally {
        inFlight = false;
      }
    }

    const interval = window.setInterval(() => { void check(); }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [status, destination, router]);

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2.5 text-xs font-medium">
        <MessageCircle aria-hidden="true" className="size-3.5 text-primary" />
        Sign in with WhatsApp
      </div>

      {status === "loading" && (
        <div role="status" className="flex items-center justify-center gap-2 rounded-lg border bg-muted/40 p-6 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin text-primary" />
          Preparing your WhatsApp sign-in code…
        </div>
      )}

      {status === "error" && (
        <div className="space-y-3">
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>
          <Button type="button" onClick={() => void start()} className="w-full">
            <RefreshCw aria-hidden="true" className="size-4" />
            Try again
          </Button>
        </div>
      )}

      {challenge && (status === "waiting" || status === "authenticated") && (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted-foreground">
            Open WhatsApp and send the pre-filled message. This page will sign you in automatically once sent.
          </p>

          <Button asChild className="w-full">
            <a href={challenge.whatsappUrl} target="_blank" rel="noopener noreferrer">
              <MessageCircle aria-hidden="true" className="size-4" />
              Open WhatsApp
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          </Button>

          <div className="rounded-lg border bg-card p-4 text-center">
            <p className="text-xs font-medium text-muted-foreground">On desktop? Scan with your phone</p>
            <div
              aria-label="WhatsApp sign-in QR code"
              className="mx-auto mt-3 w-44 rounded-lg border bg-white p-2 [&_svg]:h-auto [&_svg]:w-full"
              dangerouslySetInnerHTML={{ __html: challenge.qrSvg }}
            />
            <p className="mt-3 text-xs text-muted-foreground">
              Message: <span className="font-mono font-semibold text-foreground">LOGIN {challenge.code}</span>
            </p>
          </div>

          <p role="status" className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-primary" />
            {status === "authenticated" ? "Signed in! Redirecting…" : "Waiting for your WhatsApp message…"}
          </p>
        </div>
      )}

      {status === "expired" && (
        <div className="space-y-3">
          <p role="status" className="rounded-lg border bg-muted/50 p-3 text-sm text-muted-foreground">
            That WhatsApp sign-in code has expired. Generate a fresh code to continue.
          </p>
          <Button type="button" onClick={() => void start()} className="w-full">
            <RefreshCw aria-hidden="true" className="size-4" />
            Generate new code
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <button
          type="button"
          onClick={onBack}
          className="rounded text-primary underline-offset-4 hover:underline"
        >
          Use email instead
        </button>
        {status === "waiting" && (
          <button
            type="button"
            onClick={() => void start()}
            className="rounded font-medium text-primary underline-offset-4 hover:underline"
          >
            New code
          </button>
        )}
      </div>
    </div>
  );
}
