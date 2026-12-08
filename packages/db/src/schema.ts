import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  time,
  date,
  boolean,
  jsonb,
  pgEnum,
  smallint,
  index,
  uniqueIndex,
  unique,
  foreignKey,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// --- Enums ---
export const userRole = pgEnum("user_role", ["OWNER", "CLIENT"]);
export const appointmentStatus = pgEnum("appointment_status", [
  "PENDING",
  "CONFIRMED",
  "CANCELLED",
  "COMPLETED",
]);
// --- Outbound messaging enums ---
export const messageChannel = pgEnum("message_channel", ["WHATSAPP"]);
export const messageType = pgEnum("message_type", ["REMINDER_24H"]);
export const messageStatus = pgEnum("message_status", [
  "PENDING",
  "SENT",
  "FAILED",
  "SKIPPED",
]);

// --- Users (ממופה ל-Clerk) ---
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  clerkUserId: text("clerk_user_id").notNull().unique(), // user_xxx מ-Clerk
  email: text("email").notNull(),
  fullName: text("full_name"),
  phone: text("phone"),
  whatsappReminderPhone: text("whatsapp_reminder_phone"),
  whatsappReminderPreferenceAt: timestamp("whatsapp_reminder_preference_at", {
    withTimezone: true,
  }),
  role: userRole("role").notNull().default("CLIENT"),
  ownerAccessGranted: boolean("owner_access_granted").notNull().default(false),
  ownerApprovedAt: timestamp("owner_approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// --- Contact shown to owners who are awaiting platform approval ---
export const ownerApprovalSettings = pgTable(
  "owner_approval_settings",
  {
    id: smallint("id").primaryKey().default(1),
    contactPhone: text("contact_phone").notNull(),
  },
  (t) => ({
    singleton: check("owner_approval_settings_singleton", sql`${t.id} = 1`),
  }),
);

// --- Businesses ---
export const businesses = pgTable(
  "businesses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ownerBookingName: text("owner_booking_name"),
    slug: text("slug").notNull().unique(), // לכתובת ציבורית: /b/[slug]
    description: text("description"),
    imageUrl: text("image_url"), // לוגו/תמונת קאבר — URL חיצוני (R2 בהמשך)
    phone: text("phone"),
    city: text("city"), // עיר — נשמר כ-UTF-8, תומך בעברית
    address: text("address"), // כתובת מלאה — תומך בעברית
    timezone: text("timezone").notNull().default("Asia/Jerusalem"),
    // --- Booking window ---
    autoOpenCalendar: boolean("auto_open_calendar").notNull().default(true),
    autoOpenDays: integer("auto_open_days").notNull().default(14), // today + N days
    manualOpenUntil: date("manual_open_until"), // hard cap when auto is off (nullable)
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // Product invariant: one managed business per owner account.
    uniqOwner: uniqueIndex("uq_business_owner").on(t.ownerId),
  }),
);

// --- Team members with their own appointment calendar ---
export const staffMembers = pgTable(
  "staff_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    weeklyHours: jsonb("weekly_hours").$type<
      {
        dayOfWeek: number;
        startTime: string;
        endTime: string;
        isClosed: boolean;
        breaks: { start: string; end: string }[];
      }[]
    >(),
    usesAllServices: boolean("uses_all_services").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    businessMemberKey: unique("staff_business_member_key").on(
      t.businessId,
      t.id,
    ),
    uniqueName: uniqueIndex("uq_staff_business_name").on(
      t.businessId,
      sql`lower(${t.name})`,
    ),
  }),
);

// --- Business Photos (URLs מ-R2) ---
export const businessPhotos = pgTable("business_photos", {
  id: uuid("id").defaultRandom().primaryKey(),
  businessId: uuid("business_id")
    .notNull()
    .references(() => businesses.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
});

// --- Services ---
export const services = pgTable(
  "services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"), // תיאור חופשי — תומך בעברית
    durationMinutes: integer("duration_minutes").notNull().default(30),
    priceCents: integer("price_cents").notNull(), // אגורות — תמיד שלמים, לא float
    currency: text("currency").notNull().default("ILS"),
    isActive: boolean("is_active").notNull().default(true),
    // When true, bookings for this service start as PENDING and await manual owner
    // approval; when false they are auto-confirmed (CONFIRMED) on creation.
    // Defaults to manual approval to preserve the pre-feature booking behavior.
    requiresApproval: boolean("requires_approval").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    businessServiceKey: unique("services_business_service_key").on(
      t.businessId,
      t.id,
    ),
  }),
);

export const staffServices = pgTable(
  "staff_services",
  {
    businessId: uuid("business_id").notNull(),
    staffMemberId: uuid("staff_member_id").notNull(),
    serviceId: uuid("service_id").notNull(),
  },
  (t) => ({
    key: primaryKey({ columns: [t.staffMemberId, t.serviceId] }),
    member: foreignKey({
      name: "staff_services_business_member_fkey",
      columns: [t.businessId, t.staffMemberId],
      foreignColumns: [staffMembers.businessId, staffMembers.id],
    }).onDelete("cascade"),
    service: foreignKey({
      name: "staff_services_business_service_fkey",
      columns: [t.businessId, t.serviceId],
      foreignColumns: [services.businessId, services.id],
    }).onDelete("cascade"),
    byService: index("idx_staff_services_service").on(
      t.businessId,
      t.serviceId,
    ),
  }),
);

// --- Working Hours (שורה לכל יום בשבוע) ---
export const workingHours = pgTable(
  "working_hours",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    dayOfWeek: smallint("day_of_week").notNull(), // 0=ראשון ... 6=שבת
    startTime: time("start_time").notNull(),
    endTime: time("end_time").notNull(),
    isClosed: boolean("is_closed").notNull().default(false),
    // Intra-day breaks ("HH:MM"), e.g. a lunch pause — clients can't book during
    // these. Stored as JSON so each day keeps its own list.
    breaks: jsonb("breaks")
      .$type<{ start: string; end: string }[]>()
      .notNull()
      .default([]),
  },
  (t) => ({
    uniqDay: uniqueIndex("uq_business_day").on(t.businessId, t.dayOfWeek),
  }),
);

// --- Clients (לקוחות אורחים — מזוהים לפי טלפון, פר עסק) ---
export const clients = pgTable(
  "clients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    // Linked authenticated user, when the booking was made while signed in.
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    fullName: text("full_name").notNull(),
    phone: text("phone").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // Authenticated booking contacts are stable per (business, user). Phone is
    // contact data, not identity: two accounts may legitimately share a number.
    uniqUser: uniqueIndex("uq_client_business_user")
      .on(t.businessId, t.userId)
      .where(sql`${t.userId} is not null`),
  }),
);

// --- Appointments ---
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    // NULL is the original business calendar, including existing bookings.
    staffMemberId: uuid("staff_member_id"),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    status: appointmentStatus("status").notNull().default("PENDING"),
    // Separate bearer secret for the public confirmation page. Appointment ids
    // may appear elsewhere and must not grant confirm/cancel permission.
    confirmationToken: uuid("confirmation_token")
      .defaultRandom()
      .notNull()
      .unique(),
    // When the client confirmed arrival via the WhatsApp reminder link. Tracked
    // separately from `status` so it stays distinct from owner/auto approval.
    arrivalConfirmedAt: timestamp("arrival_confirmed_at", {
      withTimezone: true,
    }),
    priceCentsSnapshot: integer("price_cents_snapshot").notNull(), // נעילת מחיר בזמן ההזמנה
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // האינדקס החם של לוח היומן בדאשבורד
    byBusinessTime: index("idx_appt_business_time").on(t.businessId, t.startAt),
    byCalendarTime: index("idx_appt_calendar_time").on(
      t.businessId,
      t.staffMemberId,
      t.startAt,
    ),
    sameBusinessStaff: foreignKey({
      name: "appointments_business_staff_fkey",
      columns: [t.businessId, t.staffMemberId],
      foreignColumns: [staffMembers.businessId, staffMembers.id],
    }),
  }),
);

// --- Blocked Periods (חופשות / חסימות יומן) ---
export const blockedPeriods = pgTable(
  "blocked_periods",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    staffMemberId: uuid("staff_member_id"),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    reason: text("reason"), // הערה חופשית — "חופשה", "פגישה" וכו'
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    byBusinessTime: index("idx_blocked_business_time").on(
      t.businessId,
      t.startAt,
    ),
    staffMemberBusiness: foreignKey({
      name: "blocked_periods_business_staff_fkey",
      columns: [t.businessId, t.staffMemberId],
      foreignColumns: [staffMembers.businessId, staffMembers.id],
    }).onDelete("cascade"),
  }),
);

// --- Appointment Messages (תיעוד הודעות יוצאות — תזכורות WhatsApp) ---
export const appointmentMessages = pgTable(
  "appointment_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    channel: messageChannel("channel").notNull().default("WHATSAPP"),
    type: messageType("type").notNull().default("REMINDER_24H"),
    status: messageStatus("status").notNull().default("PENDING"),
    // Existing rows represent at least one provider attempt. Failed sends may
    // be reclaimed up to the bounded retry limit by the cron runner.
    attemptCount: integer("attempt_count").notNull().default(1),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    recipientPhone: text("recipient_phone"),
    providerMessageId: text("provider_message_id"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // לכל הזמנה הודעה אחת מכל סוג — מונע שליחה כפולה
    uniqApptType: uniqueIndex("uq_appt_message_type").on(
      t.appointmentId,
      t.type,
    ),
    // אינדקס לסריקת ה-cron: לפי סטטוס וזמן מתוזמן
    byStatusScheduled: index("idx_message_status_scheduled").on(
      t.status,
      t.scheduledFor,
    ),
  }),
);

// --- Reviews (חוות דעת על עסק, מקושרות לתור שהושלם) ---
export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id, { onDelete: "cascade" }),
    // Nullable: appointment-based reviews link both; direct public reviews link neither.
    appointmentId: uuid("appointment_id").references(() => appointments.id, {
      onDelete: "cascade",
    }),
    clientId: uuid("client_id").references(() => clients.id, {
      onDelete: "cascade",
    }),
    rating: integer("rating").notNull(), // 1–5, נאכף ב-check constraint
    comment: text("comment"),
    // Display name for direct reviews (or when no client row); appointment-based
    // reviews fall back to the client's name.
    reviewerName: text("reviewer_name"),
    isVisible: boolean("is_visible").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    // חוות דעת אחת לכל תור
    uniqAppointment: uniqueIndex("uq_review_appointment").on(t.appointmentId),
    byBusinessCreated: index("idx_review_business_created").on(
      t.businessId,
      t.createdAt,
    ),
    byBusinessVisible: index("idx_review_business_visible").on(
      t.businessId,
      t.isVisible,
    ),
    ratingRange: check("review_rating_range", sql`${t.rating} between 1 and 5`),
  }),
);
