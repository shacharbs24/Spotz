import { z } from "zod";

/**
 * Input for creating an appointment. Bookings require an authenticated +
 * onboarded user, so the client's name/phone come from their profile (not the
 * request). A booking may also save an explicit reminder preference.
 */
export const serviceCalendarSchema = z.object({
  businessId: z.string().uuid(),
  serviceId: z.string().uuid(),
  staffMemberId: z.string().uuid().optional(),
});

export const slotDateSchema = serviceCalendarSchema.extend({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "תאריך לא תקין"),
});

export const createAppointmentSchema = slotDateSchema.extend({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "שעה לא תקינה"),
  whatsappReminders: z.boolean().optional(),
});

export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>;
