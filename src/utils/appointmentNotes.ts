export const RECURRENCE_OVERRIDE_NOTE_PREFIX = "__recurrence_override__:";
export const RECURRENCE_INSTANCE_NOTE_PREFIX = "__recurrence_instance__:";

type ParsedAppointmentNotes = {
  publicNotes: string;
  hasInternalRecurrenceMetadata: boolean;
  isRecurrenceOverride: boolean;
  isRecurringInstance: boolean;
  recurrenceSourceId?: string;
  recurrenceDate?: string;
};

const cleanupPublicNotes = (value: string) =>
  value
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const parseMetadataJson = (rawJson: string) => {
  try {
    const parsed = JSON.parse(rawJson);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

export const parseAppointmentNotes = (
  notes?: string | null
): ParsedAppointmentNotes => {
  const original = String(notes || "");
  const result: ParsedAppointmentNotes = {
    publicNotes: cleanupPublicNotes(original),
    hasInternalRecurrenceMetadata: false,
    isRecurrenceOverride: false,
    isRecurringInstance: false,
  };

  if (!original) return result;

  const markerPattern =
    /[ \t]*(?:(__(recurrence_instance|recurrence_override)__):|\*\*(recurrence_instance|recurrence_override)\*\*:?)\s*(\{[^{}\n]*\})/gi;

  let publicNotes = original.replace(
    markerPattern,
    (_match, _underscoredMarker, underscoredKind, boldKind, rawJson) => {
      const kind = String(underscoredKind || boldKind || "").toLowerCase();
      const metadata = parseMetadataJson(String(rawJson || ""));

      result.hasInternalRecurrenceMetadata = true;
      if (kind === "recurrence_override") result.isRecurrenceOverride = true;
      if (kind === "recurrence_instance") result.isRecurringInstance = true;

      if (metadata) {
        const sourceId = (metadata as any).source_id;
        const date = (metadata as any).date;
        if (typeof sourceId === "string" && sourceId.trim()) {
          result.recurrenceSourceId = sourceId.trim();
        }
        if (typeof date === "string" && date.trim()) {
          result.recurrenceDate = date.trim();
        }
      }

      return "";
    }
  );

  publicNotes = publicNotes.replace(
    /^[ \t]*(?:__recurrence_(?:instance|override)__:|\*\*recurrence_(?:instance|override)\*\*:?).*$/gim,
    ""
  );

  result.publicNotes = cleanupPublicNotes(publicNotes);
  return result;
};

export const cleanAppointmentNotes = (notes?: string | null) =>
  parseAppointmentNotes(notes).publicNotes;

export const hasInternalRecurrenceNote = (notes?: string | null) =>
  parseAppointmentNotes(notes).hasInternalRecurrenceMetadata;
