// Event tasks. An event is worth `events.points`; each task gets a fixed share of that (set in
// Settings, see getTaskShares) and the people on a task share its points equally. Someone doing a
// task for free (event_tasks.free = 1) gives their points to the community: that money goes to the event's sport fund.
import { db } from '../db/connection.js';
import { getTaskShares } from '../db/settings.js';
import { need } from '../http.js';

export const TASKS = ['announce', 'signups', 'fees', 'logistics', 'hosting', 'buying'];

// What made an event special — its impact points: a collaboration (with a partner), a special guest,
// or another special thing (first edition, charity…). Points default from Settings, editable per line.
export const HIGHLIGHT_KINDS = ['collab', 'guest', 'special'];

/** The tasks a new event of this sport starts without: only padel needs someone buying items / prizes
 *  (balls, prizes). Other sports can still add it back on the event page. A comma list, like events.skipped_tasks. */
export const defaultSkippedTasks = (typeId) =>
  db.prepare("SELECT 1 FROM event_types WHERE id = ? AND name = 'Padel' COLLATE NOCASE").get(Number(typeId)) ? '' : 'buying';

/** events.skipped_tasks (a comma list) as an array. */
export const skippedTaskList = (csv) => String(csv || '').split(',').filter(Boolean);

/** An event's skipped tasks once its sport is `typeId` (an edit that changes the sport, or a copy made for another
 *  sport): buying is needed or not as for a new event of that sport, but stays needed while someone is on it or
 *  its points were typed by hand. */
export function skippedForSport(skipped, typeId, eventId = null) {
  const off = new Set(skippedTaskList(skipped));
  off.delete('buying');
  const inUse = eventId && (db.prepare("SELECT 1 FROM event_tasks WHERE event_id = ? AND task = 'buying'").get(eventId)
    || manualTaskPoints(db.prepare('SELECT task_points FROM events WHERE id = ?').get(eventId)?.task_points).buying !== undefined);
  if (defaultSkippedTasks(typeId) && !inUse) off.add('buying');
  return off.size < TASKS.length ? [...off].join(',') : String(skipped || ''); // at least one task stays
}

/** Tasks whose points were typed by hand for an event (events.task_points, JSON { task: points }). */
export const manualTaskPoints = (json) => { try { return JSON.parse(json || '{}') || {}; } catch { return {}; } };

/** Each task's share (%) for one event: the needed tasks share 100% in proportion to their usual shares. */
export function eventTaskShares(skipped = '', shares = getTaskShares()) {
  const off = new Set(skippedTaskList(skipped));
  const kept = TASKS.filter((t) => !off.has(t));
  const total = kept.reduce((a, t) => a + (Number(shares[t]) || 0), 0);
  return Object.fromEntries(TASKS.map((t) => [t, off.has(t) || !total ? 0 : ((Number(shares[t]) || 0) * 100) / total]));
}

/** Puts a person on an event's task. */
export function addTask(eventId, task, personId, free = false) {
  need(TASKS.includes(task), 'Unknown task');
  need(db.prepare('SELECT 1 FROM people WHERE id = ?').get(Number(personId)), 'Choose a person');
  need(!db.prepare('SELECT 1 FROM event_tasks WHERE event_id = ? AND task = ? AND person_id = ?').get(eventId, task, Number(personId)),
    'This person is already on that task');
  db.prepare('INSERT INTO event_tasks (event_id, task, person_id, free) VALUES (?, ?, ?, ?)').run(eventId, task, Number(personId), free ? 1 : 0);
  // Someone did it after all: the task is needed again.
  db.prepare("UPDATE events SET skipped_tasks = TRIM(REPLACE(',' || skipped_tasks || ',', ',' || ? || ',', ','), ',') WHERE id = ?").run(task, eventId);
}
