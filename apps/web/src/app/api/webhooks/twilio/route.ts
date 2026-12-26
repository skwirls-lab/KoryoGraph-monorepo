import { verifyTwilio } from "@koryo/comms/webhooks";
import { createServiceClient } from "@koryo/db/service";
import { NextResponse, type NextRequest } from "next/server";
import { logger } from "@/server/log";

export const dynamic = "force-dynamic";

const TWIML_OK = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

/**
 * Twilio webhooks (signature-verified): delivery status callbacks update `communications`; inbound SMS goes to
 * `inbound_sms`, which finds the school, honours STOP/START, and files the text in the family's conversation.
 * Twilio itself sends the STOP/HELP confirmations.
 */
export async function POST(request: NextRequest) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return NextResponse.json({ error: "Twilio is not configured" }, { status: 503 });
  const params = Object.fromEntries(new URLSearchParams(await request.text())) as Record<string, string>;
  const publicUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? request.nextUrl.origin}${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (!verifyTwilio(token, publicUrl, params, request.headers.get("x-twilio-signature"))) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }
  const db = createServiceClient();
  const log = logger().child({ webhook: "twilio" });

  if (params.MessageStatus && params.MessageSid && !params.Body) {
    const status = params.MessageStatus === "delivered" ? "delivered" : ["failed", "undelivered"].includes(params.MessageStatus) ? "failed" : null;
    if (status) await db.from("communications").update({ status, error: params.ErrorCode ? `Twilio ${params.ErrorCode}` : null }).eq("provider_message_id", params.MessageSid);
    return new NextResponse(TWIML_OK, { headers: { "content-type": "text/xml" } });
  }

  const { data, error } = await db.rpc("inbound_sms", { p_to: params.To ?? "", p_from: params.From ?? "", p_body: params.Body ?? "", p_sid: params.MessageSid ?? "" });
  if (error) {
    // A 5xx makes Twilio retry; the function is idempotent per MessageSid.
    log.error({ err: error.message }, "inbound SMS failed");
    return NextResponse.json({ error: "try again" }, { status: 500 });
  }
  const r = data as { ok: boolean; opt?: string };
  if (!r.ok) log.warn({ to: params.To }, "inbound SMS to an unmapped number");
  else if (r.opt) log.info({ opt: r.opt }, "SMS consent changed by text");
  return new NextResponse(TWIML_OK, { headers: { "content-type": "text/xml" } });
}
