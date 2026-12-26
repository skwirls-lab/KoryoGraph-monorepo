import { z } from "zod";

/** School settings by group (tenants.settings). Defaults live here so jobs, pages and forms agree. */
export const SCHOOL_SETTINGS = {
  attendance: z.object({ enforce: z.enum(["warn", "block"]) }).partial(),
  leads: z.object({ alert_email: z.email({ error: "Enter a valid email" }).or(z.literal("")) }).partial(),
  texting: z.object({ sms_number: z.string().trim().transform((v) => { const d = v.replace(/[^\d+]/g, ""); return /^\d{10}$/.test(d) ? `+1${d}` : /^1\d{10}$/.test(d) ? `+${d}` : d; }) }),
  privacy: z.object({
    audio_days: z.number().int().min(1).max(90),
    video_days: z.number().int().min(7).max(365),
    transcript_days: z.number().int().min(7).max(365),
  }).partial(),
  ai: z.object({ narratives: z.enum(["approve", "auto"]), lead_replies: z.enum(["off", "approve", "auto"]) }).partial(),
} as const;
export type SettingsGroup = keyof typeof SCHOOL_SETTINGS;

export const DEFAULTS = {
  attendance: { enforce: "warn" },
  privacy: { audio_days: 7, video_days: 90, transcript_days: 60 },
  ai: { narratives: "approve", lead_replies: "approve" },
} as const;

type Raw = Record<string, unknown> | null | undefined;
const group = (settings: unknown, key: string): Record<string, unknown> => ((settings as Raw)?.[key] as Record<string, unknown> | undefined) ?? {};

export const attendanceSettings = (settings: unknown): { enforce: "warn" | "block" } => ({ enforce: group(settings, "attendance").enforce === "block" ? "block" : "warn" });
export const leadSettings = (settings: unknown): { alert_email: string } => ({ alert_email: String(group(settings, "leads").alert_email ?? "") });
export const privacySettings = (settings: unknown): { audio_days: number; video_days: number; transcript_days: number } => {
  const g = group(settings, "privacy");
  const n = (k: keyof typeof DEFAULTS.privacy) => (typeof g[k] === "number" ? (g[k] as number) : DEFAULTS.privacy[k]);
  return { audio_days: n("audio_days"), video_days: n("video_days"), transcript_days: n("transcript_days") };
};
export const narrativeMode = (settings: unknown): "approve" | "auto" => (group(settings, "ai").narratives === "auto" ? "auto" : "approve");
export const leadReplyMode = (settings: unknown): "off" | "approve" | "auto" => {
  const v = group(settings, "ai").lead_replies;
  return v === "off" || v === "auto" ? v : DEFAULTS.ai.lead_replies;
};
