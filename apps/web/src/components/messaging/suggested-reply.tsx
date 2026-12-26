"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@koryo/ui/components/ui/badge";
import { Button } from "@koryo/ui/components/ui/button";
import { LeadReplyEditor } from "@/components/approvals/approval-queue";
import type { LeadReplyPayload } from "@/lib/approvals";
import { decideApproval } from "@/server/actions/approvals";

/** The front desk agent's draft for this conversation: send it, change it first, or write your own below. */
export function SuggestedReply({ id, payload, note, fixture }: { id: string; payload: LeadReplyPayload; note: string | null; fixture: boolean }) {
  const [v, setV] = useState(payload);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <section aria-labelledby="suggested-h" className="space-y-3 rounded-xl border border-primary/40 bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="suggested-h" className="font-semibold">Suggested reply</h2>
        {fixture ? <Badge variant="secondary">dev fixture</Badge> : null}
        {payload.handoff && note ? <span className="text-sm text-warning">{note}</span> : null}
      </div>
      <LeadReplyEditor id={id} value={v} onChange={setV} />
      <Button disabled={pending || v.body.trim().length < 2} onClick={() => start(async () => {
        const r = await decideApproval({ id, decision: "approved", payload: v });
        if (!r.ok) toast.error(r.error);
        else if (r.data.result && !r.data.result.ok) toast.error(r.data.result.error);
        else toast.success(r.data.result?.summary ?? "Sent");
        router.refresh();
      })}>{payload.session_id ? "Book and send" : "Send"}</Button>
    </section>
  );
}
