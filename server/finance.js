// All money maths for events, the profit split and the funds lives here, so every
// page (event, month, sport, dashboard) reports the same numbers.
import { db, getPointsRates, getSplit, getStartingBalance, getTaskShares, splitResolver } from './db.js';
import { eventTaskShares, manualTaskPoints, TASKS } from './domain/tasks.js';
import { openVouchers } from './domain/vouchers.js';
import { r2, sumBy, toBani, toRon } from './domain/money.js';
import { currency } from './domain/business.js';
import { hasStockSales } from './domain/stock.js';
import { httpError } from './http.js';
import { errorFields, log } from './log.js';

// Event status values in the DB: 'planned' = live (still being set up / running),
// 'completed' = finalized (counts towards the funds), 'cancelled'.
export const FINALIZED = 'completed';
export const LIVE = 'planned';

// Discount rows and attendees are matched by name (rows keep the People name, renames included), folded.
/** SQL: discount row `d` is for someone who dropped out (any choice). It no longer counts: no member price lowers
 *  the fees and no fund pays a discount for someone who didn't come. */
export const discountDroppedSql = (d = 'd') => `fold(${d}.name) IN (SELECT fold(a.name) FROM event_attendees a
  WHERE a.event_id = ${d}.event_id AND a.dropped IS NOT NULL)`;
// People let in free "as if they hadn't signed up" don't bring in a fee (nor a per-person venue cost); one who
// dropped out isn't let in at all, so isn't taken off.
const SKIPPED = `(SELECT COUNT(*) FROM event_discounts d WHERE d.event_id = e.id AND d.free = 'skip' AND NOT ${discountDroppedSql()})`;
const COUNTED = `MAX(e.participants - ${SKIPPED}, 0)`;
// The venue's part of one person's price: with a two-part price, the price less the community part;
// otherwise the venue cost per person (with a fixed venue: what members pay).
const VENUE_PART = 'MIN(e.participation_fee, CASE WHEN e.price_parts = 1 THEN MAX(e.participation_fee - e.community_fee, 0) ELSE e.venue_fee END)';

/** SQL: attendee `a`'s own price at event `e`: the price less their member price, discount or what we pay for them. */
export const ownPriceSql = (a = 'a', e = 'e') => `MAX(${e}.participation_fee - COALESCE((SELECT SUM(d.amount) FROM event_discounts d
  WHERE d.event_id = ${a}.event_id AND fold(d.name) = fold(${a}.name)), 0), 0)`;
/** SQL: what attendee `a` paid us at event `e`: their own price if in full, the advance (at most that) if only the
 *  advance, else 0. */
export function paidInSql(a = 'a', e = 'e') {
  const own = ownPriceSql(a, e);
  return `CASE WHEN ${a}.paid = 1 THEN ${own} WHEN ${a}.advance_paid = 1 THEN MIN(${e}.advance_fee, ${own}) ELSE 0 END`;
}

// The reduced prices that count, summed per event in one pass (a dropped person's row is left out, see above).
// Free, we pay: the general fund pays only their venue part; the community part is let off (we don't pay
// ourselves what they'd have paid us), like a member price. Discounts (`discounts`: all given) are paid by the
// general fund, except one-off amounts (one_off, only ever set on a discount): they come out of the event.
const DISCOUNT_SUMS = `
  SELECT d.event_id,
    SUM(CASE WHEN d.member = 0 AND d.free IS NULL THEN d.amount ELSE 0 END) AS discounts,
    COUNT(CASE WHEN d.member = 0 AND d.free IS NULL THEN 1 END) AS discount_count,
    SUM(CASE WHEN d.one_off = 1 THEN d.amount ELSE 0 END) AS oneoff_discounts,
    COUNT(CASE WHEN d.one_off = 1 THEN 1 END) AS oneoff_count,
    SUM(CASE WHEN d.free = 'paid' THEN MIN(d.amount, ${VENUE_PART}) ELSE 0 END) AS covered_fees,
    SUM(CASE WHEN d.free = 'paid' THEN d.amount - MIN(d.amount, ${VENUE_PART}) ELSE 0 END) AS covered_waived,
    COUNT(CASE WHEN d.free = 'paid' THEN 1 END) AS covered_count,
    SUM(CASE WHEN d.member = 1 THEN d.amount ELSE 0 END) AS member_discounts,
    COUNT(CASE WHEN d.member = 1 THEN 1 END) AS member_count
  FROM event_discounts d JOIN events e ON e.id = d.event_id
  WHERE NOT ${discountDroppedSql()} GROUP BY d.event_id`;
const SUM_COLS = ['discounts', 'discount_count', 'oneoff_discounts', 'oneoff_count', 'covered_fees', 'covered_waived', 'covered_count', 'member_discounts', 'member_count'];

const EVENT_SQL = `
  SELECT e.*, et.name AS type_name, et.is_sport, et.points_factor, a.name AS activity_name, a.organizer_points AS activity_points,
    ${SKIPPED} AS free_skip_count, ${COUNTED} AS counted_participants,
    CASE WHEN e.price_parts = 1 AND e.venue_mode = 'fixed' AND e.participants > 0
      THEN ROUND(e.venue_total * ${COUNTED} * 1.0 / e.participants) + ${COUNTED} * e.community_fee
      ELSE ${COUNTED} * e.participation_fee END AS fee_gross,
    CASE WHEN e.venue_mode = 'fixed' THEN e.venue_total ELSE ${COUNTED} * e.venue_fee END AS venue_cost,
    ${SUM_COLS.map((c) => `COALESCE(ds.${c}, 0) AS ${c}`).join(', ')},
    (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t WHERE t.event_id = e.id AND t.kind = 'income') AS other_income,
    -- What we kept from people who dropped out: exactly what they paid (see paidInSql), fee income on top of the
    -- counted participants. The venue never charges for them, so all of it is profit.
    (SELECT COALESCE(SUM(${paidInSql()}), 0) FROM event_attendees a WHERE a.event_id = e.id AND a.dropped = 'kept') AS kept_advances,
    (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.event_id = e.id AND t.kind = 'expense' AND COALESCE(c.cost_group, 'organizing') = 'organizing') AS organizing,
    (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t JOIN categories c ON c.id = t.category_id
       WHERE t.event_id = e.id AND t.kind = 'expense' AND c.cost_group = 'benefit') AS benefit_tx,
    (SELECT COALESCE(SUM(s.qty * s.unit_price), 0) FROM event_stock s JOIN stock_items i ON i.id = s.item_id
       WHERE s.event_id = e.id AND i.prepaid = 0) AS stock_cost,
    (SELECT COUNT(*) FROM transactions t WHERE t.event_id = e.id) AS tx_count,
    (SELECT COALESCE(SUM(h.points), 0) FROM event_highlights h WHERE h.event_id = e.id) AS impact_points
  FROM events e JOIN event_types et ON et.id = e.type_id LEFT JOIN activities a ON a.id = e.activity_id
  LEFT JOIN (${DISCOUNT_SUMS}) ds ON ds.event_id = e.id`;

/** Split a profit (RON) into founders' and community parts. Losses split the same way. */
function splitProfit(profit, split = getSplit()) {
  const standard = (profit * split.foundersStandard) / 100;
  const points = (profit * split.foundersPoints) / 100;
  const community = profit - standard - points;
  const general = (community * split.generalShare) / 100;
  return {
    founders: r2(standard + points), standard: r2(standard), points: r2(points),
    community: r2(community), general: r2(general), sport: r2(community - general),
  };
}

/**
 * Points an event earns, in four parts, each times its weight from Settings and the sport's multiplier:
 *   time   — its activity's points from the points table (what organising it takes)
 *   people — points per so many participants (counted ones), times how much profit they brought: in full
 *            from `peopleProfit` RON of profit per person, less below it, none for an event without profit
 *   money  — points per so many RON of profit; an estimate until the month closes (see computeRealPoints)
 *   impact — the points of what made it special (collaboration, special guest…)
 */
function eventPoints(e, profit, rates = getPointsRates()) {
  const factor = e.points_factor ?? 1;
  const time = (e.activity_points || 0) * rates.wTime * factor;
  const count = e.counted_participants || 0;
  const peopleScale = profit <= 0 || !count ? 0 : rates.peopleProfit > 0 ? Math.min(profit / count / rates.peopleProfit, 1) : 1;
  const people = rates.peopleStep > 0 ? (count / rates.peopleStep) * rates.peoplePoints * peopleScale * rates.wPeople * factor : 0;
  const money = rates.moneyStep > 0 && profit > 0 ? (profit / rates.moneyStep) * rates.moneyPoints * rates.wProfit * factor : 0;
  const impact = (e.impact_points || 0) * rates.wImpact * factor;
  return { time: r2(time), people: r2(people), peopleScale: r2(peopleScale), money: r2(money), impact: r2(impact), total: r2(time + people + money + impact), factor };
}

function shapeEvent(e, split = getSplit(), rates = getPointsRates()) {
  // Not a sport (e.g. Social): no sport fund, the community's share all goes to the general fund.
  if (e.is_sport === 0) split = { ...split, generalShare: 100 };
  // Fee income = people × fee − what members don't pay (they pay only the venue's part) − one-off discount
  // amounts (they come out of the event), plus what we kept from
  // people who dropped out (what they paid). A dropped person's member price or discount doesn't count.
  // The venue (people × venue fee, or a fixed total) is an organizing cost. People let in free
  // without signing up aren't counted at all.
  // Saved discounts and the venue part of people let in free that we pay for come out of the general
  // community fund, not the event: its fees count those as paid, and `fund_paid` is spent from the
  // general fund once the event is finalized (see computeFunds / computeYear). Their community part is
  // let off (covered_waived): money we don't get, like a member price — we don't pay it to ourselves.
  const feeGross = toRon(e.fee_gross), discounts = toRon(e.discounts), memberDiscounts = toRon(e.member_discounts);
  const coveredWaived = toRon(e.covered_waived), oneoffDiscounts = toRon(e.oneoff_discounts);
  const keptAdvances = toRon(e.kept_advances);
  const letOff = r2(memberDiscounts + coveredWaived + oneoffDiscounts); // money we don't get
  const feeIncome = r2(feeGross - letOff + keptAdvances), otherIncome = toRon(e.other_income);
  const venueCost = toRon(e.venue_cost), stockCost = toRon(e.stock_cost), coveredFees = toRon(e.covered_fees);
  const fundDiscounts = r2(discounts - oneoffDiscounts);
  const fundPaid = r2(fundDiscounts + coveredFees);
  const organizing = r2(toRon(e.organizing) + venueCost);
  const benefits = r2(toRon(e.benefit_tx) + stockCost);
  const income = r2(feeIncome + otherIncome), expenses = r2(organizing + benefits);
  const profit = r2(income - expenses);
  const { benefit_tx, points: pointsSet, ...rest } = e;
  const auto = eventPoints(e, profit, rates);
  return {
    points_auto: auto, points: e.points_manual ? pointsSet : auto.total,
    ...rest, budget: toRon(e.budget), community_fee: toRon(e.community_fee), participation_fee: toRon(e.participation_fee), venue_fee: toRon(e.venue_fee), advance_fee: toRon(e.advance_fee), venue_total: toRon(e.venue_total),
    fee_gross: feeGross, discounts, oneoff_discounts: oneoffDiscounts, fund_discounts: fundDiscounts, fund_discount_count: e.discount_count - e.oneoff_count, let_off: letOff, member_discounts: memberDiscounts, venue_cost: venueCost, kept_advances: keptAdvances, fee_income: feeIncome, other_income: otherIncome, organizing, benefits, stock_cost: stockCost, covered_fees: coveredFees, covered_waived: coveredWaived, fund_paid: fundPaid,
    income, expenses, profit, split: splitProfit(profit, split),
  };
}

// Each event is split with the targets of its own month. In a closed month, events use their real
// points (points_estimate keeps the estimate); `real = false` gives the estimates only.
function rawEvents(where = '', params = [], order = 'ORDER BY e.date', real = true) {
  const splitFor = splitResolver(), rates = getPointsRates();
  const closed = real ? closedMonths() : new Map();
  return db.prepare(`${EVENT_SQL} ${where} ${order}`).all(...params).map((e) => {
    const s = shapeEvent(e, splitFor(e.date.slice(0, 7)), rates);
    const fixed = closed.get(s.date.slice(0, 7))?.data[s.id];
    s.points_estimate = s.points;
    s.points_real = fixed && !s.points_manual ? fixed : null;
    if (s.points_real) s.points = fixed.total;
    return s;
  });
}

/* ------------------------------------------------- real points per month */

// During the month an event's points are an estimate. When the month closes (on the 1st), the month's
// profit decides: each finalized event's profit points are multiplied by (month's profit ÷ the profit
// of the events that made one), so the profit points shared out match what the month really made —
// events at a loss pull everyone's down, and if the month made nothing there are none. Time,
// participants and impact points, and points set by hand, don't change.

const closedMonths = () => new Map(db.prepare('SELECT * FROM month_points').all()
  .map((r) => [r.month, { ...r, data: JSON.parse(r.data), profit: toRon(r.profit) }]));

/** What the month's real points are with today's numbers (not stored). */
function computeRealPoints(ym) {
  const events = rawEvents("WHERE strftime('%Y-%m', e.date) = ? AND e.status = 'completed'", [ym], 'ORDER BY e.date', false);
  const profit = sumBy(events, (e) => e.profit);
  const gains = events.reduce((a, e) => a + Math.max(e.profit, 0), 0);
  const scale = gains > 0 ? Math.min(Math.max(profit, 0) / gains, 1) : 0;
  return {
    month: ym, profit, gains: r2(gains), scale,
    events: events.map((e) => {
      const a = e.points_auto;
      const money = e.points_manual ? null : r2(a.money * scale);
      return { id: e.id, name: e.name, date: e.date, type_name: e.type_name, profit: e.profit, estimate: e.points_estimate,
        manual: !!e.points_manual, time: a.time, people: a.people, impact: a.impact, money_estimate: a.money, money,
        total: e.points_manual ? e.points_estimate : r2(a.time + a.people + a.impact + money) };
    }),
  };
}

/** Calculates and freezes a month's real points (userId null = automatic). */
export function closeMonth(ym, userId = null) {
  const r = computeRealPoints(ym);
  const data = Object.fromEntries(r.events.map((e) => [e.id, { time: e.time, people: e.people, impact: e.impact, money: e.money, total: e.total, manual: e.manual }]));
  db.prepare(`INSERT INTO month_points (month, data, profit, scale, calculated_at, calculated_by) VALUES (?, ?, ?, ?, datetime('now'), ?)
    ON CONFLICT(month) DO UPDATE SET data = excluded.data, profit = excluded.profit, scale = excluded.scale,
      calculated_at = excluded.calculated_at, calculated_by = excluded.calculated_by`)
    .run(ym, JSON.stringify(data), toBani(r.profit), r.scale, userId);
  return r;
}

/** The monthly review: estimates, the frozen real points, and whether they're out of date. */
export function reviewMonth(ym) {
  const row = db.prepare('SELECT m.*, u.name AS by_name FROM month_points m LEFT JOIN users u ON u.id = m.calculated_by WHERE month = ?').get(ym);
  const now = computeRealPoints(ym);
  const stored = row ? JSON.parse(row.data) : null;
  const same = stored && now.events.length === Object.keys(stored).length
    && now.events.every((e) => stored[e.id] && Math.abs(stored[e.id].total - e.total) < 0.01);
  const live = db.prepare("SELECT COUNT(*) n FROM events WHERE strftime('%Y-%m', date) = ? AND status = 'planned'").get(ym).n;
  return {
    month: ym, now, live,
    closed: row ? { at: row.calculated_at, by: row.by_name || null, auto: row.calculated_by == null, profit: toRon(row.profit), scale: row.scale,
      data: stored, outOfDate: !same } : null,
    canClose: ym < new Date().toISOString().slice(0, 7),
  };
}

/** After the points rules change (points table, weights, rates, sport multiplier): every closed month's
 *  real points are calculated again, so past events follow the new rules too. */
export function recalcClosedMonths(userId = null) {
  const months = db.prepare('SELECT month FROM month_points ORDER BY month').all().map((r) => r.month);
  for (const m of months) closeMonth(m, userId);
  return months;
}

/** On the 1st (checked hourly): every past month with finalized events and no real points yet gets them. */
function closeDueMonths() {
  const current = new Date().toISOString().slice(0, 7);
  const due = db.prepare(`SELECT DISTINCT strftime('%Y-%m', date) AS m FROM events WHERE status = 'completed'
    AND strftime('%Y-%m', date) < ? AND strftime('%Y-%m', date) NOT IN (SELECT month FROM month_points) ORDER BY m`).all(current);
  for (const { m } of due) {
    try { closeMonth(m); log('info', `Real points calculated for ${m}`); } catch (e) { log('error', `Real points for ${m} failed`, errorFields(e)); }
  }
  return due.map((d) => d.m);
}

export function startPointsSchedule() {
  setTimeout(closeDueMonths, 30 * 1000).unref();
  setInterval(closeDueMonths, 60 * 60 * 1000).unref();
}

/**
 * Task lines of events: each task gets its share (%) of the event's points, and the people on it
 * share those equally. free = 1: done for free, the points are the community's.
 */
export function taskLines(where = '1', params = []) {
  const shares = getTaskShares();
  const lines = db.prepare(`
    SELECT t.id, t.event_id, t.task, t.person_id, t.free, p.name AS person_name, p.is_founder, e.points AS event_points,
      e.name AS title, e.date, e.status, e.skipped_tasks, e.task_points, a.name AS activity_name, e.type_id, et.name AS type_name,
      (SELECT COUNT(*) FROM event_tasks x WHERE x.event_id = t.event_id AND x.task = t.task) AS sharing
    FROM event_tasks t JOIN events e ON e.id = t.event_id JOIN people p ON p.id = t.person_id
    LEFT JOIN activities a ON a.id = e.activity_id LEFT JOIN event_types et ON et.id = e.type_id
    WHERE ${where} ORDER BY e.date, t.id`).all(...params);
  // An event's points depend on its profit unless typed by hand, so they come from the shaped event.
  const ids = [...new Set(lines.map((l) => l.event_id))];
  const points = new Map(ids.length ? rawEvents(`WHERE e.id IN (${ids.map(() => '?').join(',')})`, ids).map((e) => [e.id, e.points]) : []);
  return lines.map((l) => {
    const total = points.get(l.event_id) ?? 0;
    const share = eventTaskShares(l.skipped_tasks, shares)[l.task];
    const byHand = manualTaskPoints(l.task_points)[l.task];
    const taskTotal = byHand ?? (total * share) / 100;
    return { ...l, event_points: total, manual: byHand !== undefined, points: r2(taskTotal / l.sharing) };
  });
}

/**
 * Points of tasks nobody is on (never assigned, or everyone was removed) per event: like tasks done
 * for free, they're the community's — their money goes to the event's fund instead of being shared
 * out among the other organisers. Tasks marked "not needed" have no points (they went to the others).
 *
 * Only for events from NOBODY_TO_FUND_FROM on: older events (many imported without any tasks) keep
 * the rule they were paid out under — their empty tasks' points weren't counted at all.
 */
const NOBODY_TO_FUND_FROM = process.env.NOBODY_TO_FUND_FROM || '2026-11-01';

function unassignedTaskPoints(allEvents) {
  const out = new Map();
  const events = allEvents.filter((e) => e.date >= NOBODY_TO_FUND_FROM);
  if (!events.length) return out;
  const shares = getTaskShares();
  const staffed = new Set(db.prepare(`SELECT DISTINCT event_id || ':' || task AS k FROM event_tasks
    WHERE event_id IN (${events.map(() => '?').join(',')})`).all(...events.map((e) => e.id)).map((r) => r.k));
  for (const e of events) {
    const share = eventTaskShares(e.skipped_tasks, shares), byHand = manualTaskPoints(e.task_points);
    let pts = 0;
    for (const t of TASKS) {
      if (!share[t] && byHand[t] === undefined) continue; // not needed
      if (staffed.has(`${e.id}:${t}`)) continue;
      pts += byHand[t] ?? ((e.points || 0) * share[t]) / 100;
    }
    if (pts > 0) out.set(e.id, r2(pts));
  }
  return out;
}

/** Stock purchases with the points they earn the buyer: amount ÷ step × points, by kind. */
export function purchaseLines(where = '1', params = []) {
  const rates = getPointsRates();
  return db.prepare(`
    SELECT sp.*, p.name AS person_name, h.name AS holder_name, i.name AS item_name, i.unit
    FROM stock_purchases sp JOIN people p ON p.id = sp.person_id JOIN stock_items i ON i.id = sp.item_id
    LEFT JOIN people h ON h.id = sp.holder_id WHERE ${where} ORDER BY sp.date DESC, sp.id DESC`).all(...params).map((l) => {
    const amount = toRon(l.amount);
    const [step, pts] = l.kind === 'merch' ? [rates.merchStep, rates.merchPoints] : [rates.itemsStep, rates.itemsPoints];
    return { ...l, amount, points: step > 0 ? r2((amount / step) * pts) : 0 };
  });
}

/** Stock sales with the points they earn the seller: profit (price − cost, frozen on the sale) ÷ step × points; none at a loss. */
export function saleLines(where = '1', params = []) {
  if (!hasStockSales()) return [];
  const { salesStep: step, salesPoints: pts } = getPointsRates();
  return db.prepare(`
    SELECT ss.*, p.name AS person_name, i.name AS item_name, i.unit FROM stock_sales ss
    JOIN people p ON p.id = ss.seller_id JOIN stock_items i ON i.id = ss.item_id
    WHERE ${where} ORDER BY ss.date DESC, ss.id DESC`).all(...params).map((l) => {
    // From bani, rounded like the sale's transaction, so the revenue is what the fund got.
    const revenue = toRon(Math.round(l.unit_price * l.qty)), profit = toRon(Math.round((l.unit_price - l.unit_cost) * l.qty));
    return { ...l, person_id: l.seller_id, unit_price: toRon(l.unit_price), unit_cost: toRon(l.unit_cost), revenue, profit,
      points: step > 0 && profit > 0 ? r2((profit / step) * pts) : 0 };
  });
}

/**
 * Money earned by tasks done for free — and by tasks nobody is on — per finalized event: the
 * organisers' pool of its month is shared by points, and those points' part goes to the event's
 * fund instead of a person.
 */
function freeTaskMoney() {
  const pool = new Map(), points = new Map(), free = new Map(), monthOfEvent = new Map();
  const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  const lines = taskLines("e.status = 'completed'");
  const completed = rawEvents("WHERE e.status = 'completed'");
  // Tasks nobody is on count like tasks done for free.
  const nobody = unassignedTaskPoints(completed);
  if (!lines.some((l) => l.free) && !nobody.size) return free;
  for (const e of completed) {
    monthOfEvent.set(e.id, e.date.slice(0, 7));
    add(pool, e.date.slice(0, 7), e.split.points);
  }
  for (const l of lines) {
    add(points, l.date.slice(0, 7), l.points);
    if (l.free) add(free, l.event_id, l.points);
  }
  for (const [id, pts] of nobody) {
    add(points, monthOfEvent.get(id), pts);
    add(free, id, pts);
  }
  for (const c of db.prepare("SELECT strftime('%Y-%m', date) AS ym, SUM(points) AS n FROM contributions GROUP BY ym").all()) add(points, c.ym, c.n);
  for (const l of [...purchaseLines(), ...saleLines()]) add(points, l.date.slice(0, 7), l.points);
  const money = new Map();
  for (const [id, fp] of free) {
    const ym = monthOfEvent.get(id), total = points.get(ym);
    if (total) money.set(id, r2((pool.get(ym) * fp) / total));
  }
  return money;
}

export function loadEvents(where = '', params = [], order = 'ORDER BY e.date') {
  const list = rawEvents(where, params, order);
  const free = list.some((e) => e.status === FINALIZED) ? freeTaskMoney() : new Map();
  for (const e of list) {
    const amt = free.get(e.id) || 0;
    const s = e.split;
    s.freeTasks = amt;
    s.freeTo = e.is_sport === 0 ? 'general' : 'sport';
    if (!amt) continue;
    s.points = r2(s.points - amt); s.founders = r2(s.founders - amt);
    s.community = r2(s.community + amt); s[s.freeTo] = r2(s[s.freeTo] + amt);
  }
  return list;
}

/** Transactions not tied to an event: money spent from (reinvested) or added to a fund. */
export function loadFundTx(where = '', params = []) {
  return db.prepare(`
    SELECT t.*, c.name AS category_name, et.name AS fund_name, fp.name AS part_name, u.name AS created_by_name FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN event_types et ON et.id = t.fund_sport_id
    LEFT JOIN fund_parts fp ON fp.id = t.fund_part_id
    LEFT JOIN users u ON u.id = t.created_by
    WHERE t.event_id IS NULL ${where} ORDER BY t.date`).all(...params).map((t) => ({ ...t, amount: toRon(t.amount) }));
}

// What a move between funds does to the sport's fund: + when it goes to the sport, − when it leaves it.
// The general fund gets the opposite.
const toSportSql = "CASE f.direction WHEN 'to_sport' THEN f.amount ELSE -f.amount END";

/** Money moved between the general fund and a sport's fund, oldest first; `toSport` is the signed amount (above). */
export function loadTransfers(where = '', params = []) {
  return db.prepare(`SELECT f.*, ${toSportSql} AS toSport, et.name AS sport_name, u.name AS created_by_name FROM fund_transfers f
    JOIN event_types et ON et.id = f.sport_id LEFT JOIN users u ON u.id = f.created_by
    ${where} ORDER BY f.date, f.id`).all(...params).map((t) => ({ ...t, amount: toRon(t.amount), toSport: toRon(t.toSport) }));
}

const sports = () => db.prepare('SELECT id, name, is_sport FROM event_types ORDER BY name').all();
// reinvested = everything spent from the fund; for the general fund that includes event discounts (discounts).
// moved: net money moved in (+) or out (−) between this fund and another (fund_transfers) — not earned or spent.
const FUND_SUMS = ['starting', 'allocated', 'topups', 'moved', 'reinvested', 'discounts', 'pending'];
const blankFund = () => ({ ...Object.fromEntries(FUND_SUMS.map((k) => [k, 0])), balance: 0, events: 0 });

function finishFund(f) {
  for (const k of FUND_SUMS) f[k] = r2(f[k]);
  f.balance = r2(f.starting + f.allocated + f.topups + f.moved - f.reinvested);
  return f;
}

/** All-time fund balances: general community fund and one per sport. */
export function computeFunds() {
  const general = blankFund();
  const bySport = new Map(sports().map((s) => [s.id, { id: s.id, name: s.name, is_sport: s.is_sport, ...blankFund() }]));
  const start = getStartingBalance();
  general.starting = Number(start.general) || 0;
  for (const [id, amount] of Object.entries(start.sports)) if (bySport.has(Number(id))) bySport.get(Number(id)).starting = Number(amount) || 0;
  for (const e of loadEvents("WHERE e.status IN ('completed', 'planned')")) {
    const s = bySport.get(e.type_id);
    if (e.status === FINALIZED) {
      general.allocated += e.split.general;
      general.reinvested += e.fund_paid; // the event's discounts are paid by the general fund
      general.discounts += e.fund_paid;
      s.allocated += e.split.sport;
      s.events++;
      general.events++;
    } else {
      general.pending += e.split.general - e.fund_paid;
      s.pending += e.split.sport;
    }
  }
  // Payouts left to the community: the general fund gets them instead of the people.
  general.allocated += toRon(db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM payouts WHERE to_fund = 1').get().s);
  for (const t of loadFundTx()) {
    const f = t.fund_sport_id ? bySport.get(t.fund_sport_id) : general;
    if (!f) continue;
    if (t.kind === 'expense') f.reinvested += t.amount;
    else f.topups += t.amount;
  }
  for (const m of db.prepare(`SELECT f.sport_id, SUM(${toSportSql}) AS s FROM fund_transfers f GROUP BY f.sport_id`).all()) {
    const s = bySport.get(m.sport_id);
    if (!s) continue;
    s.moved += toRon(m.s); general.moved -= toRon(m.s);
  }
  const list = [...bySport.values()].filter((s) => s.is_sport).map(({ is_sport, ...f }) => finishFund(f));
  return {
    general: finishFund(general),
    sports: list,
    sportsTotal: finishFund(list.reduce((a, s) => {
      for (const k of [...FUND_SUMS, 'events']) a[k] += s[k];
      return a;
    }, blankFund())),
  };
}

const monthOf = (d) => Number(d.slice(5, 7));

/** Month-by-month figures for one year (finalized events only). */
export function computeYear(year) {
  const y = String(year);
  const list = sports();
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1, income: 0, expenses: 0, profit: 0, founders: 0, standard: 0, points: 0, general: 0, sport: 0,
    reinvestedGeneral: 0, reinvestedSport: 0, discounts: 0, topups: 0, events: 0, live: 0,
    bySport: Object.fromEntries(list.map((s) => [s.id, { allocated: 0, reinvested: 0, profit: 0, events: 0 }])),
  }));
  const events = loadEvents("WHERE strftime('%Y', e.date) = ? AND e.status != 'cancelled'", [y]);
  for (const e of events) {
    const m = months[monthOf(e.date) - 1];
    if (e.status !== FINALIZED) { m.live++; continue; }
    m.events++;
    m.income += e.income; m.expenses += e.expenses; m.profit += e.profit;
    m.reinvestedGeneral += e.fund_paid; m.discounts += e.fund_paid; // discounts are paid by the general fund
    for (const k of ['founders', 'standard', 'points', 'general', 'sport']) m[k] += e.split[k];
    const s = m.bySport[e.type_id];
    s.allocated += e.split.sport; s.profit += e.profit; s.events++;
  }
  for (const p of db.prepare("SELECT month, SUM(amount) AS s FROM payouts WHERE to_fund = 1 AND substr(month, 1, 4) = ? GROUP BY month").all(y))
    months[monthOf(p.month) - 1].general += toRon(p.s); // payouts left to the general fund
  for (const t of loadFundTx("AND strftime('%Y', t.date) = ?", [y])) {
    const m = months[monthOf(t.date) - 1];
    if (t.kind === 'income') { m.topups += t.amount; continue; }
    if (t.fund_sport_id) { m.reinvestedSport += t.amount; if (m.bySport[t.fund_sport_id]) m.bySport[t.fund_sport_id].reinvested += t.amount; }
    else m.reinvestedGeneral += t.amount;
  }
  for (const m of months) {
    for (const [k, v] of Object.entries(m)) if (typeof v === 'number' && k !== 'month') m[k] = r2(v);
    for (const s of Object.values(m.bySport)) for (const k of Object.keys(s)) s[k] = r2(s[k]);
  }
  return { year: Number(y), sports: list, months, events };
}

/**
 * Payouts for a month: founders share their % equally; organisers share theirs in proportion
 * to the points earned that month (event organisers of finalized events + standalone contributions).
 */
export function computeFounders(ym) {
  const split = splitResolver()(ym);
  const events = loadEvents("WHERE strftime('%Y-%m', e.date) = ? AND e.status != 'cancelled'", [ym]);
  const done = events.filter((e) => e.status === FINALIZED);
  const live = events.filter((e) => e.status === LIVE);
  const profit = sumBy(done, (e) => e.profit);
  // General vs sport fund comes from each event, since non-sport events give all of it to the general fund.
  // Money from tasks done for free is kept apart (freeTasks): it's part of the organisers' pool.
  const fromEvents = (list, total) => {
    const p = splitProfit(total, split);
    p.freeTasks = sumBy(list, (e) => e.split.freeTasks || 0);
    p.general = r2(list.reduce((s, e) => s + e.split.general - (e.split.freeTo === 'general' ? e.split.freeTasks || 0 : 0), 0));
    p.sport = r2(p.community - p.general);
    return p;
  };
  const pools = fromEvents(done, profit);
  const pending = fromEvents(live, sumBy(live, (e) => e.profit));

  // Every points line of the month, from event tasks and from standalone contributions.
  const ids = (list) => list.map((e) => e.id);
  const linesOf = (list) => (list.length ? taskLines(`t.event_id IN (${list.map(() => '?').join(',')})`, ids(list)) : []);
  const ledger = [
    ...linesOf(done).map((l) => ({ source: 'event', id: l.id, person_id: l.person_id, person_name: l.person_name, task: l.task, free: l.free,
      points: l.points, event_id: l.event_id, title: l.title, date: l.date, activity_name: l.activity_name, sharing: l.sharing,
      type_id: l.type_id, type_name: l.type_name })),
    ...db.prepare(`
      SELECT 'contribution' AS source, c.id, c.person_id, p.name AS person_name, NULL AS task, c.points, NULL AS event_id,
        COALESCE(c.note, a.name, 'Contribution') AS title, c.date, a.name AS activity_name, c.activity_id, c.note
      FROM contributions c JOIN people p ON p.id = c.person_id LEFT JOIN activities a ON a.id = c.activity_id
      WHERE strftime('%Y-%m', c.date) = ?`).all(ym),
    ...purchaseLines("strftime('%Y-%m', sp.date) = ?", [ym]).filter((l) => l.points).map((l) => ({
      source: 'purchase', id: l.id, person_id: l.person_id, person_name: l.person_name, task: null, kind: l.kind, points: l.points,
      event_id: null, title: `Bought ${l.qty} ${l.unit} ${l.item_name} · ${l.amount} ${currency()}`, date: l.date, activity_name: null })),
    ...saleLines("strftime('%Y-%m', ss.date) = ?", [ym]).filter((l) => l.points).map((l) => ({
      source: 'sale', id: l.id, person_id: l.person_id, person_name: l.person_name, task: null, points: l.points,
      event_id: null, title: `Sold ${l.qty} ${l.unit} ${l.item_name} · profit ${l.profit} ${currency()}`, date: l.date, activity_name: null })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const pendingPoints = sumBy(linesOf(live), (l) => l.points);
  // Tasks nobody was on: their points count in the month's total, but their money goes to the funds.
  const nobodyPoints = sumBy([...unassignedTaskPoints(done).values()], (v) => v);
  const totalPoints = r2(ledger.reduce((s, l) => s + l.points, 0) + nobodyPoints);
  const freePoints = sumBy(ledger.filter((l) => l.free), (l) => l.points);

  const founders = db.prepare('SELECT id, name FROM people WHERE is_founder = 1 AND active = 1 ORDER BY name').all();
  const people = new Map();
  const person = (id, name) => people.get(id) || people.set(id, { id, name, standard: 0, points: 0, pointsAmount: 0, lines: 0, freePoints: 0, pendingPoints: 0 }).get(id);
  for (const f of founders) person(f.id, f.name).standard = r2(pools.standard / founders.length);
  // Everyone with points this month is listed: points done for free (their money goes to a fund) and
  // points from live events (paid once the event is finalized) show next to them but earn nothing now.
  for (const l of linesOf(live)) person(l.person_id, l.person_name).pendingPoints += l.points;
  for (const l of ledger) {
    if (l.free) { person(l.person_id, l.person_name).freePoints += l.points; continue; } // done for free: the community's points
    const p = person(l.person_id, l.person_name);
    p.points += l.points;
    p.lines++;
  }
  for (const p of people.values()) { p.points = r2(p.points); p.freePoints = r2(p.freePoints); p.pendingPoints = r2(p.pendingPoints); }
  for (const p of people.values()) p.pointsAmount = totalPoints ? r2((pools.points * p.points) / totalPoints) : 0;
  // What was already sent for this month; someone paid earlier but no longer due shows as overpaid.
  // Awards (rows with `award`) are kept apart: they come off what's owed and off the person's points.
  const sent = db.prepare(`SELECT id, person_id, person_name, amount, to_fund, paid_at, award, created_at FROM payouts
    WHERE month = ? ORDER BY paid_at, id`).all(ym);
  for (const s of sent) if (!people.has(s.person_id)) person(s.person_id, s.person_name);
  const perPoint = totalPoints ? pools.points / totalPoints : 0;
  const payments = sent.filter((s) => !s.award);
  const awards = sent.filter((s) => s.award).map((s) => ({
    id: s.id, person_id: s.person_id, person_name: s.person_name, description: s.award, kind: s.to_fund ? 'benefit' : 'money',
    amount: toRon(s.amount), date: s.paid_at, points: perPoint ? r2(toRon(s.amount) / perPoint) : null,
  }));
  const rows = [...people.values()]
    .map((p) => {
      const total = r2(p.standard + p.pointsAmount);
      const mine = payments.filter((s) => s.person_id === p.id);
      const paid = toRon(mine.reduce((a, s) => a + s.amount, 0)), toFund = toRon(mine.reduce((a, s) => a + (s.to_fund ? s.amount : 0), 0));
      const awarded = sumBy(awards.filter((a) => a.person_id === p.id), (a) => a.amount);
      const awardPoints = perPoint ? r2(awarded / perPoint) : 0;
      const paidAt = mine.reduce((a, s) => (s.paid_at > a ? s.paid_at : a), '') || null;
      return { ...p, total, paid, toFund, awarded, awardPoints, netPoints: r2(p.points - awardPoints), paidAt,
        owed: r2(total - paid - awarded), founder: founders.some((f) => f.id === p.id) };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const paidAt = payments.reduce((a, s) => (s.paid_at > a ? s.paid_at : a), '') || null;
  return {
    month: ym, split, profit, pools, pending, liveEvents: live.length, pendingPoints, events: done, live,
    founders: founders.length, totalPoints, freePoints, nobodyPoints, people: rows, ledger, awards, perPoint: r2(perPoint),
    payout: {
      paidAt, due: sumBy(rows, (p) => p.total), paid: sumBy(rows, (p) => p.paid), awarded: sumBy(rows, (p) => p.awarded),
      awardedMoney: sumBy(awards.filter((a) => a.kind === 'money'), (a) => a.amount),
      owed: sumBy(rows, (p) => p.owed), toFund: sumBy(rows, (p) => p.toFund),
    },
    unassignedPoints: totalPoints ? 0 : pools.points, // nobody earned points: the organisers' share is not paid out
  };
}

/** Everything about one sport's fund, month by month across all time. */
export function computeSport(id) {
  const sport = db.prepare('SELECT id, name FROM event_types WHERE id = ?').get(id);
  if (!sport) return null;
  const events = loadEvents("WHERE e.type_id = ? AND e.status != 'cancelled'", [id], 'ORDER BY e.date DESC');
  const fundTx = loadFundTx('AND t.fund_sport_id = ?', [id]).reverse();
  const transfers = loadTransfers('WHERE f.sport_id = ?', [id]);
  const byMonth = new Map();
  const month = (ym) => byMonth.get(ym) || byMonth.set(ym, { month: ym, allocated: 0, reinvested: 0, topups: 0, moved: 0, profit: 0, income: 0, events: 0 }).get(ym);
  for (const e of events) {
    if (e.status !== FINALIZED) continue;
    const m = month(e.date.slice(0, 7));
    m.allocated += e.split.sport; m.profit += e.profit; m.income += e.income; m.events++;
  }
  for (const t of fundTx) {
    const m = month(t.date.slice(0, 7));
    if (t.kind === 'expense') m.reinvested += t.amount; else m.topups += t.amount;
  }
  for (const t of transfers) month(t.date.slice(0, 7)).moved += t.toSport;
  let running = Number(getStartingBalance().sports[id]) || 0; // what this sport's fund started with
  const months = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)).map((m) => {
    for (const k of ['allocated', 'reinvested', 'topups', 'moved', 'profit', 'income']) m[k] = r2(m[k]);
    running += m.allocated + m.topups + m.moved - m.reinvested;
    return { ...m, balance: r2(running) };
  });
  const fund = computeFunds().sports.find((s) => s.id === Number(id));
  // Parts of the fund (e.g. a sport's academy): what each has spent / received, all time.
  const parts = db.prepare('SELECT id, name FROM fund_parts WHERE sport_id = ? ORDER BY name').all(id).map((p) => {
    const own = fundTx.filter((t) => t.fund_part_id === p.id);
    const sum = (k) => sumBy(own.filter((t) => t.kind === k), (t) => t.amount);
    return { ...p, spent: sum('expense'), added: sum('income'), count: own.length };
  });
  return { sport, fund, months, events, fundTx, parts, transfers: transfers.reverse() };
}

/**
 * Everything about the general community fund, month by month across all time: the general share of
 * every event (all sports, and all of it for non-sport events), payouts left to the community, donations,
 * and what it paid for — its own spending and the events' discounts.
 */
export function computeGeneral() {
  const events = loadEvents("WHERE e.status IN ('completed', 'planned')", [], 'ORDER BY e.date DESC')
    .filter((e) => e.split.general || e.fund_paid);
  const fundTx = loadFundTx('AND t.fund_sport_id IS NULL').reverse();
  const payouts = db.prepare(`SELECT month, paid_at, SUM(amount) AS amount, COUNT(*) AS people FROM payouts
    WHERE to_fund = 1 GROUP BY month, paid_at ORDER BY paid_at DESC, month DESC`).all().map((p) => ({ ...p, amount: toRon(p.amount) }));
  const transfers = loadTransfers();
  const byMonth = new Map();
  const month = (ym) => byMonth.get(ym) || byMonth.set(ym, { month: ym, allocated: 0, payouts: 0, topups: 0, moved: 0, spent: 0, discounts: 0, events: 0 }).get(ym);
  for (const e of events) {
    if (e.status !== FINALIZED) continue;
    const m = month(e.date.slice(0, 7));
    m.allocated += e.split.general; m.discounts += e.fund_paid; m.events++;
  }
  for (const p of payouts) month(p.month).payouts += p.amount;
  for (const t of fundTx) {
    const m = month(t.date.slice(0, 7));
    if (t.kind === 'expense') m.spent += t.amount; else m.topups += t.amount;
  }
  for (const t of transfers) month(t.date.slice(0, 7)).moved -= t.toSport;
  const fund = computeFunds().general;
  let running = fund.starting;
  const months = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month)).map((m) => {
    for (const k of ['allocated', 'payouts', 'topups', 'moved', 'spent', 'discounts']) m[k] = r2(m[k]);
    running += m.allocated + m.payouts + m.topups + m.moved - m.spent - m.discounts;
    return { ...m, added: r2(m.allocated + m.payouts + m.topups), reinvested: r2(m.spent + m.discounts), balance: r2(running) };
  });
  return { fund, months, events, fundTx, payouts, transfers: transfers.reverse() };
}

/** Months that have payouts due or sent, with what is still owed for each. */
function computePayoutMonths() {
  const months = db.prepare(`
    SELECT DISTINCT strftime('%Y-%m', date) AS m FROM events WHERE status = 'completed'
    UNION SELECT DISTINCT strftime('%Y-%m', date) FROM contributions
    UNION SELECT DISTINCT month FROM payouts ORDER BY m`).all().map((r) => r.m);
  return months.map((m) => {
    const r = computeFounders(m);
    return { month: m, ...r.payout, unassigned: r.unassignedPoints };
  });
}

/**
 * Money the community holds: starting balance + finalized profit + donations − reinvested − payouts sent.
 * Equals the funds + payouts still owed (+ an organisers' share nobody earned points for).
 */
export function computeCash(funds = computeFunds()) {
  const months = computePayoutMonths();
  const sum = (k) => sumBy(months, (m) => m[k]);
  const profit = sumBy(loadEvents("WHERE e.status = 'completed'"), (e) => e.profit);
  const topups = r2(funds.general.topups + funds.sportsTotal.topups);
  const reinvested = r2(funds.general.reinvested + funds.sportsTotal.reinvested);
  // Left to the fund: still in the account. Cash awards left it; a benefit's value went to the general fund.
  const paid = r2(sum('paid') - sum('toFund') + sum('awardedMoney'));
  const starting = r2(funds.general.starting + funds.sportsTotal.starting);
  // Vouchers given but not used yet: still in the account, but the funds will pay them out.
  const vouchers = openVouchers();
  return {
    funds: r2(funds.general.balance + funds.sportsTotal.balance), openVouchers: { n: vouchers.n, pct: vouchers.pct, value: vouchers.value },
    balance: r2(starting + profit + topups - reinvested - paid), starting, profit, topups, reinvested, paid, owed: sum('owed'), unassigned: sum('unassigned'),
    unpaidMonths: months.filter((m) => m.owed >= 0.01), // paid more than calculated isn't "not paid"
  };
}

/** Records the payouts for a month: whatever each person is owed now (all of it the first time). */
// `amounts` ({ personId: RON }) records what was really sent, e.g. a round 700 each; without it,
// whatever each person is owed. `date` is when it was paid (today by default).
// `toFund`: what everyone is still owed goes to the general community fund instead of being sent.
// `requestId`: the form's own random id. If rows with it exist, this is the same submission again (a double
// click, a retry after a lost response): nothing more is recorded and the first result is returned.
// `personId` with `toFund`: only that person's remainder goes to the fund.
export function applyPayouts(ym, userId, { amounts, date, toFund = false, personId = null, requestId = null } = {}) {
  if (requestId) {
    const done = db.prepare('SELECT COUNT(*) AS n FROM payouts WHERE request_id = ?').get(requestId).n;
    if (done) return done;
  }
  const r = computeFounders(ym);
  const lines = toFund && personId != null ? r.people.filter((p) => p.id === personId && p.owed >= 0.01).map((p) => ({ id: p.id, name: p.name, amount: p.owed }))
    : toFund ? r.people.filter((p) => p.owed >= 0.01).map((p) => ({ id: p.id, name: p.name, amount: p.owed })) : amounts
    ? Object.entries(amounts).map(([id, v]) => ({ id: Number(id), amount: Number(v) || 0 })).filter((l) => Math.abs(l.amount) >= 0.01)
      .map((l) => ({ ...l, name: r.people.find((p) => p.id === l.id)?.name || db.prepare('SELECT name FROM people WHERE id = ?').get(l.id)?.name }))
    : r.people.filter((p) => Math.abs(p.owed) >= 0.01).map((p) => ({ id: p.id, name: p.name, amount: p.owed }));
  if (lines.some((l) => !l.name)) throw httpError(400, 'Unknown person');
  const ins = db.prepare(`INSERT INTO payouts (month, person_id, person_name, amount, paid_at, created_by, to_fund, request_id)
    VALUES (?, ?, ?, ?, COALESCE(?, date('now')), ?, ?, ?)`);
  for (const l of lines) ins.run(ym, l.id ?? null, l.name, toBani(l.amount), date || null, userId ?? null, toFund ? 1 : 0, requestId);
  return lines.length;
}

/**
 * Gives `personId` an award for month `ym`: cash or a benefit worth `amount` RON. It comes off what they're owed
 * for the month, and off their points at the month's money per point (see computeFounders).
 */
export function addAward(ym, userId, { personId, kind, description, amount, date }) {
  const r = computeFounders(ym);
  const name = r.people.find((p) => p.id === personId)?.name;
  if (!name) throw httpError(400, 'Only someone on this month’s payouts can get an award');
  return db.prepare(`INSERT INTO payouts (month, person_id, person_name, amount, paid_at, created_by, to_fund, award)
    VALUES (?, ?, ?, ?, COALESCE(?, date('now')), ?, ?, ?)`)
    .run(ym, personId, name, toBani(amount), date || null, userId ?? null, kind === 'benefit' ? 1 : 0, description).lastInsertRowid;
}
