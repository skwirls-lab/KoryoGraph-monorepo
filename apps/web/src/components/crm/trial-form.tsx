"use client";

import { Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@koryo/ui/components/ui/button";
import { Input } from "@koryo/ui/components/ui/input";
import { Label } from "@koryo/ui/components/ui/label";
import { Textarea } from "@koryo/ui/components/ui/textarea";
import { cn } from "@koryo/ui/lib/utils";
import { submitTrialRequest } from "@/server/public/trial-actions";

interface Ages { age_min: number | null; age_max: number | null }
interface Session extends Ages { id: string; name: string; starts_at: string; program_ids: string[]; spots_left: number | null }
interface Program extends Ages { id: string; name: string }

const fits = (a: Ages, ages: number[]) => ages.every((n) => (a.age_min === null || n >= a.age_min) && (a.age_max === null || n <= a.age_max));
const FIRST_SHOWN = 6;

export function TrialForm({ slug, school, phone, timezone, programs, sessions, utm }: { slug: string; school: string; phone: string | null; timezone: string; programs: Program[]; sessions: Session[]; utm: Record<string, string> }) {
  const [v, setV] = useState({ firstName: "", lastName: "", email: "", phone: "", programId: "", sessionId: "", message: "", website: "" });
  const [who, setWho] = useState<"child" | "me">("child");
  const [kids, setKids] = useState([{ firstName: "", age: "" }]);
  const [smsConsent, setSmsConsent] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ booked: boolean } | null>(null);
  const [pending, start] = useTransition();

  const ages = who === "child" ? kids.map((k) => Number(k.age)).filter((n) => n > 0) : [18];
  const seats = who === "child" ? kids.length : 1;
  const openPrograms = programs.filter((p) => fits(p, ages));
  const programId = openPrograms.some((p) => p.id === v.programId) ? v.programId : "";
  const fitting = new Set(openPrograms.map((p) => p.id));
  const classes = sessions.filter((s) => fits(s, ages) && (programId ? s.program_ids.includes(programId) : !s.program_ids.length || s.program_ids.some((id) => fitting.has(id))) && (s.spots_left === null || s.spots_left >= seats));
  const chosen = classes.find((s) => s.id === v.sessionId);
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const setKid = (i: number, patch: Partial<(typeof kids)[number]>) => setKids(kids.map((k, n) => (n === i ? { ...k, ...patch } : k)));
  const names = who === "child" ? kids.map((k) => k.firstName.trim()).filter(Boolean).join(" and ") : "You";
  const err = (key: string) => (errors[key] ? <p className="text-xs text-danger">{errors[key]}</p> : null);

  if (done) {
    return (
      <div role="status" className="space-y-3 rounded-xl border border-default bg-surface p-6">
        <h2 className="text-xl font-semibold">Thanks, {v.firstName}!</h2>
        {done.booked && chosen ? (
          <>
            <p>{names} {who === "me" || kids.length > 1 ? "are" : "is"} booked for <strong>{chosen.name}</strong>, {when(chosen.starts_at)}.</p>
            <p className="text-sm text-fg-secondary">Wear comfortable clothes, bring water, and come 10 minutes early.</p>
          </>
        ) : <p>{school} will be in touch shortly to set up your trial.</p>}
        {phone ? <p className="text-sm text-fg-secondary">Questions? Call <a href={`tel:${phone}`}>{phone}</a>.</p> : null}
      </div>
    );
  }
  return (
    <form className="space-y-6" noValidate onSubmit={(e) => {
      e.preventDefault();
      setError(null);
      setErrors({});
      start(async () => {
        const r = await submitTrialRequest(slug, { ...v, programId, sessionId: chosen?.id ?? "", smsConsent, children: who === "child" ? kids : [], utm });
        if (r.ok) setDone(r.data);
        else { setError(r.error); setErrors(r.fieldErrors ?? {}); }
      });
    }}>
      <fieldset className="space-y-3">
        <legend className="mb-2 font-semibold">Who wants to train?</legend>
        <div className="grid grid-cols-2 gap-2">
          {([["child", "My child"], ["me", "Me"]] as const).map(([k, label]) => (
            <label key={k} className={cn("flex min-h-12 cursor-pointer items-center justify-center rounded-lg border text-base font-medium has-focus-visible:ring-2 has-focus-visible:ring-ring", who === k ? "border-brand bg-brand-subtle" : "border-default bg-surface")}>
              <input type="radio" name="who" className="sr-only" checked={who === k} onChange={() => setWho(k)} />{label}
            </label>
          ))}
        </div>
        {who === "child" ? kids.map((k, i) => (
          <div key={i} className="grid grid-cols-[1fr_5rem_auto] items-start gap-2">
            <div className="space-y-1"><Label htmlFor={`t-kid-${i}`}>Child&apos;s first name</Label><Input id={`t-kid-${i}`} className="h-11" value={k.firstName} onChange={(e) => setKid(i, { firstName: e.target.value })} autoComplete="off" aria-invalid={Boolean(errors[`children.${i}.firstName`])} />{err(`children.${i}.firstName`)}</div>
            <div className="space-y-1"><Label htmlFor={`t-age-${i}`}>Age</Label><Input id={`t-age-${i}`} className="h-11" inputMode="numeric" value={k.age} onChange={(e) => setKid(i, { age: e.target.value })} aria-invalid={Boolean(errors[`children.${i}.age`])} />{err(`children.${i}.age`)}</div>
            {kids.length > 1 ? <Button type="button" variant="ghost" size="icon" className="mt-6 size-11" aria-label={`Remove ${k.firstName || "child"}`} onClick={() => setKids(kids.filter((_, n) => n !== i))}><X className="size-4" /></Button> : <span />}
          </div>
        )) : null}
        {who === "child" && kids.length < 5 ? <Button type="button" variant="ghost" size="sm" className="gap-1" onClick={() => setKids([...kids, { firstName: "", age: "" }])}><Plus aria-hidden className="size-4" /> Add another child</Button> : null}
      </fieldset>

      {openPrograms.length > 1 ? (
        <fieldset>
          <legend className="mb-2 font-semibold">Interested in</legend>
          <div className="flex flex-wrap gap-2">
            {[{ id: "", name: "Not sure yet" }, ...openPrograms].map((p) => (
              <label key={p.id} className={cn("flex min-h-10 cursor-pointer items-center rounded-full border px-4 text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring", programId === p.id ? "border-brand bg-brand-subtle font-medium" : "border-default bg-surface")}>
                <input type="radio" name="program" className="sr-only" checked={programId === p.id} onChange={() => setV({ ...v, programId: p.id, sessionId: "" })} />{p.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <fieldset>
        <legend className="mb-2 font-semibold">Pick a class</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(showAll ? classes : classes.slice(0, FIRST_SHOWN)).map((s) => (
            <label key={s.id} className={cn("flex min-h-14 cursor-pointer flex-col justify-center rounded-lg border px-3 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring", v.sessionId === s.id ? "border-brand bg-brand-subtle" : "border-default bg-surface")}>
              <input type="radio" name="session" className="sr-only" checked={v.sessionId === s.id} onChange={() => setV({ ...v, sessionId: s.id })} />
              <span className="font-medium">{when(s.starts_at)}</span>
              <span className="text-sm text-fg-secondary">{s.name}{s.spots_left !== null && s.spots_left <= 5 ? ` · ${s.spots_left} spot${s.spots_left === 1 ? "" : "s"} left` : ""}</span>
            </label>
          ))}
          <label className={cn("flex min-h-14 cursor-pointer items-center rounded-lg border px-3 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring", !chosen ? "border-brand bg-brand-subtle" : "border-default bg-surface")}>
            <input type="radio" name="session" className="sr-only" checked={!chosen} onChange={() => setV({ ...v, sessionId: "" })} />
            <span className="font-medium">Contact me to find a time</span>
          </label>
        </div>
        {!showAll && classes.length > FIRST_SHOWN ? <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll(true)}>Show {classes.length - FIRST_SHOWN} more time{classes.length - FIRST_SHOWN === 1 ? "" : "s"}</Button> : null}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 font-semibold">{who === "child" ? "Your details (parent or guardian)" : "Your details"}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="t-first">First name</Label><Input id="t-first" className="h-11" value={v.firstName} onChange={set("firstName")} autoComplete="given-name" aria-invalid={Boolean(errors.firstName)} />{err("firstName")}</div>
          <div className="space-y-1"><Label htmlFor="t-last">Last name</Label><Input id="t-last" className="h-11" value={v.lastName} onChange={set("lastName")} autoComplete="family-name" /></div>
          <div className="space-y-1"><Label htmlFor="t-email">Email</Label><Input id="t-email" className="h-11" type="email" value={v.email} onChange={set("email")} autoComplete="email" aria-invalid={Boolean(errors.email)} />{err("email")}</div>
          <div className="space-y-1"><Label htmlFor="t-phone">Phone</Label><Input id="t-phone" className="h-11" type="tel" value={v.phone} onChange={set("phone")} autoComplete="tel" /></div>
        </div>
        <label className="flex items-start gap-3 text-sm text-fg-secondary">
          <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-(--accent-primary)" checked={smsConsent} onChange={(e) => setSmsConsent(e.target.checked)} />
          <span>Yes, {school} may text me about classes and my trial. Message and data rates may apply. Reply STOP any time to opt out. Texting isn&apos;t required to join.</span>
        </label>
        <div className="space-y-1"><Label htmlFor="t-msg">Anything we should know?</Label><Textarea id="t-msg" value={v.message} onChange={set("message")} rows={2} /></div>
      </fieldset>
      <div aria-hidden className="absolute -left-[9999px]"><label>Website<input tabIndex={-1} autoComplete="off" value={v.website} onChange={set("website")} /></label></div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" size="lg" disabled={pending} className="h-12 w-full text-base">{pending ? "Sending…" : chosen ? "Book my free class" : "Request my trial"}</Button>
    </form>
  );
}
