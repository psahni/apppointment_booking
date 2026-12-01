import { createPostBookingWhatsApp } from "@/modules/notifications/post-booking";
import { createPatientBookingHandler } from "@/modules/booking/hosted-http";
import { getBookingService } from "@/modules/booking/server";
import { getDatabase } from "@/db/server";
import { readAuthEnvironment } from "@/platform/env";
import { after } from "next/server";
import { createPostBookingEmail } from "@/modules/notifications/post-email";

const deliver = createPostBookingWhatsApp(() => getDatabase().db);
const deliverEmail = createPostBookingEmail(() => getDatabase().db);
export const POST = createPatientBookingHandler(getBookingService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => { await Promise.all([deliver(receipt), deliverEmail(receipt)]); });
});
