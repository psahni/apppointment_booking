import { createEmailRetryHandler } from "@/modules/booking/email-retry-http";
import { getDoctorAppointmentsService } from "@/modules/booking/doctor-server";
import { readAuthEnvironment } from "@/platform/env";

export const dynamic = "force-dynamic";
export const POST = createEmailRetryHandler(getDoctorAppointmentsService, () => readAuthEnvironment().APP_URL);
