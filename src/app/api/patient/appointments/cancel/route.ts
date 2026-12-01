import { createPatientCancellationHandler } from "@/modules/booking/patient-cancellation-http";
import { getPatientCancellationService } from "@/modules/booking/patient-server";
import { readAuthEnvironment } from "@/platform/env";
import { createPostCancellationWhatsApp } from "@/modules/notifications/post-cancellation";
import { getDatabase } from "@/db/server";
import { after } from "next/server";
import { createPostCancellationEmail } from "@/modules/notifications/post-email";

const deliver = createPostCancellationWhatsApp(() => getDatabase().db);
const deliverEmail = createPostCancellationEmail(() => getDatabase().db);
export const POST = createPatientCancellationHandler(getPatientCancellationService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => { await Promise.all([deliver(receipt), deliverEmail(receipt)]); });
});
