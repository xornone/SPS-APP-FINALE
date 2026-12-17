// Fichier .ics (RFC 5545) d'une sortie, pour l'ajouter à un agenda perso.
export type IcsEvent = {
  uid: string;
  date: string; // "2026-12-20"
  time: string; // "09:00" ou "09:00:00"
  durationMin: number;
  title: string;
  location?: string | null;
  description?: string | null;
  url: string;
};

const esc = (s: string) =>
  s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

export function buildRideIcs(e: IcsEvent): string {
  const start = `${e.date.replace(/-/g, "")}T${e.time.slice(0, 5).replace(":", "")}00`;
  const desc = [e.description?.trim(), e.url].filter(Boolean).join("\n\n");
  // Heure de Paris (TZID) : l'agenda la convertit selon le fuseau du téléphone.
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SPS//Sorties//FR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${e.uid}@sps`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    `DTSTART;TZID=Europe/Paris:${start}`,
    `DURATION:PT${Math.max(30, Math.round(e.durationMin))}M`,
    `SUMMARY:${esc(e.title)}`,
    e.location ? `LOCATION:${esc(e.location)}` : null,
    `DESCRIPTION:${esc(desc)}`,
    `URL:${e.url}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT2H",
    `DESCRIPTION:${esc(e.title)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n") + "\r\n";
}
