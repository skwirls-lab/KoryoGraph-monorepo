"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@koryo/ui/components/ui/button";
import { Input } from "@koryo/ui/components/ui/input";
import { Label } from "@koryo/ui/components/ui/label";
import type { SettingsGroup } from "@/lib/school-settings";
import { saveSchoolSettings } from "@/server/actions/school-settings";

const useSave = () => {
  const [pending, start] = useTransition();
  const save = (group: SettingsGroup, input: Record<string, unknown>) => start(async () => {
    const r = await saveSchoolSettings(group, input);
    if (r.ok) toast.success("Saved"); else toast.error(r.error);
  });
  return { pending, save };
};
const card = "max-w-2xl space-y-4 rounded-xl border border-default bg-surface p-5";

function Choice<T extends string>({ name, legend, value, onChange, options }: { name: string; legend: string; value: T; onChange: (v: T) => void; options: { value: T; label: string; hint: string }[] }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 font-semibold">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex cursor-pointer items-start gap-3 rounded-lg border border-default p-3 has-checked:border-brand">
          <input type="radio" name={name} className="mt-1 size-4 accent-(--accent-primary)" checked={value === o.value} onChange={() => onChange(o.value)} />
          <span><span className="block font-medium">{o.label}</span><span className="text-sm text-fg-secondary">{o.hint}</span></span>
        </label>
      ))}
    </fieldset>
  );
}

export function CheckInRulesForm({ enforce }: { enforce: "warn" | "block" }) {
  const [v, setV] = useState(enforce);
  const { pending, save } = useSave();
  return (
    <form className={card} onSubmit={(e) => { e.preventDefault(); save("attendance", { enforce: v }); }}>
      <Choice name="enforce" legend="When a membership doesn't cover the class" value={v} onChange={setV} options={[
        { value: "warn", label: "Let them in and flag it", hint: "The kiosk checks them in and asks them to stop by the desk. Staff see the reason on the roster and dashboard." },
        { value: "block", label: "Stop at the kiosk", hint: "The kiosk sends them to the front desk without saying why. Staff can still check anyone in." },
      ]} />
      <p className="text-sm text-fg-secondary">This covers ended, paused or suspended memberships, weekly limits, used-up class packs and programs not in the plan. A payment that is only past due never stops anyone.</p>
      <Button type="submit" disabled={pending}>Save</Button>
    </form>
  );
}

export function TextingForm({ smsNumber, alertEmail }: { smsNumber: string; alertEmail: string }) {
  const [n, setN] = useState(smsNumber);
  const [email, setEmail] = useState(alertEmail);
  const { pending, save } = useSave();
  return (
    <div className="space-y-4">
      <form className={card} onSubmit={(e) => { e.preventDefault(); save("texting", { sms_number: n }); }}>
        <div className="space-y-1"><Label htmlFor="s-num">Your school&apos;s texting number</Label><Input id="s-num" type="tel" value={n} placeholder="+1 555 010 3300" onChange={(e) => setN(e.target.value)} /></div>
        <p className="text-sm text-fg-secondary">Each school needs its own number, so replies reach you. In the US the number must also be registered with the carriers in your school&apos;s legal name (A2P 10DLC), or texts may be blocked.</p>
        <Button type="submit" disabled={pending}>Save number</Button>
      </form>
      <form className={card} onSubmit={(e) => { e.preventDefault(); save("leads", { alert_email: email }); }}>
        <div className="space-y-1"><Label htmlFor="s-alert">Email new trial requests to</Label><Input id="s-alert" type="email" value={email} placeholder="front-desk@yourschool.com" onChange={(e) => setEmail(e.target.value)} /></div>
        <p className="text-sm text-fg-secondary">The family gets an automatic reply either way, and a task appears on your dashboard.</p>
        <Button type="submit" disabled={pending}>Save email</Button>
      </form>
    </div>
  );
}

export function PrivacyForm(initial: { audio_days: number; video_days: number; transcript_days: number }) {
  const [v, setV] = useState({ audio_days: String(initial.audio_days), video_days: String(initial.video_days), transcript_days: String(initial.transcript_days) });
  const { pending, save } = useSave();
  const field = (k: keyof typeof v, label: string, hint: string) => (
    <div className="space-y-1">
      <Label htmlFor={`p-${k}`}>{label}</Label>
      <div className="flex items-center gap-2"><Input id={`p-${k}`} className="w-24" inputMode="numeric" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /><span className="text-sm">days</span></div>
      <p className="text-sm text-fg-secondary">{hint}</p>
    </div>
  );
  return (
    <form className={card} onSubmit={(e) => { e.preventDefault(); save("privacy", Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Number(x)]))); }}>
      {field("audio_days", "Class recordings and voice notes", "The audio itself. It's only needed until it has been transcribed (1 to 90).")}
      {field("transcript_days", "Transcripts", "The words from a recording. Approved notes and sign-offs stay on the student's record (7 to 365).")}
      {field("video_days", "Practice videos", "Students' clips and the still frames taken from them. The instructor's feedback stays (7 to 365).")}
      <Button type="submit" disabled={pending}>Save</Button>
    </form>
  );
}
