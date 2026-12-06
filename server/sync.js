// Events created in the community's other apps are pushed here (POST /api/integrations/events) and
// become events in this app: padel tournaments from padel.activetimisoara.ro, hikes, via ferratas and general events
// from events.activetimisoara.ro. Each app sends its own record as it is; this file turns it into the
// fields of an event. See upsertSyncedEvent in domain/eventSync.js for how they're applied.

import { localDay } from './http.js';

// Events dated before this aren't created (older ones were imported from the spreadsheet).
export const SYNC_FROM = process.env.SYNC_FROM || '2026-11-04';

const day = (v) => (v ? String(typeof v === 'string' ? v : new Date(v).toISOString()).slice(0, 10) : null);
const num = (v) => (v == null || v === '' ? 0 : Number(v) || 0);
const lines = (...l) => l.filter(Boolean).join('\n');
const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
// [{ place, label, prize, partner }] in the order the app lists them: place is the position (1, 2, …),
// label what the app calls it ("1st place Golden", "Best newcomer"…); partner null = we offer it.
// Older pushes sent { place } without a label.
const ordinal = (n) => `${n}${['st', 'nd', 'rd'][n - 1] || 'th'} place`;
const prizeList = (list) => (Array.isArray(list) ? list : [])
  .filter((p) => p && typeof p.prize === 'string' && p.prize.trim())
  .sort((a, b) => (Number.isInteger(a.place) && Number.isInteger(b.place) && !a.label && !b.label ? a.place - b.place : 0))
  .map((p, i) => ({
    place: i + 1,
    label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : Number.isInteger(p.place) ? ordinal(p.place) : `Prize ${i + 1}`,
    prize: p.prize.trim(),
    partner: typeof p.partner === 'string' && p.partner.trim() ? p.partner.trim() : null,
  }));

// A list of people an app sends: [{ name, ref, paid }] (ref = the app's own id for that person, so a rename stays the
// same attendee; paid = confirmed there), or null when it doesn't send one (older pushes). It becomes
// [{ name, ref, <tick>: true/false }], one per person (the last one sent). `tick` (see tickFor) is the box being
// confirmed ticks; on a free event (null) confirmed only means coming, so nothing is paid. `more` adds fields from
// the app's entry.
const personList = (list, tick, more = () => ({})) => (Array.isArray(list)
  ? [...new Map(list.filter((p) => p && typeof p.name === 'string' && p.name.trim()).map((p) => {
    const name = p.name.trim().replace(/\s+/g, ' ').slice(0, 120);
    const ref = typeof p.ref === 'string' && p.ref ? p.ref.slice(0, 64) : null;
    return [ref ?? name.toLowerCase(), { name, ref, ...(tick ? { [tick]: !!p.paid } : { paid: false }), ...more(p) }];
  })).values()]
  : null);
/** What being confirmed ticks: with an advance the advance (paying the rest is ticked here), else paid in full;
 *  nothing on a free event. */
const tickFor = (price, advance) => (price > 0 ? (advance > 0 ? 'advance_paid' : 'paid') : null);

// Who pulled out, as an app sends it: [{ name, at, byAdmin, paid }] (the latest time for each person not on its list
// now), or null. It becomes [{ name, ref, date, by_admin, <tick>: true/false }], the tick as in personList.
const withdrawalList = (list, tick) => personList(list, tick, (w) => ({ date: w.at ? localDay(w.at) : null, by_admin: !!w.byAdmin }));

const PADEL_TYPES = {
  AMERICANO: 'Americano', AMERICANO_CHAMPIONS: 'Americano Champions', AMERICANO_GIRLS: 'Americano Girls',
  CHALLENGER: 'Challenger', TEAM_AMERICANO: 'Team Americano', KING_OF_THE_COURT: 'King of the Court', MASTERS: 'Masters',
};
const PADEL_LEVELS = { 1: 'Level 1', 2: 'Level 2', 3: 'Level 3', 4: 'Level 4', 5: 'Level 5', 6: 'Beginner', 7: 'Girls' };

/**
 * A padel tournament (padel app's Tournament + confirmedCount + players + url). Every tournament type counts.
 * Its sign-up list (players: everyone signed up, paid = confirmed by an admin, i.e. off the waiting list) becomes
 * the event's attendees (see syncAttendees in domain/eventSync.js); its advance per person comes along too.
 * Price = its entry fee per person. Its location, start/end times and prizes
 * (a labelled list, each offered by us or by a named partner) come along; partner prizes also become
 * partner prize records (see syncPartnerPrizes in domain/eventSync.js).
 */
function mapPadel(t) {
  const type = PADEL_TYPES[t.type] || t.type;
  const level = PADEL_LEVELS[t.division] || (t.division ? `Division ${t.division}` : null);
  // The money: until it starts, a tournament counts the players it's planned for (its capacity), so
  // its income is known from the start — capacity × price; once it's played, the players who played.
  const confirmed = num(t.confirmedCount);
  const planned = t.status === 'UPCOMING' && num(t.maxPlayers) > 0 ? Math.max(num(t.maxPlayers), confirmed) : null;
  return {
    name: t.name,
    sport: 'Padel',
    activity: null, // the sport's usual kind of event
    date: day(t.date),
    end_date: null,
    start_time: time(t.startTime),
    end_time: time(t.endTime),
    location: typeof t.location === 'string' && t.location.trim() ? t.location.trim() : null,
    participants: planned ?? confirmed,
    participation_fee: num(t.entryFee),
    venue_fee: null, // not known in the padel app: set on the event here
    advance_fee: num(t.advanceFee),
    status: 'planned',
    // Shown on the public calendar (routes/publicCalendar.js): padel tournaments have no drafts.
    listed: t.status !== 'CANCELLED',
    prizes: prizeList(t.prizes),
    players: personList(t.players, tickFor(num(t.entryFee), num(t.advanceFee))),
    withdrawals: withdrawalList(t.withdrawals, tickFor(num(t.entryFee), num(t.advanceFee))),
    notes: lines(
      `${type}${level ? ` · ${level}` : ''}`,
      planned !== null
        ? `Planned for ${planned} players — the income assumes it fills up`
        : t.maxPlayers ? `Up to ${t.maxPlayers} players` : null,
      t.advanceFee ? `Advance: ${t.advanceFee} RON per person` : null,
      t.prizeNotes ? `Other prizes: ${t.prizeNotes}` : null,
    ),
  };
}

/**
 * A hike, via ferrata or general event (hikes app's Hike + confirmedCount + url). Drafts are synced too, but
 * aren't listed on the public calendar. Its notes aren't taken (they're for participants); notes typed here are kept.
 * Hike price = entry fee, plus accommodation when there is one (the accommodation is the venue's part).
 * Via ferrata: the hikes app keeps its total price in accommodationPrice.
 * General event: its sport is the event type picked in the hikes app (e.g. Running), its price the entry fee.
 */
function mapHike(h) {
  if (h.type === 'event') return mapGeneralEvent(h);
  const via = h.type === 'via_ferrata';
  const lodging = !via && h.hasAccommodation ? num(h.accommodationPrice) : 0;
  const price = via ? num(h.accommodationPrice) || num(h.entryFee) : num(h.entryFee) + lodging;
  const end = via ? null : day(h.endDate);
  const multiDay = end && end > day(h.date);
  return {
    name: h.title,
    sport: 'Hiking',
    activity: via ? 'Via ferrata' : multiDay || h.hasAccommodation ? 'Weekend at a cabin + hike' : 'Day hike',
    date: day(h.date),
    end_date: multiDay ? end : null,
    location: [...new Set([h.destination, h.mountainRange].filter(Boolean))].join(', ') || null,
    participants: num(h.confirmedCount),
    participation_fee: price,
    venue_fee: lodging || null,
    status: h.status === 'cancelled' ? 'cancelled' : 'planned',
    listed: h.status !== 'draft' && h.status !== 'cancelled',
    ...signUps(h, price),
    // No notes: a hike's details and description are written for its participants, not for this app.
  };
}

function mapGeneralEvent(h) {
  const end = day(h.endDate);
  return {
    name: h.title,
    // One of this app's event types (the hikes app offers them from GET /api/public/event-types).
    sport: typeof h.category === 'string' && h.category.trim() ? h.category.trim() : 'Other',
    activity: null,
    date: day(h.date),
    end_date: end && end > day(h.date) ? end : null,
    start_time: time(h.meetingTime),
    end_time: time(h.endTime),
    location: [...new Set([h.destination, h.meetingPoint].filter(Boolean))].join(', ') || null,
    participants: num(h.confirmedCount),
    participation_fee: num(h.entryFee),
    venue_fee: null,
    status: h.status === 'cancelled' ? 'cancelled' : 'planned',
    listed: h.status !== 'draft' && h.status !== 'cancelled',
    ...signUps(h, num(h.entryFee)),
  };
}

// The events site's sign-up list (everyone signed up, friends too; paid = confirmed) and who pulled out, like padel's.
const signUps = (h, price) => ({ players: personList(h.players, tickFor(price, 0)), withdrawals: withdrawalList(h.withdrawals, tickFor(price, 0)) });

export const SOURCES = {
  padel: { label: 'Padel app', map: mapPadel },
  hikes: { label: 'Hikes app', map: mapHike },
};

// The fields a source owns. A field is overwritten only when the source's value for it changed since
// the last push, so whatever was corrected by hand here (e.g. the venue part, notes) is kept otherwise.
export const SYNCED_FIELDS = ['name', 'date', 'end_date', 'start_time', 'end_time', 'location', 'participants', 'participation_fee',
  'venue_fee', 'advance_fee', 'notes', 'status', 'prizes'];
