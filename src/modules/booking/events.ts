import type { BookingReceipt } from "./models";
import type { ApplicationDatabase } from "@/db/connection";
export type BookingTransaction = Parameters<Parameters<ApplicationDatabase["transaction"]>[0]>[0];
export type BookingEvents = {
  // Persistence only: external calls must wait until after the booking commits.
  created?(tx: BookingTransaction, event: { appointmentId: string; whatsappConsent: boolean; hasEmail?: boolean; at: Date; actorKind: "patient" | "staff"; channel?: "web" | "whatsapp"; receipt: BookingReceipt; clinic: { clinicName: string; doctorName: string; email: string; phone: string } }): Promise<void>;
};
export type BookingCancellationEvents = {
  // Notification jobs are recorded in the same cancellation/reschedule/status transaction; delivery is post-commit.
  cancelled?(tx: BookingTransaction, event: { appointmentId: string; patientUserId?: string; hasEmail?: boolean; at: Date }): Promise<void>;
  rescheduled?(tx: BookingTransaction, event: { appointmentId: string; startsAt: Date; previousStartsAt: Date; previousTimezone: string; hasEmail?: boolean; at: Date }): Promise<void>;
  statusUpdated?(tx: BookingTransaction, event: { appointmentId: string; status: "completed" | "no_show"; at: Date }): Promise<void>;
};
