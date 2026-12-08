import { normalizeIsraeliPhone } from "./phone";

export function getWhatsAppReminderStatus(user: {
  phone: string | null;
  whatsappReminderPhone: string | null;
  whatsappReminderPreferenceAt: Date | null;
}): "enabled" | "disabled" | "unasked" {
  if (user.whatsappReminderPhone) {
    return normalizeIsraeliPhone(user.phone) === user.whatsappReminderPhone
      ? "enabled"
      : "unasked";
  }
  return user.whatsappReminderPreferenceAt ? "disabled" : "unasked";
}

export function reminderPreferenceValues(phone: string | null) {
  return {
    whatsappReminderPhone: phone,
    whatsappReminderPreferenceAt: new Date(),
  };
}
