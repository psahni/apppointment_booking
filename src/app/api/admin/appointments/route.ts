import { after } from "next/server";
import { getDatabase } from "@/db/server";
import { createDoctorAppointmentsHandler } from "@/modules/booking/doctor-http";
import { getDoctorAppointmentsService } from "@/modules/booking/server";
import { createPostNotificationDispatcher } from "@/modules/notifications/dispatch";
import { readAuthEnvironment } from "@/platform/env";

export const dynamic = "force-dynamic";
const dispatch = createPostNotificationDispatcher(() => getDatabase().db);
const handler = createDoctorAppointmentsHandler(
  getDoctorAppointmentsService,
  () => readAuthEnvironment().APP_URL,
  async (receipt) => {
    after(async () => {
      await Promise.all([
        dispatch({ appointmentId: receipt.id, event: "appointment_cancelled", channel: "whatsapp" }),
        dispatch({ appointmentId: receipt.id, event: "appointment_cancelled", channel: "email" }),
      ]);
    });
  },
  async (receipt) => {
    after(async () => {
      await dispatch({ appointmentId: receipt.id, event: "appointment_rescheduled", channel: "email" });
    });
  },
);
export const GET = handler;
export const POST = handler;
export const PATCH = handler;
export const PUT = handler;
