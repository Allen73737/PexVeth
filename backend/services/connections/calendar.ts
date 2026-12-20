import { expandRecurringEvent, sync, type ParameterValue } from "node-ical";

/** Reads a calendar from its private iCal address, which Google, Outlook, iCloud and others offer. */
export class CalendarError extends Error {}

export interface CalendarEvent {
  title: string;
  location: string;
  start: Date;
  end: Date;
  allDay: boolean;
}

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_EVENTS = 500;

export async function fetchCalendar(address: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  let url: URL;
  try {
    url = new URL(address.trim().replace(/^webcal:/i, "https:"));
  } catch {
    throw new CalendarError("That is not a calendar address.");
  }
  if (url.protocol !== "https:") throw new CalendarError("The calendar address must start with https://");
  let res: Response;
  let text: string;
  try {
    res = await fetchImpl(url, { headers: { accept: "text/calendar" }, signal: AbortSignal.timeout(20_000) });
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new CalendarError("That calendar is too large to read.");
    text = await res.text();
  } catch (err) {
    if (err instanceof CalendarError) throw err;
    throw new CalendarError("The calendar could not be reached.");
  }
  if (!res.ok) throw new CalendarError(`The calendar's site answered with status ${res.status}. Check the address.`);
  if (text.length > MAX_BYTES) throw new CalendarError("That calendar is too large to read.");
  if (!text.trimStart().startsWith("BEGIN:VCALENDAR")) throw new CalendarError("That address is not an iCal calendar. Copy the private address that ends in .ics.");
  return text;
}

const plain = (v: ParameterValue | undefined) => (typeof v === "string" ? v : (v?.val ?? "")).replace(/\s+/g, " ").trim().slice(0, 200);

/** Every event that overlaps the time, with repeating ones written out. */
export function eventsBetween(ics: string, from: Date, to: Date): CalendarEvent[] {
  let items;
  try {
    items = Object.values(sync.parseICS(ics));
  } catch {
    throw new CalendarError("The calendar could not be read.");
  }
  const out: CalendarEvent[] = [];
  for (const item of items) {
    if (item?.type !== "VEVENT" || item.status === "CANCELLED") continue;
    try {
      for (const e of expandRecurringEvent(item, { from, to, expandOngoing: true })) {
        if (e.event.status === "CANCELLED" || e.start >= to || (e.end <= from && e.start < from)) continue;
        out.push({ title: plain(e.summary) || "(no title)", location: plain(e.event.location), start: e.start, end: e.end, allDay: e.isFullDay });
      }
    } catch {
      // One odd event must not hide the rest.
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, MAX_EVENTS);
}
