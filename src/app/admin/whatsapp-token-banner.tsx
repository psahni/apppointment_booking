import { AlertTriangle } from "lucide-react";
import type { WhatsAppTokenHealth } from "@/modules/notifications/token-health";

function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function WhatsAppTokenBanner({ health }: { health: WhatsAppTokenHealth | null }) {
  if (!health || health.state === "ok") return null;

  const isExpired = health.state === "expired";
  const title = isExpired
    ? "WhatsApp access token expired"
    : `WhatsApp access token expires in ${health.daysRemaining} ${health.daysRemaining === 1 ? "day" : "days"}`;

  const detail = health.state === "expired"
    ? health.source === "provider_error"
      ? `The latest WhatsApp message could not be sent (${formatDate(health.detectedAt)} UTC) because Meta rejected the access token. Rotate WHATSAPP_ACCESS_TOKEN in your environment and restart or redeploy — a permanent Meta System User token is recommended. This warning clears automatically once a WhatsApp message succeeds.`
      : `The configured WhatsApp token expiry date (${formatDate(health.expiresAt)}) has passed. Rotate WHATSAPP_ACCESS_TOKEN and update WHATSAPP_TOKEN_EXPIRES_AT — a permanent Meta System User token is recommended.`
    : `The configured WhatsApp token expires on ${formatDate(health.expiresAt)}. Rotate WHATSAPP_ACCESS_TOKEN soon and update WHATSAPP_TOKEN_EXPIRES_AT — a permanent Meta System User token is recommended.`;

  return (
    <section
      role="alert"
      aria-label="WhatsApp access token warning"
      className={
        isExpired
          ? "mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3.5 text-sm text-red-900"
          : "mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-sm text-amber-950"
      }
    >
      <AlertTriangle aria-hidden="true" className={isExpired ? "mt-0.5 size-4 shrink-0 text-red-700" : "mt-0.5 size-4 shrink-0 text-amber-700"} />
      <div className="space-y-1">
        <p className="font-semibold">{title}</p>
        <p className="leading-relaxed opacity-90">{detail}</p>
      </div>
    </section>
  );
}
