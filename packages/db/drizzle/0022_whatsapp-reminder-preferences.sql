ALTER TABLE "appointment_messages" ADD COLUMN "recipient_phone" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "whatsapp_reminder_phone" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "whatsapp_reminder_preference_at" timestamp with time zone;