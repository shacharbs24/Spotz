import { eq, and, asc, desc, gte, lt } from "drizzle-orm";
import { z } from "zod";
import { DateTime } from "luxon";
import { TRPCError } from "@trpc/server";
import { db, tables } from "@spotz/db";
import { router, protectedProcedure } from "../trpc";
import { getOwnerApprovalContactPhone } from "../services/owner-approval";
import { normalizeIsraeliPhone } from "../lib/phone";
import {
  getWhatsAppReminderStatus,
  reminderPreferenceValues,
} from "../lib/whatsapp-reminder-preference";
import { updateProfileSchema } from "../schemas/profile";

const PAST_PAGE_SIZE = 10;

/** Clients may not self-cancel within this many hours of the appointment. */
const CANCELLATION_WINDOW_HOURS = 24;

/** Shared select shape for a client's appointment row (joined). */
const appointmentSelect = {
  id: tables.appointments.id,
  startAt: tables.appointments.startAt,
  endAt: tables.appointments.endAt,
  status: tables.appointments.status,
  priceCentsSnapshot: tables.appointments.priceCentsSnapshot,
  serviceName: tables.services.name,
  staffName: tables.staffMembers.name,
  businessName: tables.businesses.name,
  businessPhone: tables.businesses.phone,
  timezone: tables.businesses.timezone,
  reviewId: tables.reviews.id, // left-joined → null when not reviewed
} as const;

export const meRouter = router({
  /** Current user's role + name + phone (used to branch the home page and
   * pre-fill the booking form). Reads the request-scoped `ctx.user` loaded once
   * in createClerkContext — no per-procedure re-query. */
  getProfile: protectedProcedure.query(({ ctx }) => {
    const user = ctx.user;
    return user
      ? {
          role: user.role,
          fullName: user.fullName,
          phone: user.phone,
          ownerAccessGranted: user.ownerAccessGranted,
          whatsappReminderStatus: getWhatsAppReminderStatus(user),
        }
      : {
          role: "CLIENT" as const,
          fullName: null,
          phone: null,
          ownerAccessGranted: false,
          whatsappReminderStatus: "unasked" as const,
        };
  }),

  setWhatsAppReminders: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.user) {
        throw new TRPCError({ code: "NOT_FOUND", message: "החשבון לא נמצא." });
      }
      const phone = input.enabled
        ? normalizeIsraeliPhone(ctx.user.phone)
        : null;
      if (input.enabled && !phone) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "יש להוסיף מספר טלפון לפרופיל.",
        });
      }
      const [updated] = await db
        .update(tables.users)
        .set(reminderPreferenceValues(phone))
        .where(
          and(
            eq(tables.users.id, ctx.user.id),
            phone && ctx.user.phone
              ? eq(tables.users.phone, ctx.user.phone)
              : undefined,
          ),
        )
        .returning({ id: tables.users.id });
      if (!updated) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "פרטי החשבון השתנו. רעננו ונסו שוב.",
        });
      }
      return {
        status: input.enabled ? ("enabled" as const) : ("disabled" as const),
      };
    }),

  getOwnerApprovalContact: protectedProcedure.query(async ({ ctx }) => {
    if (ctx.user?.role !== "OWNER" || ctx.user.ownerAccessGranted) return null;
    return getOwnerApprovalContactPhone();
  }),

  /** Save onboarding details (name + phone) to the signed-in user's profile. */
  updateProfile: protectedProcedure
    .input(updateProfileSchema)
    .mutation(async ({ ctx, input }) => {
      const [updated] = await db
        .update(tables.users)
        // input.phone is already normalized (E.164-without-plus) by the schema.
        .set({ fullName: input.fullName.trim(), phone: input.phone })
        .where(eq(tables.users.clerkUserId, ctx.clerkUserId))
        .returning({ id: tables.users.id });
      if (!updated) {
        throw new TRPCError({ code: "NOT_FOUND", message: "המשתמש לא נמצא." });
      }
      return { success: true };
    }),

  /** The signed-in client's upcoming appointments (chronological). */
  getMyAppointments: protectedProcedure.query(async ({ ctx }) => {
    const user = ctx.user;
    if (!user) return { upcoming: [] };

    const rows = await db
      .select(appointmentSelect)
      .from(tables.appointments)
      .innerJoin(
        tables.clients,
        eq(tables.appointments.clientId, tables.clients.id),
      )
      .innerJoin(
        tables.services,
        eq(tables.appointments.serviceId, tables.services.id),
      )
      .innerJoin(
        tables.businesses,
        eq(tables.appointments.businessId, tables.businesses.id),
      )
      .leftJoin(
        tables.reviews,
        eq(tables.appointments.id, tables.reviews.appointmentId),
      )
      .leftJoin(
        tables.staffMembers,
        eq(tables.appointments.staffMemberId, tables.staffMembers.id),
      )
      .where(
        and(
          eq(tables.clients.userId, user.id),
          gte(tables.appointments.endAt, new Date()),
        ),
      )
      .orderBy(asc(tables.appointments.startAt));

    return { upcoming: rows.map(formatRow) };
  }),

  /**
   * The client's past appointments, newest first, paginated via an offset
   * cursor (page size 10). `nextCursor` is null when there are no more.
   */
  getMyPastAppointments: protectedProcedure
    .input(z.object({ cursor: z.number().int().min(0).nullish() }))
    .query(async ({ ctx, input }) => {
      const offset = input.cursor ?? 0;

      const user = ctx.user;
      if (!user) return { items: [], nextCursor: null };

      const rows = await db
        .select(appointmentSelect)
        .from(tables.appointments)
        .innerJoin(
          tables.clients,
          eq(tables.appointments.clientId, tables.clients.id),
        )
        .innerJoin(
          tables.services,
          eq(tables.appointments.serviceId, tables.services.id),
        )
        .innerJoin(
          tables.businesses,
          eq(tables.appointments.businessId, tables.businesses.id),
        )
        .leftJoin(
          tables.reviews,
          eq(tables.appointments.id, tables.reviews.appointmentId),
        )
        .leftJoin(
          tables.staffMembers,
          eq(tables.appointments.staffMemberId, tables.staffMembers.id),
        )
        .where(
          and(
            eq(tables.clients.userId, user.id),
            lt(tables.appointments.endAt, new Date()),
          ),
        )
        .orderBy(desc(tables.appointments.startAt))
        .limit(PAST_PAGE_SIZE + 1)
        .offset(offset);

      const hasMore = rows.length > PAST_PAGE_SIZE;
      const page = hasMore ? rows.slice(0, PAST_PAGE_SIZE) : rows;

      return {
        items: page.map(formatRow),
        nextCursor: hasMore ? offset + PAST_PAGE_SIZE : null,
      };
    }),

  /** Distinct businesses where the signed-in client has at least one appointment. */
  getMyBusinesses: protectedProcedure.query(async ({ ctx }) => {
    const user = ctx.user;
    if (!user) return [];

    return db
      .selectDistinct({
        id: tables.businesses.id,
        name: tables.businesses.name,
        slug: tables.businesses.slug,
        imageUrl: tables.businesses.imageUrl,
      })
      .from(tables.appointments)
      .innerJoin(
        tables.clients,
        eq(tables.appointments.clientId, tables.clients.id),
      )
      .innerJoin(
        tables.businesses,
        eq(tables.appointments.businessId, tables.businesses.id),
      )
      .where(eq(tables.clients.userId, user.id))
      .orderBy(asc(tables.businesses.name));
  }),

  /** Cancels one of the signed-in client's own appointments. */
  cancelMyAppointment: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const user = ctx.user;
      if (!user) {
        throw new TRPCError({ code: "NOT_FOUND", message: "המשתמש לא נמצא." });
      }

      const [appt] = await db
        .select({
          id: tables.appointments.id,
          status: tables.appointments.status,
          startAt: tables.appointments.startAt,
          ownerUserId: tables.clients.userId,
        })
        .from(tables.appointments)
        .innerJoin(
          tables.clients,
          eq(tables.appointments.clientId, tables.clients.id),
        )
        .where(eq(tables.appointments.id, input.id));

      if (!appt || appt.ownerUserId !== user.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "התור לא נמצא." });
      }
      if (appt.status !== "PENDING" && appt.status !== "CONFIRMED") {
        throw new TRPCError({
          code: "CONFLICT",
          message: "לא ניתן לבטל את התור הזה.",
        });
      }
      // 24h policy: block self-cancellation too close to the appointment.
      const hoursUntil =
        (appt.startAt.getTime() - Date.now()) / (1000 * 60 * 60);
      if (hoursUntil < CANCELLATION_WINDOW_HOURS) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "לא ניתן לבטל תור פחות מ-24 שעות מראש. יש ליצור קשר עם בית העסק בטלפון.",
        });
      }

      await db
        .update(tables.appointments)
        .set({ status: "CANCELLED" })
        .where(eq(tables.appointments.id, input.id));
      return { id: input.id, status: "CANCELLED" as const };
    }),
});

function formatRow(row: {
  id: string;
  startAt: Date;
  endAt: Date;
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED";
  priceCentsSnapshot: number;
  serviceName: string;
  staffName: string | null;
  businessName: string;
  businessPhone: string | null;
  timezone: string;
  reviewId: string | null;
}) {
  const start = DateTime.fromJSDate(row.startAt)
    .setZone(row.timezone)
    .setLocale("he");
  const end = DateTime.fromJSDate(row.endAt).setZone(row.timezone);
  const hoursUntil = (row.startAt.getTime() - Date.now()) / (1000 * 60 * 60);
  return {
    id: row.id,
    status: row.status,
    priceCentsSnapshot: row.priceCentsSnapshot,
    serviceName: row.serviceName,
    staffName: row.staffName,
    businessName: row.businessName,
    businessPhone: row.businessPhone,
    // Within the cancellation window → client must call the business instead.
    isWithin24h: hoursUntil < CANCELLATION_WINDOW_HOURS,
    hasReview: row.reviewId !== null,
    date: start.toLocaleString({
      weekday: "long",
      day: "numeric",
      month: "long",
    }),
    startTime: start.toFormat("HH:mm"),
    endTime: end.toFormat("HH:mm"),
  };
}
