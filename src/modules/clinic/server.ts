import "server-only";
import { getDatabase } from "@/db/server";
import { getIdentity } from "@/modules/identity/server";
import { createClinicService } from "./service";
import { createVisitTypesService } from "./visit-types";

export function getClinicService() {
  return createClinicService(getDatabase().db, getIdentity().access);
}

export function getVisitTypesService() {
  return createVisitTypesService(getDatabase().db, getIdentity().access);
}
