import { createClinicBookingHandler } from "@/modules/booking/clinic-booking-http";
import { getBookingService } from "@/modules/booking/server";
import { readAuthEnvironment } from "@/platform/env";

import { getDatabase } from "@/db/server";
import { createPostBookingLocalEmail } from "@/modules/notifications/local-booking-email";
import { after } from "next/server";
import { createPostBookingEmail } from "@/modules/notifications/post-email";

export const dynamic = "force-dynamic";
const preview = createPostBookingLocalEmail(() => getDatabase().db);
const deliverEmail = createPostBookingEmail(() => getDatabase().db);
export const POST = createClinicBookingHandler(getBookingService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => { await Promise.all([preview(receipt), deliverEmail(receipt)]); });
});
