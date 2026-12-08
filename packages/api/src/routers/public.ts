import { eq, and, asc, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { DateTime } from "luxon";
import { TRPCError } from "@trpc/server";
import { db, tables } from "@spotz/db";
import { router, publicProcedure, protectedProcedure } from "../trpc";
import {
  createAppointmentSchema,
  serviceCalendarSchema,
  slotDateSchema,
} from "../schemas/booking";
import { normalizeIsraeliPhone } from "../lib/phone";
import { getBookingOwnerName } from "../lib/booking-owner-name";
import { hasDatabaseErrorCode } from "../lib/database-errors";
import { reminderPreferenceValues } from "../lib/whatsapp-reminder-preference";
import {
  loadBookingSchedule,
  slotsForDay,
} from "../services/booking-availability";
import { staffAtBusiness, staffServiceIds } from "../services/staff-calendars";

/** Loads public business fields (incl. booking window) by id, or throws NOT_FOUND. */
async function requireBusiness(
  businessId: string,
  reader: Pick<typeof db, "select"> = db,
  lock?: "share" | "update",
) {
  const query = reader
    .select({
      id: tables.businesses.id,
      timezone: tables.businesses.timezone,
      autoOpenCalendar: tables.businesses.autoOpenCalendar,
      autoOpenDays: tables.businesses.autoOpenDays,
      manualOpenUntil: tables.businesses.manualOpenUntil,
    })
    .from(tables.businesses)
    .where(eq(tables.businesses.id, businessId));
  const [business] = await (lock ? query.for(lock) : query);

  if (!business) {
    throw new TRPCError({ code: "NOT_FOUND", message: "העסק לא נמצא." });
  }
  return business;
}

function bookingWindow(business: {
  timezone: string;
  autoOpenCalendar: boolean;
  autoOpenDays: number;
  manualOpenUntil: string | null;
}) {
  const today = DateTime.now().setZone(business.timezone).startOf("day");
  if (business.autoOpenCalendar)
    return { today, lastDay: today.plus({ days: business.autoOpenDays }) };
  const manual = DateTime.fromISO(business.manualOpenUntil ?? "", {
    zone: business.timezone,
  });
  return { today, lastDay: manual.isValid && manual > today ? manual : today };
}

async function findBookableService(
  businessId: string,
  serviceId: string,
  reader: Pick<typeof db, "select"> = db,
  lock = false,
) {
  const query = reader
    .select({
      id: tables.services.id,
      durationMinutes: tables.services.durationMinutes,
      priceCents: tables.services.priceCents,
      requiresApproval: tables.services.requiresApproval,
    })
    .from(tables.services)
    .where(
      and(
        eq(tables.services.id, serviceId),
        eq(tables.services.businessId, businessId),
        eq(tables.services.isActive, true),
      ),
    );
  const [service] = await (lock ? query.for("share") : query);
  return service;
}

async function findBookableCalendar(
  businessId: string,
  staffMemberId: string | undefined,
  serviceId: string,
  reader: Pick<typeof db, "select"> = db,
) {
  const [member] = await reader
    .select({
      id: tables.staffMembers.id,
      weeklyHours: tables.staffMembers.weeklyHours,
      serviceIds: staffServiceIds,
    })
    .from(tables.staffMembers)
    .where(
      and(
        eq(tables.staffMembers.businessId, businessId),
        staffMemberId ? eq(tables.staffMembers.id, staffMemberId) : undefined,
      ),
    )
    .limit(1);
  if (!staffMemberId)
    return member ? null : { staffMemberId, weeklyHours: null };
  if (
    !member ||
    (member.serviceIds !== null && !member.serviceIds.includes(serviceId))
  ) {
    return null;
  }
  return { staffMemberId: member.id, weeklyHours: member.weeklyHours };
}

const staffChangedMessage = "רשימת הצוות השתנתה. רעננו את הדף ובחרו איש צוות.";
const appointmentLink = z.object({
  appointmentId: z.string().uuid(),
  token: z.string().uuid(),
});

/**
 * Unauthenticated, read-only + booking endpoints for the public surface.
 * Returns only public-safe fields (no ownerId / internal bookkeeping).
 */
export const publicRouter = router({
  /** A business and its active services by public slug, or `null` if unknown. */
  getBusinessBySlug: publicProcedure
    .input(z.object({ slug: z.string().min(1) }))
    .query(async ({ input }) => {
      const [business] = await db
        .select({
          id: tables.businesses.id,
          name: tables.businesses.name,
          ownerBookingName: tables.businesses.ownerBookingName,
          ownerFullName: tables.users.fullName,
          slug: tables.businesses.slug,
          description: tables.businesses.description,
          imageUrl: tables.businesses.imageUrl,
          phone: tables.businesses.phone,
          city: tables.businesses.city,
          address: tables.businesses.address,
          timezone: tables.businesses.timezone,
          autoOpenCalendar: tables.businesses.autoOpenCalendar,
          autoOpenDays: tables.businesses.autoOpenDays,
          manualOpenUntil: tables.businesses.manualOpenUntil,
        })
        .from(tables.businesses)
        .innerJoin(tables.users, eq(tables.businesses.ownerId, tables.users.id))
        .where(eq(tables.businesses.slug, input.slug));

      if (!business) return null;

      const { today, lastDay } = bookingWindow(business);
      const [services, staffMembers] = await Promise.all([
        db
          .select({
            id: tables.services.id,
            name: tables.services.name,
            description: tables.services.description,
            durationMinutes: tables.services.durationMinutes,
            priceCents: tables.services.priceCents,
            currency: tables.services.currency,
          })
          .from(tables.services)
          .where(
            and(
              eq(tables.services.businessId, business.id),
              eq(tables.services.isActive, true),
            ),
          )
          .orderBy(asc(tables.services.createdAt)),
        db
          .select({
            id: tables.staffMembers.id,
            name: tables.staffMembers.name,
            serviceIds: staffServiceIds,
          })
          .from(tables.staffMembers)
          .where(eq(tables.staffMembers.businessId, business.id))
          .orderBy(
            asc(tables.staffMembers.createdAt),
            asc(tables.staffMembers.id),
          ),
      ]);

      const {
        autoOpenCalendar: _a,
        autoOpenDays: _d,
        manualOpenUntil: _m,
        ownerBookingName: _ownerBookingName,
        ownerFullName,
        ...publicBusiness
      } = business;

      return {
        business: {
          ...publicBusiness,
          minBookingDate: today.toFormat("yyyy-MM-dd"),
          maxBookingDate: lastDay.toFormat("yyyy-MM-dd"),
        },
        services,
        staffMembers,
        ownerBookingName:
          staffMembers.length === 0
            ? getBookingOwnerName(business, ownerFullName)
            : null,
      };
    }),

  /** Days with at least one free slot in a calendar month. */
  getAvailableDates: publicProcedure
    .input(
      serviceCalendarSchema.extend({
        month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      }),
    )
    .query(async ({ input }) => {
      const business = await requireBusiness(input.businessId);
      const [service, calendar] = await Promise.all([
        findBookableService(business.id, input.serviceId),
        findBookableCalendar(business.id, input.staffMemberId, input.serviceId),
      ]);
      if (!service || !calendar) return [];

      const now = DateTime.now().setZone(business.timezone);
      const month = DateTime.fromISO(input.month, {
        zone: business.timezone,
      }).startOf("month");
      const { today, lastDay } = bookingWindow(business);
      const start = DateTime.max(month, today);
      const end = DateTime.min(
        month.plus({ months: 1 }),
        lastDay.plus({ days: 1 }),
      );
      if (!start.isValid || !end.isValid || start >= end) return [];

      const schedule = await loadBookingSchedule(
        business.id,
        calendar,
        start,
        end,
      );
      const dates: string[] = [];
      for (let day = start; day < end; day = day.plus({ days: 1 })) {
        if (
          slotsForDay(day, service.durationMinutes, schedule, now).length > 0
        ) {
          dates.push(day.toFormat("yyyy-MM-dd"));
        }
      }
      return dates;
    }),

  /** Open start times for a service on a date ("YYYY-MM-DD"), per its duration. */
  getAvailableSlots: publicProcedure
    .input(slotDateSchema)
    .query(async ({ input }) => {
      const business = await requireBusiness(input.businessId);
      const [service, calendar] = await Promise.all([
        findBookableService(business.id, input.serviceId),
        findBookableCalendar(business.id, input.staffMemberId, input.serviceId),
      ]);
      if (!service || !calendar) return [];

      const day = DateTime.fromISO(input.date, {
        zone: business.timezone,
      }).startOf("day");
      const { today, lastDay } = bookingWindow(business);
      if (!day.isValid || day < today || day > lastDay) return [];

      const schedule = await loadBookingSchedule(
        business.id,
        calendar,
        day,
        day.plus({ days: 1 }),
      );
      return slotsForDay(
        day,
        service.durationMinutes,
        schedule,
        DateTime.now(),
      );
    }),

  /**
   * Books an appointment for the authenticated, onboarded client. Name + phone
   * come from the user's profile (not the request); guest bookings are disabled.
   */
  createAppointment: protectedProcedure
    .input(createAppointmentSchema)
    .mutation(async ({ ctx, input }) => {
      // ctx.user is loaded once per request in createClerkContext — no re-query.
      const user = ctx.user;
      if (!user) {
        throw new TRPCError({ code: "NOT_FOUND", message: "המשתמש לא נמצא." });
      }
      // Onboarding is required before booking (name + phone on the profile).
      // Normalize the profile phone to the canonical E.164-without-plus form so
      // it's stored consistently as contact data on the (businessId, userId)
      // booking-contact row.
      // An unnormalizable legacy phone fails this gate → "complete your profile".
      const fullName = user.fullName?.trim();
      const phone = normalizeIsraeliPhone(user.phone);
      if (!fullName || !phone) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "יש להשלים את פרטי הפרופיל לפני קביעת תור.",
        });
      }
      const linkedUserId = user.id;

      let appointment: {
        id: string;
        status: "PENDING" | "CONFIRMED" | "CANCELLED" | "COMPLETED";
      };
      try {
        appointment = await db.transaction(async (tx) => {
          // Booking and schedule edits lock their respective calendars. The
          // owner fallback also locks against adding the first staff member.
          const business = await requireBusiness(
            input.businessId,
            tx,
            input.staffMemberId ? "share" : "update",
          );
          if (input.staffMemberId) {
            const [member] = await tx
              .select({ id: tables.staffMembers.id })
              .from(tables.staffMembers)
              .where(staffAtBusiness(business.id, input.staffMemberId))
              .for("share");
            if (!member) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "איש הצוות לא נמצא בעסק.",
              });
            }
          }

          const service = await findBookableService(
            business.id,
            input.serviceId,
            tx,
            true,
          );
          if (!service) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: "השירות לא נמצא.",
            });
          }
          const calendar = await findBookableCalendar(
            business.id,
            input.staffMemberId,
            service.id,
            tx,
          );
          if (!calendar) {
            throw new TRPCError({
              code: "CONFLICT",
              message: input.staffMemberId
                ? "איש הצוות כבר לא מציע את השירות הזה. בחרו איש צוות אחר."
                : staffChangedMessage,
            });
          }

          const startAt = DateTime.fromISO(`${input.date}T${input.time}`, {
            zone: business.timezone,
          });
          if (!startAt.isValid) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "מועד לא תקין.",
            });
          }
          const day = startAt.startOf("day");
          const { today, lastDay } = bookingWindow(business);
          if (day < today || day > lastDay) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "התאריך שנבחר מחוץ לטווח ההזמנות.",
            });
          }
          const endAt = startAt.plus({ minutes: service.durationMinutes });
          const schedule = await loadBookingSchedule(
            business.id,
            calendar,
            day,
            day.plus({ days: 1 }),
            tx,
          );
          if (
            !slotsForDay(
              day,
              service.durationMinutes,
              schedule,
              DateTime.now(),
            ).includes(input.time)
          ) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "המועד שנבחר אינו פנוי. נסו מועד אחר.",
            });
          }

          // Keep one booking contact per (business, authenticated user). Phone is
          // mutable contact data and must never transfer appointment ownership.
          const [client] = await tx
            .insert(tables.clients)
            .values({
              businessId: business.id,
              userId: linkedUserId,
              fullName,
              phone,
            })
            .onConflictDoUpdate({
              target: [tables.clients.businessId, tables.clients.userId],
              targetWhere: sql`${tables.clients.userId} is not null`,
              set: { fullName, phone },
            })
            .returning();

          const [created] = await tx
            .insert(tables.appointments)
            .values({
              businessId: business.id,
              serviceId: service.id,
              clientId: client.id,
              staffMemberId: input.staffMemberId,
              startAt: startAt.toJSDate(),
              endAt: endAt.toJSDate(),
              // Auto-confirm unless the service requires manual owner approval.
              status: service.requiresApproval ? "PENDING" : "CONFIRMED",
              priceCentsSnapshot: service.priceCents,
            })
            .returning({
              id: tables.appointments.id,
              status: tables.appointments.status,
            });

          if (input.whatsappReminders !== undefined) {
            const [updated] = await tx
              .update(tables.users)
              .set(
                reminderPreferenceValues(
                  input.whatsappReminders ? phone : null,
                ),
              )
              .where(
                and(
                  eq(tables.users.id, linkedUserId),
                  input.whatsappReminders && user.phone
                    ? eq(tables.users.phone, user.phone)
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
          }

          return created;
        });
      } catch (error) {
        // The exclusion constraint is the final concurrency-safe guard. Two
        // clients may both see a slot before either insert commits; only one wins.
        if (hasDatabaseErrorCode(error, "23P01")) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "המועד נתפס כרגע על ידי לקוח אחר. בחרו מועד חדש.",
          });
        }
        throw error;
      }

      return {
        id: appointment.id,
        date: input.date,
        time: input.time,
        status: appointment.status,
      };
    }),

  /** Appointment details for the confirmation page, guarded by its bearer token. */
  getAppointmentDetails: publicProcedure
    .input(appointmentLink)
    .query(async ({ input }) => {
      const [row] = await db
        .select({
          id: tables.appointments.id,
          startAt: tables.appointments.startAt,
          endAt: tables.appointments.endAt,
          status: tables.appointments.status,
          arrivalConfirmedAt: tables.appointments.arrivalConfirmedAt,
          priceCentsSnapshot: tables.appointments.priceCentsSnapshot,
          clientName: tables.clients.fullName,
          serviceName: tables.services.name,
          staffName: tables.staffMembers.name,
          reminderRecipient: tables.appointmentMessages.recipientPhone,
          businessName: tables.businesses.name,
          timezone: tables.businesses.timezone,
        })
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
          tables.staffMembers,
          eq(tables.appointments.staffMemberId, tables.staffMembers.id),
        )
        .leftJoin(
          tables.appointmentMessages,
          and(
            eq(
              tables.appointmentMessages.appointmentId,
              tables.appointments.id,
            ),
            eq(tables.appointmentMessages.type, "REMINDER_24H"),
            eq(tables.appointmentMessages.channel, "WHATSAPP"),
            eq(tables.appointmentMessages.status, "SENT"),
          ),
        )
        .where(
          and(
            eq(tables.appointments.id, input.appointmentId),
            eq(tables.appointments.confirmationToken, input.token),
          ),
        );

      if (!row) return null;

      const start = DateTime.fromJSDate(row.startAt)
        .setZone(row.timezone)
        .setLocale("he");
      const end = DateTime.fromJSDate(row.endAt).setZone(row.timezone);

      return {
        id: row.id,
        status: row.status,
        arrivalConfirmed: row.arrivalConfirmedAt !== null,
        canUnsubscribeWhatsApp: Boolean(row.reminderRecipient),
        clientName: row.clientName,
        serviceName: row.serviceName,
        staffName: row.staffName,
        businessName: row.businessName,
        priceCentsSnapshot: row.priceCentsSnapshot,
        date: start.toLocaleString({
          weekday: "long",
          day: "numeric",
          month: "long",
        }),
        startTime: start.toFormat("HH:mm"),
        endTime: end.toFormat("HH:mm"),
      };
    }),

  /** A delivered reminder may turn off consent for its original recipient. */
  unsubscribeWhatsAppReminder: publicProcedure
    .input(appointmentLink)
    .mutation(async ({ input }) => {
      const [delivery] = await db
        .select({
          userId: tables.clients.userId,
          phone: tables.appointmentMessages.recipientPhone,
          sentAt: tables.appointmentMessages.sentAt,
        })
        .from(tables.appointments)
        .innerJoin(
          tables.clients,
          eq(tables.appointments.clientId, tables.clients.id),
        )
        .innerJoin(
          tables.appointmentMessages,
          eq(tables.appointments.id, tables.appointmentMessages.appointmentId),
        )
        .where(
          and(
            eq(tables.appointments.id, input.appointmentId),
            eq(tables.appointments.confirmationToken, input.token),
            eq(tables.appointmentMessages.type, "REMINDER_24H"),
            eq(tables.appointmentMessages.channel, "WHATSAPP"),
            eq(tables.appointmentMessages.status, "SENT"),
          ),
        );
      if (!delivery?.userId || !delivery.phone || !delivery.sentAt) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "אפשר לעדכן את התזכורות דרך האזור האישי.",
        });
      }

      // An older link cannot revoke a later consent or a new phone number.
      const [updated] = await db
        .update(tables.users)
        .set(reminderPreferenceValues(null))
        .where(
          and(
            eq(tables.users.id, delivery.userId),
            eq(tables.users.whatsappReminderPhone, delivery.phone),
            lte(tables.users.whatsappReminderPreferenceAt, delivery.sentAt),
          ),
        )
        .returning({ id: tables.users.id });

      if (!updated) {
        const [current] = await db
          .select({ phone: tables.users.whatsappReminderPhone })
          .from(tables.users)
          .where(eq(tables.users.id, delivery.userId));
        if (current?.phone) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "העדפת התזכורות עודכנה מאז. אפשר לשנות אותה באזור האישי.",
          });
        }
      }
      return { disabled: true };
    }),

  /**
   * Client-facing status update from the private confirmation link.
   */
  updateAppointmentStatusPublic: publicProcedure
    .input(
      appointmentLink.extend({ status: z.enum(["CONFIRMED", "CANCELLED"]) }),
    )
    .mutation(async ({ input }) => {
      const [appointment] = await db
        .select({
          id: tables.appointments.id,
          status: tables.appointments.status,
        })
        .from(tables.appointments)
        .where(
          and(
            eq(tables.appointments.id, input.appointmentId),
            eq(tables.appointments.confirmationToken, input.token),
          ),
        );

      if (!appointment) {
        throw new TRPCError({ code: "NOT_FOUND", message: "התור לא נמצא." });
      }
      // Terminal states can't be acted on. Both PENDING and CONFIRMED are
      // actionable so clients can confirm arrival even for auto-approved
      // services (which are born CONFIRMED).
      if (
        appointment.status === "CANCELLED" ||
        appointment.status === "COMPLETED"
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "התור כבר טופל ולא ניתן לעדכן אותו.",
        });
      }

      // "אני מגיע" records the arrival confirmation timestamp while keeping the
      // appointment CONFIRMED; "ביטול תור" cancels it.
      const [updated] = await db
        .update(tables.appointments)
        .set(
          input.status === "CONFIRMED"
            ? { status: "CONFIRMED", arrivalConfirmedAt: new Date() }
            : { status: "CANCELLED" },
        )
        .where(
          and(
            eq(tables.appointments.id, input.appointmentId),
            eq(tables.appointments.confirmationToken, input.token),
          ),
        )
        .returning({
          id: tables.appointments.id,
          status: tables.appointments.status,
          arrivalConfirmedAt: tables.appointments.arrivalConfirmedAt,
        });
      return {
        id: updated.id,
        status: updated.status,
        arrivalConfirmed: updated.arrivalConfirmedAt !== null,
      };
    }),
});
