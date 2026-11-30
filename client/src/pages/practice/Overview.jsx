// The practice's dashboard: this month in money, what's owed, sessions to see to, and the year month by month.
// Income is money received (paid invoices and receipts, and other income); expenses are the costs in Transactions.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../../api.js';
import { useAction, useApi, usePermissions } from '../../hooks.js';
import { useBusiness } from '../../business.js';
import { date, money, money0, monthName, MONTHS, MONTHS_LONG, signedMoney, signedMoney2 } from '../../format.js';
import Kpi from '../../components/Kpi.jsx';
import Select from '../../components/Select.jsx';
import { IncomeExpenseChart } from '../../components/Charts.jsx';
import { IconArrowDown, IconArrowUp, IconCalendar, IconPlus, IconTrend } from '../../components/Icons.jsx';
import { dateLocale, t, tn } from '../../i18n/index.js';
import InvoiceForm from './InvoiceForm.jsx';
import SessionForm from './SessionForm.jsx';
import { SessionCard } from './Sessions.jsx';
import { docLabel, localToday, VENUES } from './common.jsx';

export default function Overview() {
  const { canEdit } = usePermissions();
  const { term, Term } = useBusiness();
  const today = localToday();
  const [year, setYear] = useState(today.slice(0, 4));
  const { data: o, loading, reload } = useApi(`/practice/overview${qs({ year, today })}`);
  const [form, setForm] = useState(null); // { kind: 'session' | 'invoice', … }
  const [err, run] = useAction(reload);
  if (!o) return null;
  const thisMonth = o.year === today.slice(0, 4) ? o.months[Number(today.slice(5, 7)) - 1] : null;
  // The history from before the app counts as money received: shown apart so it isn't mistaken for invoices.
  const anyHistory = o.months.some((m) => m.history);
  const total = (k) => o.months.reduce((s, m) => s + m[k], 0);
  const status = (a, s) => {
    const cancel_reason = s === 'cancelled' ? window.prompt(t('Reason for cancelling (optional):')) : null;
    if (cancel_reason === null && s === 'cancelled') return; // closed the prompt: not cancelled
    run(() => api.put(`/appointments/${a.id}/status`, { status: s, cancel_reason }));
  };
  // Not billed yet, per patient: one "Bill" for all of theirs.
  const owing = new Map();
  for (const x of [...o.unbilled.sessions, ...o.unbilled.packages]) {
    const e = owing.get(x.client_id) || { id: x.client_id, name: x.client_name, amount: 0, n: 0 };
    e.amount += x.amount ?? x.price; e.n++;
    owing.set(x.client_id, e);
  }

  return (
    <div className={loading ? 'loading' : ''}>
      <div className="page-head">
        <div><h1>{t('Dashboard')}</h1><p>{t(`Money received, what’s still owed, and the ${term('events')} to see to.`)}</p></div>
        {canEdit && <button className="btn btn-primary" onClick={() => setForm({ kind: 'session' })}><IconPlus width="16" />{t(`New ${term('event')}`)}</button>}
      </div>
      {err && <div className="error-box" style={{ marginBottom: 12 }}>{err}</div>}
      <div className="stack" style={{ gap: 28 }}>
        {thisMonth && (
          <section className="stack">
            <div className="section-head"><h2>{MONTHS_LONG[thisMonth.month - 1]}</h2></div>
            <div className="grid grid-kpi">
              <Kpi label={t('Received')} value={money0(thisMonth.income)} icon={IconArrowUp} tone="income" sub={thisMonth.history ? t('incl. {amount} from before the app', { amount: money0(thisMonth.history) }) : t('paid invoices, receipts and other income')} />
              <Kpi label={t('Expenses')} value={money0(thisMonth.expenses)} icon={IconArrowDown} tone="expense" />
              <Kpi label={t('Profit')} hero value={signedMoney(thisMonth.profit)} icon={IconTrend} tone="profit" />
              <Kpi label={t(`${Term('events')} done`)} value={thisMonth.sessions} icon={IconCalendar} />
            </div>
          </section>
        )}

        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <MoneyByMethod o={o} month={thisMonth ? today.slice(0, 7) : null} />
          <HowItAddsUp o={o} month={thisMonth ? today.slice(0, 7) : null} />
        </div>

        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <div className="card card-pad">
            <div className="card-head"><div><h2>{t('Not paid yet')} · {money0(o.unpaid.amount)}</h2><p>{t('Invoices and receipts without the paid tick')}</p></div>
              <Link to="/invoices" className="section-link">{t('All')} →</Link></div>
            {o.unpaid.list.length ? o.unpaid.list.slice(0, 8).map((i) => (
              <div key={i.id} className="side-item" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <input type="checkbox" checked={false} disabled={!canEdit} aria-label={t('Paid')} title={t('Tick when it’s paid (today)')}
                  onChange={() => run(() => api.put(`/invoices/${i.id}/paid`, { paid: true, paid_date: today }))} />
                <div style={{ flex: 1 }}><Link to={`/patients/${i.client_id}`}>{i.client_name || '—'}</Link>
                  <div className="row-sub">{docLabel(i)} · {date(i.date)}</div></div>
                <strong className="neg">{money0(i.amount)}</strong>
              </div>
            )) : <p className="muted" style={{ margin: 0 }}>{t('Everything billed is paid.')}</p>}
          </div>
          <div className="card card-pad">
            <div className="card-head"><div><h2>{t('Not billed yet')} · {money0(o.unbilled.amount)}</h2><p>{t(`${Term('events')} done outside a package, and packages, with no invoice or receipt`)}</p></div></div>
            {owing.size ? [...owing.values()].map((e) => (
              <div key={e.id} className="side-item" style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <div style={{ flex: 1 }}><Link to={`/patients/${e.id}`}>{e.name}</Link><div className="row-sub">{tn(e.n, '{n} item', '{n} items')}</div></div>
                <strong>{money0(e.amount)}</strong>
                {canEdit && <button className="btn btn-sm" onClick={() => setForm({ kind: 'invoice', clientId: e.id })}>{t('Bill')}</button>}
              </div>
            )) : <p className="muted" style={{ margin: 0 }}>{t('Nothing waiting to be billed.')}</p>}
          </div>
        </div>

        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <div className="card card-pad">
            <div className="card-head"><div><h2>{t('Next 7 days')}</h2><p>{tn(o.upcoming.length, `{n} ${term('event')} booked`, `{n} ${term('events')} booked`)}</p></div>
              <Link to="/sessions" className="section-link">{t('Schedule')} →</Link></div>
            {o.upcoming.length ? <div className="stack" style={{ gap: 8 }}>{o.upcoming.map((a) => (
              <SessionCard key={a.id} a={a} canEdit={canEdit} showDate onOpen={() => canEdit && setForm({ kind: 'session', session: a })} onDone={() => status(a, 'done')} />
            ))}</div> : <p className="muted" style={{ margin: 0 }}>{t('Nothing booked.')}</p>}
          </div>
          <div className="stack">
            {o.toConfirm.length > 0 && (
              <div className="card card-pad">
                <div className="card-head"><div><h2>{t('Did these happen?')}</h2><p>{t(`Past ${term('events')} still marked scheduled: mark them done or cancelled`)}</p></div></div>
                {o.toConfirm.map((a) => (
                  <div key={a.id} className="side-item" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 160 }}><Link to={`/patients/${a.client_id}`}>{a.client_name}</Link>
                      <div className="row-sub">{date(a.date)}{a.start_time ? ` · ${a.start_time}` : ''}{a.type_name ? ` · ${a.type_name}` : ''}{a.venue === 'practice' ? ` · ${a.location || t(VENUES.practice)}` : ''}</div></div>
                    {canEdit && <>
                      <button className="btn btn-sm" onClick={() => status(a, 'done')}>{t('Done')}</button>
                      <button className="btn btn-sm" onClick={() => status(a, 'cancelled')}>{t('Cancelled')}</button>
                    </>}
                  </div>
                ))}
              </div>
            )}
            {o.lowPackages.length > 0 && (
              <div className="card card-pad">
                <div className="card-head"><div><h2>{t('Packages nearly used up')}</h2><p>{t('Time to offer a new one')}</p></div></div>
                {o.lowPackages.map((p) => (
                  <div key={p.id} className="side-item" style={{ display: 'flex', gap: 10 }}>
                    <div style={{ flex: 1 }}><Link to={`/patients/${p.client_id}`}>{p.client_name}</Link><div className="row-sub">{p.name}</div></div>
                    <span className="secondary">{t('{left} left to book · {n} not done', { left: p.left, n: p.sessions - (p.before || 0) - p.used })}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <section className="stack">
          <div className="section-head row">
            <div><h2>{t('{year} month by month', { year: o.year })}</h2>
              <p>{t(`Received {income} · expenses {expenses} · profit {profit} · {n} ${term('events')} done`, { income: money0(total('income')), expenses: money0(total('expenses')), profit: signedMoney(total('profit')), n: total('sessions') })}</p></div>
            <div style={{ width: 130 }}>
              <Select value={o.year} onChange={(e) => setYear(e.target.value)} aria-label={t('Year')}>
                {o.years.map((y) => <option key={y}>{y}</option>)}
              </Select>
            </div>
          </div>
          <div className="card card-pad">
            <IncomeExpenseChart data={o.months} xKey="month" xFormat={(m) => MONTHS[m - 1]} />
          </div>
          <div className="card table-wrap">
            <table>
              <thead><tr><th>{t('Month')}</th><th className="r">{t(Term('events'))}</th><th className="r">{t('Received')}</th>{anyHistory && <th className="r">{t('of it before the app')}</th>}<th className="r">{t('Expenses')}</th><th className="r">{t('Profit')}</th></tr></thead>
              <tbody>
                {o.months.filter((m) => m.income || m.expenses || m.sessions).map((m) => (
                  <tr key={m.month}>
                    <td>{MONTHS_LONG[m.month - 1]}</td><td className="r">{m.sessions}</td><td className="r">{money0(m.income)}</td>
                    {anyHistory && <td className="r">{m.history ? money0(m.history) : <span className="muted">—</span>}</td>}
                    <td className="r">{money0(m.expenses)}</td><td className={`r ${m.profit < 0 ? 'neg' : 'pos'}`}>{signedMoney(m.profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!o.months.some((m) => m.income || m.expenses || m.sessions) && <div className="empty">{t('Nothing in {year} yet.', { year: o.year })}</div>}
          </div>
        </section>
      </div>
      {form?.kind === 'session' && <SessionForm session={form.session} onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(); }} />}
      {form?.kind === 'invoice' && <InvoiceForm clientId={form.clientId} select="all" onClose={() => setForm(null)} onSaved={() => { setForm(null); reload(); }} />}
    </div>
  );
}

const round2 = (v) => Math.round(v * 100) / 100 || 0; // || 0: no "-0,00"
const sum = (list, k) => round2(list.reduce((a, x) => a + x[k], 0));
const METHOD_GROUPS = [['cash', 'Cash'], ['bank', 'Bank (card + transfer)'], ['other', 'Other']];

/** A period switch: [key, label] options. */
function PeriodSwitch({ options, value, onChange }) {
  return (
    <div className="segmented">
      {options.map(([k, label]) => <button key={k} type="button" className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{t(label)}</button>)}
    </div>
  );
}

/** The payments and the history of the month (`month`: 'YYYY-MM'), or of the whole year shown when month is null. */
const inPeriod = (o, month) => ({
  items: month ? o.items.filter((i) => i.date.startsWith(month)) : o.items,
  history: month ? o.history.filter((h) => h.month === month) : o.history,
});

/** Where the money is: what came in and went out in cash, through the bank (card or transfer) and otherwise, and the
 *  history from before the app (it has no method); the balances add up to the profit. Month, year or all time. */
function MoneyByMethod({ o, month }) {
  const [period, setPeriod] = useState(month ? 'month' : 'year');
  const p = period === 'month' && !month ? 'year' : period;
  let groups, history;
  if (p === 'all') {
    groups = Object.fromEntries(METHOD_GROUPS.map(([g]) => [g, o.allTime[g]]));
    history = o.allTime.history;
  } else {
    const { items, history: h } = inPeriod(o, p === 'month' ? month : null);
    groups = Object.fromEntries(METHOD_GROUPS.map(([g]) => {
      const mine = items.filter((i) => i.method === g);
      return [g, { in: sum(mine.filter((i) => i.kind === 'income'), 'amount'), out: sum(mine.filter((i) => i.kind === 'expense'), 'amount') }];
    }));
    history = sum(h, 'value');
  }
  const balance = (g) => round2(g.in - g.out);
  const total = round2(METHOD_GROUPS.reduce((a, [g]) => a + balance(groups[g]), 0) + history);
  const options = [...(month ? [['month', monthName(month)]] : []), ['year', o.year], ['all', 'All time']];
  return (
    <section className="card card-pad">
      <div className="card-head"><div><h2>{t('Where the money is')}</h2><p>{t('Received minus spent, by how it was paid')}</p></div></div>
      <PeriodSwitch options={options} value={p} onChange={setPeriod} />
      <div className="stack" style={{ gap: 10, marginTop: 12 }}>
        {METHOD_GROUPS.map(([g, label]) => (
          <div key={g} className="stat-top" style={{ alignItems: 'baseline' }}>
            <span>{t(label)}<div className="row-sub">{t('received {in} · spent {out}', { in: money(groups[g].in), out: money(groups[g].out) })}</div></span>
            <strong className={balance(groups[g]) < 0 ? 'neg' : ''}>{signedMoney2(balance(groups[g]))}</strong>
          </div>
        ))}
        <div className="stat-top" style={{ alignItems: 'baseline' }}>
          <span>{t('Before the app')}<div className="row-sub">{t('the history’s value: no payment method')}</div></span>
          <strong>{signedMoney2(history)}</strong>
        </div>
        <div className="stat-top" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <strong>{t('Together = profit')}</strong><strong className={total < 0 ? 'neg' : 'pos'}>{signedMoney2(total)}</strong>
        </div>
      </div>
    </section>
  );
}

/** A line of How it adds up, opening to its items. */
const Line = ({ l }) => (
  <details className="side-item">
    <summary style={{ display: 'flex', gap: 8, cursor: 'pointer' }}>
      <span style={{ flex: 1 }}>{l.label} <span className="muted">· {l.rows.length}</span></span><span>{money(l.total)}</span>
    </summary>
    <div className="table-wrap"><table style={{ fontSize: 13 }}><tbody>
      {l.rows.map((r) => <tr key={r.key}><td>{r.date}</td><td>{r.what}</td><td className="muted">{r.how}</td><td className="r">{money(r.amount)}</td></tr>)}
    </tbody></table></div>
  </details>
);

/** How the month's or the year's totals add up: received by source (invoices, receipts, each income category, the
 *  history from before the app), expenses by category, and the profit; each line opens to its items. */
function HowItAddsUp({ o, month }) {
  const [period, setPeriod] = useState(month ? 'month' : 'year');
  const p = period === 'month' && !month ? 'year' : period;
  const { items, history } = inPeriod(o, p === 'month' ? month : null);
  const methodLabel = (i) => (i.payment_method ? t(i.payment_method) : t('no method'));
  const lines = (kind) => {
    const m = new Map();
    for (const i of items.filter((x) => x.kind === kind)) {
      // Grouped by source or category (not by the shown label, so a category named like "Invoices" stays apart).
      const k = i.source ?? `c:${i.category ?? ''}`;
      const label = i.source === 'invoice' ? t('Invoices') : i.source === 'receipt' ? t('Receipts') : i.category || t(kind === 'income' ? 'Other income' : 'No category');
      (m.get(k) ?? m.set(k, { key: k, label, rows: [] }).get(k)).rows.push({ key: i.id, date: date(i.date), what: i.label || '—', how: methodLabel(i), amount: i.amount });
    }
    return [...m.values()].map((l) => ({ ...l, total: sum(l.rows, 'amount') }));
  };
  const received = lines('income');
  if (history.length) received.push({ key: 'history', label: t('Before the app'), total: sum(history, 'value'), rows: history.map((h) => ({
    key: `${h.entry}-${h.month}`, date: monthName(h.month), what: [h.client, h.service].filter(Boolean).join(' · '),
    how: h.sessions ? tn(h.sessions, '{n} session', '{n} sessions') : `${h.hours.toLocaleString(dateLocale())} h`, amount: h.value })) });
  const spent = lines('expense');
  const totalIn = round2(received.reduce((a, l) => a + l.total, 0)), totalOut = round2(spent.reduce((a, l) => a + l.total, 0));
  const options = [...(month ? [['month', monthName(month)]] : []), ['year', o.year]];
  return (
    <section className="card card-pad">
      <div className="card-head"><div><h2>{t('How it adds up')}</h2><p>{t('Open a line to see what’s in it')}</p></div></div>
      <PeriodSwitch options={options} value={p} onChange={setPeriod} />
      <div className="stack" style={{ gap: 4, marginTop: 12 }}>
        <div className="stat-top"><strong>{t('Received')}</strong><strong>{money(totalIn)}</strong></div>
        {received.length ? received.map((l) => <Line key={l.key} l={l} />) : <p className="muted" style={{ margin: 0 }}>{t('Nothing received.')}</p>}
        <div className="stat-top" style={{ marginTop: 10 }}><strong>{t('Expenses')}</strong><strong>{money(totalOut)}</strong></div>
        {spent.length ? spent.map((l) => <Line key={l.key} l={l} />) : <p className="muted" style={{ margin: 0 }}>{t('Nothing spent.')}</p>}
        <div className="stat-top" style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 10 }}>
          <strong>{t('Profit')}</strong><strong className={totalIn - totalOut < 0 ? 'neg' : 'pos'}>{signedMoney2(round2(totalIn - totalOut))}</strong>
        </div>
      </div>
    </section>
  );
}
