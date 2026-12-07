import { after } from "next/server";
import { getDatabase } from "@/db/server";
import { createPatientCancellationHandler } from "@/modules/booking/patient-cancellation-http";
import { getPatientCancellationService } from "@/modules/booking/patient-server";
import { createPostNotificationDispatcher } from "@/modules/notifications/dispatch";
import { readAuthEnvironment } from "@/platform/env";

const dispatch = createPostNotificationDispatcher(() => getDatabase().db);
export const POST = createPatientCancellationHandler(getPatientCancellationService, () => readAuthEnvironment().APP_URL, async (receipt) => {
  after(async () => {
    await Promise.all([
      dispatch({ appointmentId: receipt.id, event: "appointment_cancelled", channel: "whatsapp" }),
      dispatch({ appointmentId: receipt.id, event: "appointment_cancelled", channel: "email" }),
    ]);
  });
});
