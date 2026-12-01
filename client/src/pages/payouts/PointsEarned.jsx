import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePersistentState } from '../../hooks.js';
import { date, monthName, number } from '../../format.js';
import { IconEdit, IconPlus, IconTrash } from '../../components/Icons.jsx';
import Select from '../../components/Select.jsx';
import { TASK_LABELS } from '../../points.js';
import { fold, r2 } from '../../util.js';
import { t } from '../../i18n/index.js';

const KINDS = [['event', 'Event tasks'], ['purchase', 'Stock bought'], ['sale', 'Stock sold'], ['contribution', 'Contributions']];
const NO_FILTERS = { person: '', sport: '', kind: '', q: '' };

const sourceLabel = (l) => (l.task ? `${TASK_LABELS[l.task]}${l.sharing > 1 ? ` (${t('shared by {n}', { n: l.sharing })})` : ''}`
  : l.source === 'purchase' ? (l.kind === 'merch' ? t('Bought partnership merchandise') : t('Bought items / prizes'))
    : l.source === 'sale' ? t('Sold stock (profit)') : t('Contribution'));

/**
 * The month's points, one row per person (their total, events, and points by kind); a row opens to that person's
 * lines. Filters (person, sport, kind, text) narrow the lines and the totals with them; they're remembered.
 */
export function PointsEarned({ r, month, canEdit, onAdd, onEdit, onDelete }) {
  const [filters, setFilters] = usePersistentState('payouts-points-filters', NO_FILTERS);
  const [open, setOpen] = useState(() => new Set());
  const set = (k) => (e) => setFilters({ ...filters, [k]: e.target.value });

  const { people, sports } = useMemo(() => {
    const byId = new Map(), sportNames = new Map();
    for (const l of r.ledger) {
      if (l.type_id) sportNames.set(l.type_id, l.type_name);
      if (!byId.has(l.person_id)) byId.set(l.person_id, l.person_name);
    }
    return { people: [...byId].sort((a, b) => a[1].localeCompare(b[1])), sports: [...sportNames].sort((a, b) => a[1].localeCompare(b[1])) };
  }, [r.ledger]);

  const sum = (list) => r2(list.reduce((a, l) => a + l.points, 0));
  // The filtered lines, one group per person (most points first) with their totals.
  const { lines, groups } = useMemo(() => {
    const q = fold(filters.q.trim());
    const lines = r.ledger.filter((l) => (!filters.person || String(l.person_id) === filters.person)
      && (!filters.sport || String(l.type_id) === filters.sport)
      && (!filters.kind || l.source === filters.kind)
      && (!q || fold(`${l.title} ${l.activity_name || ''} ${l.note || ''}`).includes(q)));
    const byPerson = new Map();
    for (const l of lines) {
      if (!byPerson.has(l.person_id)) byPerson.set(l.person_id, { id: l.person_id, name: l.person_name, lines: [], points: 0, free: 0, kinds: {}, events: new Set() });
      const g = byPerson.get(l.person_id);
      g.lines.push(l); g.points += l.points; g.kinds[l.source] = (g.kinds[l.source] || 0) + l.points;
      if (l.free) g.free += l.points;
      if (l.event_id) g.events.add(l.event_id);
    }
    const groups = [...byPerson.values()].map((g) => ({ ...g, points: r2(g.points), free: r2(g.free), events: g.events.size,
      byKind: KINDS.map(([k, name]) => [name, r2(g.kinds[k] || 0)]).filter(([, v]) => Math.abs(v) >= 0.05) }));
    return { lines, groups: groups.sort((a, b) => b.points - a.points) };
  }, [r.ledger, filters]);
  const filtered = lines.length !== r.ledger.length;
  const toggle = (id) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOpen = groups.length > 0 && groups.every((g) => open.has(g.id));

  return (
    <div className="card">
      <div className="card-pad card-head" style={{ marginBottom: 0 }}>
        <div><h2>{t('Points earned')} · {monthName(month)}</h2>
          <p>{t('From finalized events’ tasks, stock purchases and contributions outside events')}{r.pendingPoints ? ` · ${t('{n} more points on live events', { n: number(r.pendingPoints) })}` : ''}</p></div>
        {canEdit && <button className="btn btn-sm" onClick={onAdd}><IconPlus width="14" />{t('Add points')}</button>}
      </div>
      {r.ledger.length > 0 && (
        <div className="filters" style={{ padding: '0 22px', marginBottom: 12 }}>
          <Select value={filters.person} onChange={set('person')} aria-label={t('Person')}>
            <option value="">{t('Everyone')}</option>
            {people.map(([id, name]) => <option key={id} value={String(id)}>{name}</option>)}
          </Select>
          {(sports.length > 0 || filters.sport) && (
            <Select value={filters.sport} onChange={set('sport')} aria-label={t('Sport')}>
              <option value="">{t('All sports')}</option>
              {sports.map(([id, name]) => <option key={id} value={String(id)}>{name}</option>)}
            </Select>
          )}
          <Select value={filters.kind} onChange={set('kind')} aria-label={t('Kind')}>
            <option value="">{t('All kinds')}</option>
            {KINDS.map(([k, name]) => <option key={k} value={k}>{t(name)}</option>)}
          </Select>
          <input type="search" placeholder={t('Search event or note…')} value={filters.q} onChange={set('q')} />
          {groups.length > 0 && <button className="btn btn-sm" onClick={() => setOpen(allOpen ? new Set() : new Set(groups.map((g) => g.id)))}>{allOpen ? t('Close all') : t('Open all')}</button>}
          {filtered && (
            <span className="muted">{t('Showing {shown} of {total} points', { shown: number(sum(lines)), total: number(sum(r.ledger)) })} ·{' '}
              <button className="link-btn" onClick={() => setFilters(NO_FILTERS)}>{t('Clear filters')}</button></span>
          )}
        </div>
      )}
      <div className="table-wrap">
        {groups.length ? (
          <table>
            <thead><tr><th>{t('Person')}</th><th className="hide-sm">{t('For')}</th><th className="hide-sm">{t('Task')}</th><th className="r">{t('Points')}</th>{canEdit && <th />}</tr></thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.id}>
                  <tr className="clickable" onClick={() => toggle(g.id)} aria-expanded={open.has(g.id)}>
                    <td><span className="muted" style={{ display: 'inline-block', width: 16 }}>{open.has(g.id) ? '▾' : '▸'}</span><strong>{g.name}</strong>
                      <div className="row-sub" style={{ marginLeft: 16 }}>{[g.events ? t('{n} events', { n: g.events }) : '', ...g.byKind.map(([name, v]) => `${t(name)} ${number(v)}`),
                        g.free ? t('{n} done for free', { n: number(g.free) }) : ''].filter(Boolean).join(' · ')}</div></td>
                    <td className="hide-sm" />
                    <td className="hide-sm" />
                    <td className="r"><strong>{number(g.points)}</strong>{r.totalPoints > 0 && <span className="muted"> · {Math.round((g.points / r.totalPoints) * 100)}%</span>}</td>
                    {canEdit && <td />}
                  </tr>
                  {open.has(g.id) && g.lines.map((l) => (
                    <tr key={`${l.source}-${l.id}`} className="sub-row">
                      <td style={{ paddingLeft: 38 }}>{date(l.date)}{l.free ? <span className="badge status-completed" style={{ marginLeft: 6 }}>{t('free')}</span> : null}
                        <div className="row-sub show-sm">{l.event_id ? <Link to={`/events/${l.event_id}`}>{l.title}</Link> : l.title} · {sourceLabel(l)}</div></td>
                      <td className="cell-wrap hide-sm">
                        {l.event_id ? <Link to={`/events/${l.event_id}`}>{l.title}</Link> : l.title}
                        {(l.type_name || l.activity_name) && <div className="row-sub">{[l.type_name, l.activity_name].filter(Boolean).join(' · ')}</div>}
                      </td>
                      <td className="secondary hide-sm">{sourceLabel(l)}</td>
                      <td className="r">{number(l.points)}</td>
                      {canEdit && (
                        <td className="r actions">
                          {l.source === 'contribution' && (
                            <>
                              <button className="icon-btn" aria-label={t('Edit')} onClick={() => onEdit(l)}><IconEdit /></button>
                              <button className="icon-btn" aria-label={t('Delete')} onClick={() => onDelete(l)}><IconTrash /></button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        ) : <div className="empty">{filtered ? t('No points match these filters.') : t('No points yet this month. Add who did each task on the events, or add points for other work.')}</div>}
      </div>
    </div>
  );
}
