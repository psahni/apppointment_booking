import { createPatientAuthHandler, patientCodesAvailable } from "@/modules/identity/patient-http";
import { getWebPatientAuth } from "@/modules/identity/server";

const handle = createPatientAuthHandler(getWebPatientAuth, () => getWebPatientAuth().options.baseURL, () => patientCodesAvailable());
export const POST = handle;
export const GET = handle;
