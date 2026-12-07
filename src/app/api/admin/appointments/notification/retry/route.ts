import { after } from "next/server";
import { getDatabase } from "@/db/server";
import { getDoctorAppointmentsService } from "@/modules/booking/doctor-server";
import { createEmailRetryHandler } from "@/modules/booking/email-retry-http";
import { createPostNotificationDispatcher } from "@/modules/notifications/dispatch";
import { readAuthEnvironment } from "@/platform/env";

export const dynamic = "force-dynamic";
const dispatch = createPostNotificationDispatcher(() => getDatabase().db);
export const POST = createEmailRetryHandler(getDoctorAppointmentsService, () => readAuthEnvironment().APP_URL, async (notification) => {
  after(async () => dispatch(notification));
});
