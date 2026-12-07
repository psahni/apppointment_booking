import { createPatientAppointmentsHandler } from "@/modules/booking/patient-appointments";
import { getPatientAppointmentsService } from "@/modules/booking/server";

export const GET = createPatientAppointmentsHandler(getPatientAppointmentsService);
