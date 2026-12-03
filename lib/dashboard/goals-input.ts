import { z } from "zod";

// The goals an admin writes (Översikt → Mål). Goals are made by people (0095): Simon Says never
// proposes a set; this is only what the browser sends back, validated again on the server.

export const MAX_GOALS = 5;
export const GOAL_TITLE_MAX = 80;
export const GOAL_WHY_MAX = 240;

/** One goal as the admin saves it (the browser sends these back; validated again). */
export const GoalSchema = z.object({
  title: z.string().transform((s) => s.normalize("NFC").replace(/\s+/g, " ").trim()).pipe(z.string().min(1).max(GOAL_TITLE_MAX)),
  why: z
    .string()
    .nullish()
    .transform((s) => (s ?? "").normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(z.string().max(GOAL_WHY_MAX))
    .transform((s) => s || null),
});
export const GoalsSchema = z.array(GoalSchema).max(MAX_GOALS);
export type Goal = z.infer<typeof GoalSchema>;
