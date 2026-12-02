import { createDoctorAppointmentsHandler } from "@/modules/booking/doctor-http";
import { getDoctorAppointmentsService } from "@/modules/booking/doctor-server";
import { readAuthEnvironment } from "@/platform/env";
import { createPostCancellationWhatsApp } from "@/modules/notifications/post-cancellation";
import { getDatabase } from "@/db/server";
import { after } from "next/server";
import { createPostCancellationEmail } from "@/modules/notifications/post-email";

export const dynamic = "force-dynamic";
const deliver = createPostCancellationWhatsApp(() => getDatabase().db);
const deliverEmail = createPostCancellationEmail(() => getDatabase().db);
const handler = createDoctorAppointmentsHandler(getDoctorAppointmentsService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => { await Promise.all([deliver(receipt), deliverEmail(receipt)]); });
});
export const GET = handler;
export const POST = handler;
