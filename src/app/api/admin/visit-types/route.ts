import { getVisitTypesService } from "@/modules/clinic/server";
import { createVisitTypesHandler } from "@/modules/clinic/visit-types-http";
import { getIdentity } from "@/modules/identity/server";

const handler = createVisitTypesHandler(getVisitTypesService, () => getIdentity().staff.options.baseURL);
export const GET = handler;
export const PUT = handler;
