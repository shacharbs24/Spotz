"use client";

import Link from "next/link";
import { QueryFailure } from "@/components/ui/QueryFailure";
import { trpc } from "@/trpc/client";

export function WhatsAppReminderSettings() {
  const utils = trpc.useUtils();
  const profile = trpc.me.getProfile.useQuery();
  const update = trpc.me.setWhatsAppReminders.useMutation({
    onSuccess: ({ status }) =>
      utils.me.getProfile.setData(
        undefined,
        (current) => current && { ...current, whatsappReminderStatus: status },
      ),
  });
  const enabled = profile.data?.whatsappReminderStatus === "enabled";

  return (
    <section
      id="whatsapp-reminders"
      aria-labelledby="whatsapp-reminders-heading"
      className="grid gap-3 scroll-mt-6 rounded-xl border border-line bg-surface-raised p-4 sm:p-5"
    >
      <div>
        <h2
          id="whatsapp-reminders-heading"
          className="text-lg font-semibold text-ink"
        >
          תזכורות ב־WhatsApp
        </h2>
        <p className="mt-1 text-sm leading-6 text-ink-muted">
          תזכורת מ־Spotz לפני תור, למספר הטלפון שבפרופיל.
        </p>
      </div>
      {profile.isError && !profile.data ? (
        <QueryFailure
          message="לא הצלחנו לטעון את העדפת התזכורות."
          retrying={profile.isFetching}
          onRetry={() => void profile.refetch()}
        />
      ) : profile.data ? (
        <>
          <p
            className="text-sm font-medium text-ink"
            role={update.isSuccess ? "status" : undefined}
          >
            {enabled ? "תזכורות פעילות" : "תזכורות כבויות"}
          </p>
          {update.error && (
            <p role="alert" className="text-sm text-danger">
              {update.error.message}
            </p>
          )}
          {profile.data.phone ? (
            <button
              type="button"
              disabled={update.isPending}
              onClick={() => update.mutate({ enabled: !enabled })}
              className="min-h-11 justify-self-start rounded-lg border border-line px-4 text-sm font-semibold text-owner hover:bg-owner-soft disabled:opacity-60"
            >
              {update.isPending
                ? "מעדכנים…"
                : enabled
                  ? "הפסקת תזכורות"
                  : "הפעלת תזכורות ב־WhatsApp"}
            </button>
          ) : (
            <Link
              href="/onboarding"
              className="min-h-11 justify-self-start font-semibold text-owner underline underline-offset-4"
            >
              הוספת טלפון לפרופיל
            </Link>
          )}
        </>
      ) : (
        <p role="status" className="text-sm text-ink-muted">
          טוענים את ההעדפה…
        </p>
      )}
    </section>
  );
}
