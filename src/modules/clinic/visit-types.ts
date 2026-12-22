import "server-only";
import { and, asc, eq } from "drizzle-orm";
import type { ApplicationDatabase } from "@/db/connection";
import { doctorProfile, visitTypes } from "@/db/schema/clinic";
import type { ClinicPrincipal } from "@/modules/identity/access";
import { SchedulingError } from "@/modules/scheduling/models";
import { saveVisitTypesSchema, type VisitType, type VisitTypeSummary } from "./visit-types-model";

type AdminAccess = { requireAdminAccess(headers: Headers): Promise<ClinicPrincipal> };

function toVisitType(row: typeof visitTypes.$inferSelect): VisitType {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    feeLabel: row.feeLabel,
    durationMinutes: row.durationMinutes,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    isDefault: row.isDefault,
  };
}

export async function readVisitTypes(db: Pick<ApplicationDatabase, "select">): Promise<VisitType[]> {
  const rows = await db.select().from(visitTypes)
    .where(eq(visitTypes.doctorId, 1))
    .orderBy(asc(visitTypes.sortOrder), asc(visitTypes.createdAt), asc(visitTypes.id));
  return rows.map(toVisitType);
}

export async function readActiveVisitTypes(db: Pick<ApplicationDatabase, "select">): Promise<VisitTypeSummary[]> {
  const rows = await db.select().from(visitTypes)
    .where(and(eq(visitTypes.doctorId, 1), eq(visitTypes.isActive, true)))
    .orderBy(asc(visitTypes.sortOrder), asc(visitTypes.createdAt), asc(visitTypes.id));
  return rows.map(({ id, name, description, feeLabel, durationMinutes, sortOrder, isDefault }) => ({
    id, name, description, feeLabel, durationMinutes, sortOrder, isDefault,
  }));
}

export function createVisitTypesService(db: ApplicationDatabase, access: AdminAccess, clock = () => new Date()) {
  async function list(headers: Headers): Promise<VisitType[]> {
    await access.requireAdminAccess(headers);
    return readVisitTypes(db);
  }

  async function save(headers: Headers, input: unknown): Promise<VisitType[]> {
    await access.requireAdminAccess(headers);
    const parsed = saveVisitTypesSchema.parse(input);
    return db.transaction(async (tx) => {
      // Share the singleton doctor lock with clinic settings, availability, and bookings.
      const [doctor] = await tx.select({ id: doctorProfile.id }).from(doctorProfile)
        .where(eq(doctorProfile.id, 1)).for("update");
      if (!doctor) {
        throw new SchedulingError(409, "Save clinic settings before managing visit types.");
      }

      const existing = await tx.select({ id: visitTypes.id }).from(visitTypes).where(eq(visitTypes.doctorId, 1));
      const existingIds = new Set(existing.map((row) => row.id));
      for (const item of parsed.visitTypes) {
        if (item.id && !existingIds.has(item.id)) {
          throw new SchedulingError(400, "One of the visit types no longer exists. Reload clinic settings and try again.");
        }
      }

      const now = clock();
      const submittedIds = new Set(parsed.visitTypes.map((item) => item.id).filter((id): id is string => Boolean(id)));

      // Clear the previous default before updating rows so switching defaults never trips visit_type_single_default.
      await tx.update(visitTypes).set({ isDefault: false, updatedAt: now }).where(eq(visitTypes.doctorId, 1));

      // Preserve historical appointments by soft-deactivating any omitted existing row instead of deleting it.
      for (const row of existing) {
        if (!submittedIds.has(row.id)) {
          await tx.update(visitTypes)
            .set({ isActive: false, isDefault: false, updatedAt: now })
            .where(and(eq(visitTypes.id, row.id), eq(visitTypes.doctorId, 1)));
        }
      }

      for (let index = 0; index < parsed.visitTypes.length; index++) {
        const item = parsed.visitTypes[index];
        if (item.id) {
          await tx.update(visitTypes).set({
            name: item.name,
            description: item.description,
            feeLabel: item.feeLabel,
            durationMinutes: item.durationMinutes,
            sortOrder: index,
            isActive: item.isActive,
            isDefault: item.isDefault,
            updatedAt: now,
          }).where(and(eq(visitTypes.id, item.id), eq(visitTypes.doctorId, 1)));
        } else {
          await tx.insert(visitTypes).values({
            doctorId: 1,
            name: item.name,
            description: item.description,
            feeLabel: item.feeLabel,
            durationMinutes: item.durationMinutes,
            sortOrder: index,
            isActive: item.isActive,
            isDefault: item.isDefault,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const defaultType = parsed.visitTypes.find((item) => item.isDefault)!;
      await tx.update(doctorProfile)
        .set({ durationMinutes: defaultType.durationMinutes })
        .where(eq(doctorProfile.id, 1));

      return readVisitTypes(tx);
    });
  }

  return { list, save };
}
