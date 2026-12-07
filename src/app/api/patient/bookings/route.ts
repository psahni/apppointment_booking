import { after } from "next/server";
import { getDatabase } from "@/db/server";
import { createPatientBookingHandler } from "@/modules/booking/hosted-http";
import { getBookingService } from "@/modules/booking/server";
import { createPostNotificationDispatcher } from "@/modules/notifications/dispatch";
import { readAuthEnvironment } from "@/platform/env";

const dispatch = createPostNotificationDispatcher(() => getDatabase().db);
export const POST = createPatientBookingHandler(getBookingService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => {
    await Promise.all([
      dispatch({ appointmentId: receipt.id, event: "booking_created", channel: "whatsapp" }),
      dispatch({ appointmentId: receipt.id, event: "booking_created", channel: "email" }),
    ]);
  });
});
