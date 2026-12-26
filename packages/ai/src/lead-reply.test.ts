import { describe, expect, it } from "vitest";
import { checkLeadReply, leadReply, type LeadReplyInput, type LeadReplyOutput } from "./index";

const input = (text: string, extra: Partial<LeadReplyInput> = {}): LeadReplyInput => ({ ...(leadReply.examples?.[0] as LeadReplyInput), conversation: [{ from: "them", text }], ...extra });
const out = (o: Partial<LeadReplyOutput>): LeadReplyOutput => ({ reply: "Would Tuesday at 4:45 suit you?", book: null, handoff: false, handoffReason: null, ...o });

describe("what code guarantees about a drafted reply to a lead", () => {
  it("passes an ordinary answer, and a booking of a class that was offered", () => {
    expect(checkLeadReply(input("Do you have kids classes?"), out({}))).toEqual({ body: "Would Tuesday at 4:45 suit you?", sessionRef: null, handoff: null });
    expect(checkLeadReply(input("Tuesday works"), out({ reply: "You're booked for Tuesday at 4:45!", book: "A" }))).toMatchObject({ sessionRef: "A", handoff: null });
  });
  it("sends sensitive subjects to a person whatever the model wrote", () => {
    for (const t of ["He has asthma, is that ok?", "I want a refund", "She was hurt last time", "Can I speak to a real person?", "My son is autistic", "Can I talk, is the owner in?"]) {
      const r = checkLeadReply(input(t), out({ reply: "No problem at all!", book: "A" }));
      expect(r.handoff, t).toMatch(/They mentioned/);
      expect(r.sessionRef).toBeNull();
      expect(r.body).not.toContain("No problem");
    }
  });
  it("only quotes prices the school has written down", () => {
    const docs = [{ title: "Pricing", text: "Youth classes are $149 a month. Trial week: $ 19.99." }];
    expect(checkLeadReply(input("How much?"), out({ reply: "It's $149 a month." }), ).handoff).toMatch(/\$149/);
    expect(checkLeadReply(input("How much?", { documents: docs }), out({ reply: "It's $149 a month, or $19.99 for a trial week." })).handoff).toBeNull();
    expect(checkLeadReply(input("How much?", { documents: docs }), out({ reply: "It's $14 a month." })).handoff).toMatch(/\$14/);
    expect(checkLeadReply(input("How much?", { documents: docs }), out({ reply: "It's 149 dollars a month." })).handoff).toBeNull();
    expect(checkLeadReply(input("How much?", { documents: docs }), out({ reply: "It's $99 a month." })).handoff).toMatch(/\$99/);
  });
  it("never books an unknown class, claims a booking it didn't make, or sends a link", () => {
    expect(checkLeadReply(input("ok"), out({ book: "Z" })).handoff).toMatch(/isn't open/);
    expect(checkLeadReply(input("ok"), out({ reply: "You're all set for Tuesday!" })).handoff).toMatch(/none was/);
    expect(checkLeadReply(input("ok", { trialBooked: "Youth on Tuesday" }), out({ reply: "Yes, you're booked for Tuesday." })).handoff).toBeNull();
    expect(checkLeadReply(input("ok"), out({ reply: "Sign up at https://example.com" })).handoff).toMatch(/link/);
  });
  it("keeps the model's own judgement to hand over", () => {
    expect(checkLeadReply(input("Do you do birthday parties for 60?"), out({ handoff: true, handoffReason: "Big party" })).handoff).toBe("Big party");
  });
});
