import { z } from "zod";

const noControlChars = (value: string) =>
  !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);

export const visitTypeInputSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim()
    .min(1, "Enter a visit type name.")
    .max(80, "Visit type names must be 80 characters or fewer.")
    .refine(noControlChars, "Use a visit type name without control characters."),
  description: z.string().trim()
    .max(200, "Visit type descriptions must be 200 characters or fewer.")
    .refine(noControlChars, "Use a description without control characters.")
    .default(""),
  feeLabel: z.string().trim()
    .max(40, "Fee labels must be 40 characters or fewer.")
    .refine(noControlChars, "Use a fee label without control characters.")
    .default(""),
  durationMinutes: z.number({ error: "Enter visit duration as a number." })
    .int("Visit duration must be a whole number.")
    .min(5, "Visit duration must be at least 5 minutes.")
    .max(240, "Visit duration must be at most 240 minutes."),
  sortOrder: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});

export const saveVisitTypesSchema = z.object({
  visitTypes: z.array(visitTypeInputSchema)
    .min(1, "Add at least one visit type.")
    .max(20, "Use up to 20 visit types."),
}).superRefine((value, ctx) => {
  const active = value.visitTypes.filter((item) => item.isActive);
  if (active.length === 0) {
    ctx.addIssue({ code: "custom", path: ["visitTypes"], message: "Keep at least one active visit type." });
  }
  const defaults = value.visitTypes.filter((item) => item.isDefault);
  if (defaults.length !== 1) {
    ctx.addIssue({ code: "custom", path: ["visitTypes"], message: "Choose exactly one default visit type." });
  } else if (!defaults[0].isActive) {
    ctx.addIssue({ code: "custom", path: ["visitTypes"], message: "The default visit type must be active." });
  }
  const seenIds = new Set<string>();
  for (const item of value.visitTypes) {
    if (!item.id) continue;
    if (seenIds.has(item.id)) {
      ctx.addIssue({ code: "custom", path: ["visitTypes"], message: "Each visit type must appear at most once." });
      break;
    }
    seenIds.add(item.id);
  }
  const seenActiveNames = new Set<string>();
  for (const item of active) {
    const key = item.name.toLowerCase();
    if (seenActiveNames.has(key)) {
      ctx.addIssue({ code: "custom", path: ["visitTypes"], message: "Active visit types must have unique names." });
      break;
    }
    seenActiveNames.add(key);
  }
});

export type VisitTypeInput = z.infer<typeof visitTypeInputSchema>;
export type VisitType = Omit<VisitTypeInput, "id"> & { id: string };
export type VisitTypeSummary = Pick<VisitType, "id" | "name" | "description" | "feeLabel" | "durationMinutes" | "sortOrder" | "isDefault">;

export function formatVisitTypeMeta(visitType: { durationMinutes: number; feeLabel?: string | null }) {
  const duration = `${visitType.durationMinutes} min`;
  const fee = visitType.feeLabel?.trim();
  return fee ? `${duration} · ${fee}` : duration;
}
