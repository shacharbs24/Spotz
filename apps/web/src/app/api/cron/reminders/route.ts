import { sendDueAppointmentReminders } from "@spotz/api/reminders";

// Server-only; touches the DB + external API, never cached.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cron endpoint that dispatches 24h WhatsApp reminders.
 *
 *   Authorization: Bearer ${CRON_SECRET} or ${REMINDER_SCHEDULER_SECRET}
 *   ?dryRun=1                              (optional — report without sending)
 *
 * Accepts GET or POST so it works with most cron providers.
 */
async function handle(req: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  const schedulerSecret = process.env.REMINDER_SCHEDULER_SECRET;
  if (!cronSecret && !schedulerSecret) {
    return Response.json(
      { error: "Reminder authentication is not configured" },
      { status: 500 },
    );
  }

  const authorization = req.headers.get("authorization");
  const isScheduler =
    schedulerSecret && authorization === `Bearer ${schedulerSecret}`;
  const isInternal =
    !isScheduler && cronSecret && authorization === `Bearer ${cronSecret}`;
  if (!isInternal && !isScheduler) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = new URL(req.url).searchParams.get("dryRun") === "1";

  try {
    const { results, ...summary } = await sendDueAppointmentReminders({ dryRun });
    // One-line run summary so skipped/failed sends are visible in cron logs
    // instead of being silent.
    console.log(
      `[reminders]${dryRun ? " (dry-run)" : ""} attempted=${summary.considered} sent=${summary.sent} retried=${summary.retried} skipped=${summary.skipped} failed=${summary.failed} duplicates=${summary.duplicates}`,
    );
    return Response.json(isInternal ? { ...summary, results } : summary);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Run failed";
    return Response.json(
      { error: isInternal ? message : "Reminder dispatch failed" },
      { status: 500 },
    );
  }
}

export { handle as GET, handle as POST };
