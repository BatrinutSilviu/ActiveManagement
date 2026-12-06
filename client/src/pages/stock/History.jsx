import { useState } from 'react';
import { api, qs } from '../../api.js';
import { useAction, useApi, usePermissions, usePersistentState } from '../../hooks.js';
import { date, number } from '../../format.js';
import Select from '../../components/Select.jsx';
import { t } from '../../i18n/index.js';

// What each kind of history row says (server: STOCK_MOVE_KINDS in domain/stock.js).
const KIND_LABELS = {
  moved: 'Moved', edited: 'Count changed', added: 'Added', bought: 'Bought', purchase_undone: 'Purchase deleted',
  not_bought: 'Not bought', sold: 'Sold', sale_undone: 'Sale undone', event_used: 'Used at an event',
  event_returned: 'Given back from an event', equipment: 'Equipment',
};
const FILTER_KINDS = [['moves', 'Moves'], ['edits', 'Count changes'], ['purchases', 'Purchases'], ['sales', 'Sales'],
  ['events', 'Events'], ['equipment', 'Equipment']];
// Details the server writes in English.
const DETAILS = { new: 'new', deleted: 'deleted', 'counts kept': 'counts kept as they were' };

/** Who it went from and to (names are kept on the row, so they outlive the person); for equipment, nobody means storage. */
function who(m) {
  if (m.from_name && m.from_name === m.to_name) return m.from_name; // equipment that only changed state
  const storage = m.kind === 'equipment' && m.detail !== 'deleted' ? t('storage') : null;
  const from = m.from_name || (m.to_name ? storage : null);
  const to = m.to_name || (m.from_name ? storage : null);
  return from && to ? `${from} → ${to}` : from || to || '';
}

/** The quantity, signed when only one person's count changed (+ got it, − gave it up). */
function quantity(m) {
  if (m.qty == null) return '—';
  const sign = m.from_name && !m.to_name ? '−' : m.to_name && !m.from_name && m.qty > 0 ? '+' : m.qty < 0 ? '−' : '';
  return `${sign}${number(Math.abs(m.qty))}${m.unit ? ` ${m.unit}` : ''}`;
}

/** Every change to who holds what (stock and equipment), newest first, filterable, with an undo on moves. */
export function History({ items, people, onChanged }) {
  const [filters, setFilters] = usePersistentState('am-stock-history-filters', { item_id: '', person_id: '', kind: '' });
  const url = `/stock/history${qs(filters)}`;
  const { data, reload } = useApi(url);
  const [more, setMore] = useState({ url: null, rows: [], done: false }); // pages after the first, for this url
  const { canEdit } = usePermissions();
  const [error, run, setError] = useAction(() => { setMore({ url: null, rows: [], done: false }); reload(); onChanged(); });
  if (!data) return null;

  const extra = more.url === url ? more : { rows: [], done: false };
  const rows = [...data.rows, ...extra.rows];
  const hasMore = more.url === url ? !more.done : data.more;
  const set = (k) => (e) => { setFilters({ ...filters, [k]: e.target.value }); setMore({ url: null, rows: [], done: false }); };
  const showMore = async () => {
    try {
      const page = await api.get(`/stock/history${qs({ ...filters, before: rows[rows.length - 1].id })}`);
      setMore({ url, rows: [...extra.rows, ...page.rows], done: !page.more });
    } catch (e) { setError(e.message); }
  };
  const undo = (m) => window.confirm(t('Undo moving {qty} of {item}? It goes back from {to} to {from}.', { qty: quantity(m), item: m.item_name, to: m.to_name, from: m.from_name }))
    && run(() => api.post(`/stock/history/${m.id}/undo`));

  return (
    <div className="card">
      <div className="card-pad card-head" style={{ marginBottom: 0 }}>
        <div><h2>{t('History')}</h2><p>{t('Every change to who holds what: moves, count changes, purchases, sales, events and equipment.')}</p></div>
      </div>
      <div className="filters" style={{ padding: '0 22px', marginBottom: 12 }}>
        <Select value={filters.item_id} onChange={set('item_id')} aria-label={t('Product')}>
          <option value="">{t('All products')}</option>
          {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
        <Select value={filters.person_id} onChange={set('person_id')} aria-label={t('Person')}>
          <option value="">{t('Everyone')}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Select value={filters.kind} onChange={set('kind')} aria-label={t('Kind')}>
          <option value="">{t('All kinds')}</option>
          {FILTER_KINDS.map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
        </Select>
      </div>
      {error && <div className="error-box" style={{ margin: '0 22px 12px' }}>{error}</div>}
      <div className="table-wrap">
        {rows.length ? (
          <table>
            <thead><tr><th>{t('Date')}</th><th>{t('What')}</th><th className="r">{t('Quantity')}</th><th className="hide-sm">{t('Note')}</th><th className="hide-sm">{t('By')}</th>{canEdit && <th />}</tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td>{date(m.date)}</td>
                  <td className="cell-wrap">
                    <strong>{m.item_name}</strong>
                    {m.undo_of && <span className="badge" style={{ marginLeft: 6 }}>{t('undo')}</span>}
                    {m.undone && <span className="badge" style={{ marginLeft: 6 }}>{t('undone')}</span>}
                    <div className="row-sub">
                      {t(KIND_LABELS[m.kind] || m.kind)}{who(m) && ` · ${who(m)}`}{m.detail && ` · ${DETAILS[m.detail] ? t(DETAILS[m.detail]) : m.detail}`}
                    </div>
                    {(m.note || m.by_name) && <div className="row-sub show-sm">{[m.note, m.by_name && t('by {name}', { name: m.by_name })].filter(Boolean).join(' · ')}</div>}
                  </td>
                  <td className="r">{quantity(m)}</td>
                  <td className="secondary hide-sm cell-wrap">{m.note || '—'}</td>
                  <td className="secondary hide-sm">{m.by_name || '—'}</td>
                  {canEdit && <td className="r actions">
                    {m.kind === 'moved' && !m.undo_of && !m.undone && m.item_id && m.from_id && m.to_id
                      && <button className="btn btn-sm" onClick={() => undo(m)}>{t('Undo')}</button>}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div className="empty">{filters.item_id || filters.person_id || filters.kind ? t('Nothing matches these filters.') : t('Nothing recorded yet. From now on every move, count change, purchase, sale and equipment hand-over shows here.')}</div>}
      </div>
      {hasMore && (
        <div style={{ padding: '10px 22px 16px' }}>
          <button className="btn btn-sm" onClick={showMore}>{t('Show more')}</button>
        </div>
      )}
    </div>
  );
}
