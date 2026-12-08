"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { trpc } from "@/trpc/client";
import type { AppointmentStatus } from "@spotz/api/schemas/appointment";

interface ConfirmActionsProps {
  appointmentId: string;
  token: string;
  initialStatus: AppointmentStatus;
  initialArrivalConfirmed: boolean;
}

export function ConfirmActions({
  appointmentId,
  token,
  initialStatus,
  initialArrivalConfirmed,
}: ConfirmActionsProps) {
  const [result, setResult] = useState<"CONFIRMED" | "CANCELLED" | null>(null);

  const update = trpc.public.updateAppointmentStatusPublic.useMutation({
    onSuccess: (res) =>
      setResult(res.arrivalConfirmed ? "CONFIRMED" : "CANCELLED"),
  });

  // Arrival is confirmed independently of status, so an auto-approved (already
  // CONFIRMED) appointment still shows the buttons until the client taps them.
  const arrivalConfirmed = result === "CONFIRMED" || initialArrivalConfirmed;
  const cancelled = result === "CANCELLED" || initialStatus === "CANCELLED";

  if (arrivalConfirmed) {
    return (
      <Outcome
        tone="success"
        icon="✓"
        title="תודה! אישרת את הגעתך"
        subtitle="נתראה בקרוב 🙂"
      />
    );
  }
  if (cancelled) {
    return (
      <Outcome
        tone="danger"
        icon="✕"
        title="התור בוטל"
        subtitle="תודה שעדכנת אותנו."
      />
    );
  }
  if (initialStatus === "COMPLETED") {
    return <Outcome tone="muted" icon="✓" title="התור כבר הושלם" />;
  }

  return (
    <div className="flex flex-col gap-3">
      {update.error && (
        <p
          role="alert"
          className="rounded-xl bg-danger-soft px-4 py-3 text-center text-sm text-danger"
        >
          {update.error.message}
        </p>
      )}

      <button
        type="button"
        disabled={update.isPending}
        onClick={() =>
          update.mutate({ appointmentId, token, status: "CONFIRMED" })
        }
        className="w-full cursor-pointer rounded-2xl bg-success px-6 py-4 text-base font-semibold text-white transition-transform duration-200 hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-60"
      >
        אני מגיע
      </button>

      <button
        type="button"
        disabled={update.isPending}
        onClick={() =>
          update.mutate({ appointmentId, token, status: "CANCELLED" })
        }
        className="w-full cursor-pointer rounded-2xl border border-danger/40 bg-danger-soft px-6 py-4 text-base font-semibold text-danger transition-colors duration-200 hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
      >
        ביטול תור
      </button>
    </div>
  );
}

interface OutcomeProps {
  tone: "success" | "danger" | "muted";
  icon: string;
  title: string;
  subtitle?: string;
}

export function ReminderOptOut({
  appointmentId,
  token,
  canUnsubscribe,
}: {
  appointmentId: string;
  token: string;
  canUnsubscribe: boolean;
}) {
  const utils = trpc.useUtils();
  const unsubscribe = trpc.public.unsubscribeWhatsAppReminder.useMutation({
    onSuccess: () => void utils.me.getProfile.invalidate(),
  });

  return (
    <div className="mt-4 grid gap-2 border-t border-line pt-3 text-center text-sm">
      {unsubscribe.isSuccess ? (
        <p role="status" className="font-medium text-success">
          תזכורות WhatsApp מ־Spotz הופסקו.
        </p>
      ) : canUnsubscribe ? (
        <button
          type="button"
          disabled={unsubscribe.isPending}
          onClick={() => unsubscribe.mutate({ appointmentId, token })}
          className="min-h-11 justify-self-center rounded-lg px-3 font-medium text-owner underline underline-offset-4 disabled:opacity-60"
        >
          {unsubscribe.isPending
            ? "מפסיקים תזכורות…"
            : "הפסקת תזכורות WhatsApp מ־Spotz"}
        </button>
      ) : null}
      {unsubscribe.error && (
        <p role="alert" className="text-danger">
          {unsubscribe.error.message}
        </p>
      )}
      {(!canUnsubscribe || unsubscribe.isError) && (
        <Link
          href="/#whatsapp-reminders"
          className="inline-flex min-h-11 items-center justify-self-center rounded-lg px-3 font-medium text-owner underline underline-offset-4"
        >
          ניהול תזכורות באזור האישי
        </Link>
      )}
    </div>
  );
}

function Outcome({ tone, icon, title, subtitle }: OutcomeProps): ReactNode {
  const circle =
    tone === "success"
      ? "bg-success-soft text-success"
      : tone === "danger"
        ? "bg-danger-soft text-danger"
        : "bg-line text-ink-muted";

  return (
    <div className="flex flex-col items-center gap-4 py-2 text-center">
      <div
        className={`flex h-16 w-16 items-center justify-center rounded-full text-3xl ${circle}`}
      >
        {icon}
      </div>
      <h2 className="text-xl font-semibold text-ink">{title}</h2>
      {subtitle && <p className="text-sm text-ink-muted">{subtitle}</p>}
    </div>
  );
}
