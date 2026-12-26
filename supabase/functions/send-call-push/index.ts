import { withSupabase } from "npm:@supabase/server@^1";
import webpush from "npm:web-push@3.6.7";

type CallWebhook = {
  type?: string;
  table?: string;
  schema?: string;
  record?: {
    id?: string;
    caller_id?: string;
    callee_id?: string;
    call_type?: string;
    status?: string;
  };
};

export default {
  fetch: withSupabase({ auth: "secret" }, async (req, ctx) => {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const payload = await req.json() as CallWebhook;
  const call = payload.record;

  if (
    payload.type !== "INSERT" ||
    payload.schema !== "public" ||
    payload.table !== "call_sessions" ||
    !call?.id ||
    !call.callee_id ||
    call.status !== "ringing"
  ) {
    return Response.json({ ignored: true });
  }

  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const subject = Deno.env.get("VAPID_SUBJECT") || "https://prof-cal-app.vercel.app";

  if (!publicKey || !privateKey) {
    console.error("VAPID keys are not configured.");
    return Response.json({ error: "Push service is not configured." }, { status: 500 });
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);

  const { data: rows, error } = await ctx.supabaseAdmin
    .from("push_subscriptions")
    .select("id, subscription")
    .eq("user_id", call.callee_id);

  if (error) {
    console.error("Could not load push subscriptions:", error.message);
    return Response.json({ error: "Could not load push subscriptions." }, { status: 500 });
  }

  const kind = call.call_type === "video" ? "video" : "voice";
  const message = JSON.stringify({
    title: "Prof Cal — Incoming " + kind + " call",
    body: "You have an incoming " + kind + " call. Tap to open Prof Cal.",
    tag: "profcal-call-" + call.id,
    url: "/"
  });

  const results = await Promise.all((rows || []).map(async row => {
    try {
      await webpush.sendNotification(row.subscription, message, { TTL: 60 });
      return { ok: true };
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await ctx.supabaseAdmin.from("push_subscriptions").delete().eq("id", row.id);
      }
      console.error("Push delivery failed:", statusCode || error);
      return { ok: false };
    }
  }));

  return Response.json({
    sent: results.filter(result => result.ok).length,
    failed: results.filter(result => !result.ok).length
  });
  }),
};
