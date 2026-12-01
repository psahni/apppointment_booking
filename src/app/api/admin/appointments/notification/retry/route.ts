import { createEmailRetryHandler } from "@/modules/booking/email-retry-http";
import { getDoctorAppointmentsService } from "@/modules/booking/doctor-server";
import { readAuthEnvironment } from "@/platform/env";
import { after } from "next/server";
import { getDatabase } from "@/db/server";
import { createPostNotificationDispatcher } from "@/modules/notifications/post-notification";

export const dynamic = "force-dynamic";
const dispatch = createPostNotificationDispatcher(() => getDatabase().db);
export const POST = createEmailRetryHandler(getDoctorAppointmentsService, () => readAuthEnvironment().APP_URL, async (notification) => {
  after(async () => dispatch(notification));
});
