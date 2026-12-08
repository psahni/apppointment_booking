import "server-only";
import { and, asc, eq, gte, gt, inArray, lt, sql } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { staffAccess, staffSession } from "@/db/schema/auth";
import { appointments, bookingAudit } from "@/db/schema/booking";
import { notifications } from "@/db/schema/notifications";
import { doctorProfile } from "@/db/schema/clinic";
import { reservations } from "@/db/schema/scheduling";
import { readClinicConfiguration } from "@/modules/clinic/repository";
import type { ClinicPrincipal } from "@/modules/identity/access";
import { clinicDate, dayBounds } from "@/modules/scheduling/engine";
import type { ContactProtection } from "./contact-protection";
import { doctorCancellationSchema, doctorDateSchema, doctorStatusUpdateSchema, type DoctorAppointmentsView } from "./doctor-models";
import { BookingError, type CancellationReceipt } from "./models";
import type { BookingCancellationEvents } from "./events";
import { emailDeliveryEnabled } from "@/modules/notifications/email-provider";
import { readWhatsAppConfig } from "@/modules/notifications/meta";
import { readConversationMetaConfig } from "@/modules/notifications/meta-conversation";

type ClinicAccess = {
  requireClinicAccess(headers: Headers): Promise<ClinicPrincipal>;
};

export function createDoctorAppointmentsService(db: ApplicationDatabase, access: ClinicAccess, getProtection: () => ContactProtection, clock = () => new Date(), events: BookingCancellationEvents = {}) {
  async function view(headers: Headers, selectedDate?: string): Promise<DoctorAppointmentsView> {
    const principal = await access.requireClinicAccess(headers);
    const requested = doctorDateSchema.parse(selectedDate);
    return db.transaction(async (tx) => {
      const config = await readClinicConfiguration(tx);
      if (!config) return { configured: false, date: requested ?? "", timezone: "", appointments: [] };
      const now = clock(), date = requested ?? clinicDate(now, config.timezone), bounds = dayBounds(date, config.timezone);
      const rows = await tx.select().from(appointments).where(and(eq(appointments.doctorId, 1),
        gte(appointments.startsAt, bounds.start), lt(appointments.startsAt, bounds.end))).orderBy(asc(appointments.startsAt), asc(appointments.id));
      const notices = rows.length ? await tx.select({ appointmentId: notifications.appointmentId, channel: notifications.channel, event: notifications.event,
        status: notifications.status, attempts: notifications.attempts, errorCode: notifications.errorCode })
        .from(notifications).where(inArray(notifications.appointmentId, rows.map((row) => row.id))) : [];
      const noticesByAppointment = new Map<string, typeof notices>();
      for (const notice of notices) noticesByAppointment.set(notice.appointmentId, [...(noticesByAppointment.get(notice.appointmentId) ?? []), notice]);
      // Initialize the key only after authorization and only when contacts need reading.
      const protection = rows.length ? getProtection() : null;
      return { configured: true, date, timezone: config.timezone, appointments: rows.map((row) => ({
        id: row.id, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), bookedTimezone: row.timezone,
        status: row.status, patientCancellationLate: row.patientCancellationLate, contact: protection!.decrypt(row.id, row.contactCiphertext),
        notifications: noticesByAppointment.get(row.id) ?? [],
        canCancel: (principal.role === "admin" || row.source === "clinic") && row.status === "confirmed" && row.startsAt > now,
        canManageCancellationDetails: principal.role === "admin",
        canUpdateStatus: row.status === "confirmed",
        cancellation: row.cancelledByStaffId ? { reason: row.cancellationReason!, rebookingInstruction: row.rebookingInstruction!,
          originalTimeBlocked: row.originalTimeBlocked, cancelledAt: row.cancelledAt!.toISOString() } : null,
      })) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async function cancel(headers: Headers, input: unknown): Promise<CancellationReceipt> {
    const principal = await access.requireClinicAccess(headers);
    const value = doctorCancellationSchema.parse(input);
    return db.transaction(async (tx) => {
      const [doctor] = await tx.select({ id: doctorProfile.id }).from(doctorProfile).where(eq(doctorProfile.id, 1)).for("update");
      if (!doctor) throw new BookingError(404, "APPOINTMENT_NOT_FOUND", "This appointment was not found.");
      // Recheck using this transaction connection after waiting for the shared lock.
      const [current] = await tx.select({ role: staffAccess.role }).from(staffSession)
        .innerJoin(staffAccess, eq(staffAccess.userId, staffSession.userId))
        .where(and(eq(staffSession.id, principal.sessionId), eq(staffSession.userId, principal.userId),
          gt(staffSession.expiresAt, sql`clock_timestamp()`), eq(staffAccess.active, true)));
      if (!current || !["admin", "staff"].includes(current.role)) throw new BookingError(403, "ACCESS_DENIED", "Active clinic access is required. Sign in again.");
      const [appointment] = await tx.select().from(appointments)
        .where(and(eq(appointments.id, value.appointmentId), eq(appointments.doctorId, 1))).for("update");
      if (!appointment) throw new BookingError(404, "APPOINTMENT_NOT_FOUND", "This appointment was not found.");
      // Use the current database role, not the role captured before a lock wait.
      if (current.role !== "admin") {
        if (appointment.source !== "clinic") throw new BookingError(403, "ACCESS_DENIED", "Staff can only cancel clinic-created appointments.");
        if (value.blockOriginalTime || value.rebookingInstruction) throw new BookingError(403, "ACCESS_DENIED", "Only the admin can block time or add rebooking instructions.");
      }
      const receipt: CancellationReceipt = { id: appointment.id, status: "cancelled" };
      if (appointment.status === "cancelled") {
        if (appointment.cancelledByStaffId === principal.userId && appointment.cancellationReason === value.reason &&
          appointment.rebookingInstruction === value.rebookingInstruction && appointment.originalTimeBlocked === value.blockOriginalTime) return receipt;
        throw new BookingError(409, "CANCELLATION_CONFLICT", "This appointment was already cancelled with different details. Refresh appointments.");
      }
      const now = clock();
      if (appointment.status !== "confirmed" || appointment.startsAt <= now) {
        throw new BookingError(409, "CANCELLATION_NOT_ALLOWED", "Only confirmed appointments that have not started can be cancelled.");
      }
      if (!appointment.reservationId) throw new Error("Appointment occupancy is missing.");
      await tx.update(appointments).set({ status: "cancelled", reservationId: null, cancelledByStaffId: principal.userId,
        cancelledAt: now, cancellationReason: value.reason, rebookingInstruction: value.rebookingInstruction,
        originalTimeBlocked: value.blockOriginalTime }).where(eq(appointments.id, appointment.id));
      const scope = and(eq(reservations.id, appointment.reservationId), eq(reservations.doctorId, 1), eq(reservations.kind, "appointment"));
      // Converting the detached reservation preserves the exact booked buffers,
      // even if clinic settings changed. No other appointment or break is touched.
      const changed = value.blockOriginalTime
        ? await tx.update(reservations).set({ kind: "block", reason: "Doctor unavailable" }).where(scope).returning({ id: reservations.id })
        : await tx.delete(reservations).where(scope).returning({ id: reservations.id });
      if (changed.length !== 1) throw new Error("Appointment occupancy could not be changed.");
      await tx.insert(bookingAudit).values({ appointmentId: appointment.id, action: "cancelled", actorKind: "staff", actorId: principal.userId, createdAt: now });
      await events.cancelled?.(tx, { appointmentId: appointment.id, at: now });
      return receipt;
    }, { isolationLevel: "read committed" });
  }
  async function retryNotification(headers: Headers, appointmentId: string, event: "booking_created" | "appointment_cancelled", channel: "email" | "whatsapp") {
    await access.requireClinicAccess(headers);
    let enabled: boolean;
    try {
      enabled = channel === "email" ? emailDeliveryEnabled() : event === "booking_created" ? Boolean(readWhatsAppConfig()) : Boolean(readConversationMetaConfig());
    } catch {
      if (channel === "whatsapp") throw new BookingError(409, "NOTIFICATION_RETRY_UNAVAILABLE", "WhatsApp test sender configuration is invalid or unavailable in this Preview. Check the Preview deployment and WHATSAPP_* settings.");
      throw new BookingError(409, "NOTIFICATION_RETRY_UNAVAILABLE", "This notification channel is disabled or not configured.");
    }
    if (!enabled) throw new BookingError(409, "NOTIFICATION_RETRY_UNAVAILABLE", "This notification channel is disabled or not configured.");
    return db.transaction(async (tx) => {
      const [notice] = await tx.select().from(notifications).where(and(eq(notifications.channel, channel), eq(notifications.appointmentId, appointmentId), eq(notifications.event, event))).for("update");
      if (!notice || !["pending", "failed"].includes(notice.status) || notice.attempts >= 3) throw new BookingError(409, "NOTIFICATION_RETRY_UNAVAILABLE", "Only pending notifications or definite failures below three attempts can be retried. Refresh the appointment list.");
      const now = clock();
      await tx.update(notifications).set({ status: "pending", availableAt: now, updatedAt: now, errorCode: null }).where(eq(notifications.id, notice.id));
      return { status: "pending" as const, appointmentId, event, channel };
    });
  }
  async function updateStatus(headers: Headers, input: unknown): Promise<{ id: string; status: "completed" | "no_show" }> {
    const principal = await access.requireClinicAccess(headers);
    const value = doctorStatusUpdateSchema.parse(input);
    return db.transaction(async (tx) => {
      const [doctor] = await tx.select({ id: doctorProfile.id }).from(doctorProfile).where(eq(doctorProfile.id, 1)).for("update");
      if (!doctor) throw new BookingError(404, "APPOINTMENT_NOT_FOUND", "This appointment was not found.");
      const [current] = await tx.select({ role: staffAccess.role }).from(staffSession)
        .innerJoin(staffAccess, eq(staffAccess.userId, staffSession.userId))
        .where(and(eq(staffSession.id, principal.sessionId), eq(staffSession.userId, principal.userId),
          gt(staffSession.expiresAt, sql`clock_timestamp()`), eq(staffAccess.active, true)));
      if (!current || !["admin", "staff"].includes(current.role)) {
        throw new BookingError(403, "ACCESS_DENIED", "Active clinic access is required. Sign in again.");
      }
      const [appointment] = await tx.select().from(appointments)
        .where(and(eq(appointments.id, value.appointmentId), eq(appointments.doctorId, 1))).for("update");
      if (!appointment) throw new BookingError(404, "APPOINTMENT_NOT_FOUND", "This appointment was not found.");
      if (appointment.status === value.status) return { id: appointment.id, status: value.status };
      if (appointment.status !== "confirmed") {
        throw new BookingError(409, "STATUS_UPDATE_NOT_ALLOWED", "Only confirmed appointments can be marked completed or not attended. Refresh appointments.");
      }
      const now = clock();
      await tx.update(appointments).set({ status: value.status }).where(eq(appointments.id, appointment.id));
      await tx.insert(bookingAudit).values({ appointmentId: appointment.id, action: value.status, actorKind: "staff", actorId: principal.userId, createdAt: now });
      return { id: appointment.id, status: value.status };
    }, { isolationLevel: "read committed" });
  }
  return { view, cancel, updateStatus, retryNotification };
}
