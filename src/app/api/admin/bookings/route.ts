import { after } from "next/server";
import { getDatabase } from "@/db/server";
import { createClinicBookingHandler } from "@/modules/booking/clinic-booking-http";
import { getBookingService } from "@/modules/booking/server";
import { createPostNotificationDispatcher } from "@/modules/notifications/dispatch";
import { readAuthEnvironment } from "@/platform/env";

export const dynamic = "force-dynamic";
const dispatch = createPostNotificationDispatcher(() => getDatabase().db);
export const POST = createClinicBookingHandler(getBookingService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => { await dispatch({ appointmentId: receipt.id, event: "booking_created", channel: "email" }); });
});
