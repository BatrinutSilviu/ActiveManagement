// Hours worked in a period: by the patients' legal entity, by service, and the two together.
import { useState } from 'react';
import { download, qs } from '../../api.js';
import { useApi, usePersistentState } from '../../hooks.js';
import { useBusiness } from '../../business.js';
import Kpi from '../../components/Kpi.jsx';
import Modal from '../../components/Modal.jsx';
import Select from '../../components/Select.jsx';
import { IconDownload } from '../../components/Icons.jsx';
import { dateLocale, t, tn } from '../../i18n/index.js';
import { money0 } from '../../format.js';
import { addDays, iso, localToday } from './common.jsx';

/** 750 -> "12 h 30 min" */
export const hours = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
};
const monthStart = (d) => `${d.slice(0, 7)}-01`;
const monthEnd = (d) => { const x = new Date(`${monthStart(d)}T12:00:00`); x.setMonth(x.getMonth() + 1); return addDays(iso(x), -1); };
function preset(k) {
  const today = localToday();
  if (k === 'month') return [monthStart(today), monthEnd(today)];
  if (k === 'last') { const d = addDays(monthStart(today), -1); return [monthStart(d), monthEnd(d)]; }
  return [`${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`];
}
const PRESETS = [['month', 'This month'], ['last', 'Last month'], ['year', 'This year']];

/** Totals of the cells grouped by `key` (entity or service), biggest first. */
function group(cells, key) {
  const m = new Map();
  for (const c of cells) {
    const g = m.get(c[key] ?? '') ?? m.set(c[key] ?? '', { name: c[key], sessions: 0, minutes: 0, no_time: 0, value: 0 }).get(c[key] ?? '');
    g.sessions += c.sessions; g.minutes += c.minutes; g.no_time += c.no_time; g.value = Math.round((g.value + c.value) * 100) / 100;
  }
  return [...m.values()].sort((a, b) => b.minutes - a.minutes || b.sessions - a.sessions);
}

export default function Statistics() {
  const { term, Term } = useBusiness();
  const [pdf, setPdf] = useState(false);
  const [period, setPeriod] = usePersistentState('am-stats-period', 'month');
  const [custom, setCustom] = useState(() => preset('month'));
  const [scheduled, setScheduled] = usePersistentState('am-stats-scheduled', false);
  const [from, to] = period === 'custom' ? custom : preset(period);
  const { data, loading } = useApi(`/practice/stats${qs({ from, to, scheduled: scheduled ? 1 : '' })}`);
  const cells = data?.cells || [];
  const entities = group(cells, 'entity'), services = group(cells, 'service');
  const total = group(cells, 'none')[0] || { sessions: 0, minutes: 0, no_time: 0, value: 0 };
  const setDate = (i) => (e) => { if (!e.target.value) return; const c = [from, to]; c[i] = e.target.value; setCustom(c); setPeriod('custom'); };
  const noEntity = t('No legal entity'), noService = t(`No ${term('sport')}`);

  return (
    <div className={loading ? 'loading' : ''}>
      <div className="page-head">
        <div><h1>{t('Statistics')}</h1><p>{t(`Hours worked, by legal entity and by ${term('sport')}. A ${term('event')}’s time runs from its start to its end, else its ${term('sport')}’s duration.`)}</p></div>
        <button className="btn" onClick={() => setPdf(true)}><IconDownload width="15" />{t('PDF by legal entity')}</button>
      </div>
      {pdf && <EntityPdf from={from} to={to} onClose={() => setPdf(false)} />}
      <div className="filters">
        <div className="segmented">
          {PRESETS.map(([k, label]) => <button key={k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)}>{t(label)}</button>)}
        </div>
        <input type="date" value={from} onChange={setDate(0)} aria-label={t('From')} style={{ width: 'auto' }} />
        <span className="muted">–</span>
        <input type="date" value={to} onChange={setDate(1)} aria-label={t('To')} style={{ width: 'auto' }} />
        <label className="check"><input type="checkbox" checked={scheduled} onChange={(e) => setScheduled(e.target.checked)} />{t('Include scheduled')}</label>
      </div>
      <div className="grid grid-kpi" style={{ marginBottom: 16 }}>
        <Kpi label={t(scheduled ? 'Hours (done and scheduled)' : 'Hours worked')} value={hours(total.minutes)} hero
          sub={new Date(`${from}T12:00:00`).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' }) + ' – ' + new Date(`${to}T12:00:00`).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' })} />
        <Kpi label={t(Term('events'))} value={total.sessions} />
        <Kpi label={t('Value')} value={money0(total.value)} sub={t(`what the ${term('events')} are worth: their price, or their share of the package`)} />
        {total.no_time > 0 && <Kpi label={t('Without a duration')} value={total.no_time} sub={t(`not counted in the hours: give them an end time, or the ${term('sport')} a duration`)} />}
      </div>
      {!cells.length ? <div className="card empty">{t(`No ${term('events')} done in this period.`)}</div> : <>
        <div className="grid grid-2" style={{ marginBottom: 16 }}>
          <Breakdown title={t('By legal entity')} rows={entities} empty={noEntity} total={total.minutes} />
          <Breakdown title={t(`By ${term('sport')}`)} rows={services} empty={noService} total={total.minutes} />
        </div>
        <div className="card">
          <div className="card-pad" style={{ paddingBottom: 0 }}><div className="card-head"><div><h2>{t(`Legal entity × ${term('sport')}`)}</h2>
            <p>{t(`Hours, and the number of ${term('events')} and their value under them`)}</p></div></div></div>
          <div className="table-wrap">
            <table className="stats-matrix">
              <thead><tr><th />{services.map((s) => <th key={s.name ?? ''} className="r">{s.name ?? noService}</th>)}<th className="r">{t('Total')}</th></tr></thead>
              <tbody>
                {entities.map((e) => (
                  <tr key={e.name ?? ''}>
                    <th>{e.name ?? <span className="muted">{noEntity}</span>}</th>
                    {services.map((s) => {
                      const c = cells.find((x) => (x.entity ?? '') === (e.name ?? '') && (x.service ?? '') === (s.name ?? ''));
                      return <td key={s.name ?? ''} className="r">{c ? <><strong>{hours(c.minutes)}</strong><div className="row-sub">{c.sessions} · {money0(c.value)}</div></> : <span className="muted">—</span>}</td>;
                    })}
                    <td className="r"><strong>{hours(e.minutes)}</strong><div className="row-sub">{e.sessions} · {money0(e.value)}</div></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th>{t('Total')}</th>{services.map((s) => <td key={s.name ?? ''} className="r"><strong>{hours(s.minutes)}</strong><div className="row-sub">{s.sessions} · {money0(s.value)}</div></td>)}
                <td className="r"><strong>{hours(total.minutes)}</strong><div className="row-sub">{total.sessions} · {money0(total.value)}</div></td></tr></tfoot>
            </table>
          </div>
        </div>
      </>}
    </div>
  );
}

function Breakdown({ title, rows, empty, total }) {
  const { term } = useBusiness();
  return (
    <section className="card card-pad">
      <div className="card-head"><h2>{title}</h2></div>
      <div className="stack" style={{ gap: 12 }}>
        {rows.map((r) => (
          <div key={r.name ?? ''} className="stat-row">
            <div className="stat-top">
              <span>{r.name ?? <span className="muted">{empty}</span>}</span>
              <strong>{hours(r.minutes)}</strong>
            </div>
            <div className="stat-bar"><i style={{ width: `${total ? (r.minutes / total) * 100 : 0}%` }} /></div>
            <div className="row-sub">{tn(r.sessions, `{n} ${term('event')}`, `{n} ${term('events')}`)} · {money0(r.value)}
              {total > 0 && ` · ${Math.round((r.minutes / total) * 100)}%`}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Downloads, for one legal entity, each of its patients with the number of sessions done, cancelled or both per
 *  service in a period.
 *  The entities offered: the business's, and any a patient still has (one no longer listed in Settings). */
function EntityPdf({ from, to, onClose }) {
  const { business, term, Term } = useBusiness();
  const { data: inUse } = useApi('/practice/names-in-use');
  const entities = [...new Set([...(business?.entities || []), ...(inUse?.entities || [])])];
  const [f, setF] = useState({ entity: '', from, to, status: 'done' });
  const entity = f.entity || (entities.length === 1 ? entities[0] : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      await download(`/practice/entity-sessions.pdf${qs({ ...f, entity })}`, 'entity.pdf');
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={t('PDF by legal entity')} onClose={onClose} onSubmit={submit}
      footer={<>
        <button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button>
        <button className="btn btn-primary" disabled={busy}><IconDownload width="15" />{t('Download')}</button>
      </>}>
      {err && <div className="error-box" style={{ marginBottom: 12 }}>{err}</div>}
      <p className="hint" style={{ marginTop: 0 }}>{t({
        done: `Each patient of the legal entity, with the number of ${term('events')} done per ${term('sport')} (and the dated ones from before the app). The patients are the ones the entity has now.`,
        cancelled: `Each patient of the legal entity, with the number of ${term('events')} cancelled per ${term('sport')}. The patients are the ones the entity has now.`,
        both: `Each patient of the legal entity, with the number of ${term('events')} done (and the dated ones from before the app) and cancelled per ${term('sport')}, in separate columns. The patients are the ones the entity has now.`,
      }[f.status])}</p>
      <div className="form-grid">
        <label className="field full">{t('Legal entity')}
          <Select value={entity} onChange={(e) => setF({ ...f, entity: e.target.value })} required>
            <option value="">{t('— choose —')}</option>
            {entities.map((e) => <option key={e} value={e}>{e}</option>)}
          </Select></label>
        <label className="field full">{t(Term('events'))}
          <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="done">{t('Only done')}</option>
            <option value="cancelled">{t('Only cancelled')}</option>
            <option value="both">{t('Done and cancelled')}</option>
          </Select></label>
        <label className="field">{t('From')}
          <input type="date" value={f.from} max={f.to || undefined} onChange={(e) => setF({ ...f, from: e.target.value })} required /></label>
        <label className="field">{t('To')}
          <input type="date" value={f.to} min={f.from || undefined} onChange={(e) => setF({ ...f, to: e.target.value })} required /></label>
      </div>
    </Modal>
  );
}
