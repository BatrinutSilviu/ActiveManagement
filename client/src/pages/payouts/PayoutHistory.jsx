import { useState } from 'react';
import { useApi, usePersistentState } from '../../hooks.js';
import { date, money, money0, monthName } from '../../format.js';
import Select from '../../components/Select.jsx';
import { t } from '../../i18n/index.js';

const PAGE = 10;

/** Every payment recorded (founders' bonuses and organisers' shares), newest first. Paid money leaves the budget.
 *  Filters by the month it's for and by person (remembered); the latest 10 show first. */
export function PayoutHistory({ version, onOpen }) {
  const { data: h } = useApi(`/payouts/history?v=${version}`);
  const [filters, setFilters] = usePersistentState('payouts-history-filters', { month: '', person: '' });
  const [all, setAll] = useState(false);
  if (!h) return null;
  const months = [...new Set(h.payments.map((g) => g.month))].sort().reverse();
  const people = [...new Set(h.payments.flatMap((g) => g.people.map((p) => p.name)))].sort((a, b) => a.localeCompare(b));
  const list = h.payments.filter((g) => (!filters.month || g.month === filters.month) && (!filters.person || g.people.some((p) => p.name === filters.person)));
  const shown = all ? list : list.slice(0, PAGE);
  const set = (k) => (e) => { setFilters({ ...filters, [k]: e.target.value }); setAll(false); };
  return (
    <div className="card">
      <div className="card-pad card-head" style={{ marginBottom: 0 }}>
        <div><h2>{t('Payouts history')}</h2>
          <p>{t('Everything paid to founders and organisers, which is taken out of the budget')} · {t('{amount} paid in total', { amount: money(h.paid) })}{h.toFund >= 0.01 ? ` · ${t('{amount} left to the community fund', { amount: money(h.toFund) })}` : ''}{h.awarded >= 0.01 ? ` · ${t('{amount} in awards', { amount: money(h.awarded) })}` : ''}</p></div>
      </div>
      {h.payments.length > 0 && (
        <div className="filters" style={{ padding: '0 22px', marginBottom: 12 }}>
          <Select value={filters.month} onChange={set('month')} aria-label={t('Month')}>
            <option value="">{t('All months')}</option>
            {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
          </Select>
          <Select value={filters.person} onChange={set('person')} aria-label={t('Person')}>
            <option value="">{t('Everyone')}</option>
            {people.map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </div>
      )}
      <div className="table-wrap">
        {shown.length ? (
          <table>
            <thead><tr><th>{t('Paid on')}</th><th>{t('For')}</th><th className="hide-sm">{t('Who')}</th><th className="r">{t('Total')}</th></tr></thead>
            <tbody>
              {shown.map((g) => (
                <tr key={g.key}>
                  <td>{date(g.paidAt)}</td>
                  <td>
                    <button className="link-btn" onClick={() => onOpen(g.month)}>{monthName(g.month)}</button>
                    {g.toFund && <span className="badge" style={{ marginLeft: 6 }}>{t('to community fund')}</span>}
                    {g.award && <span className="badge" style={{ marginLeft: 6 }}>{g.award.kind === 'money' ? t('award') : t('benefit')}: {g.award.description}</span>}
                    <div className="row-sub show-sm">{g.people.map((p) => `${p.name} ${money0(p.amount)}`).join(' · ')}</div>
                  </td>
                  <td className="secondary hide-sm cell-wrap">{g.people.map((p) => `${p.name} ${money(p.amount)}`).join(' · ')}</td>
                  <td className="r"><strong>{money(g.total)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <div className="empty">{h.payments.length ? t('No payouts match these filters.') : t('No payouts recorded yet. Use “Mark paid” on a person’s row once they’re paid.')}</div>}
      </div>
      {list.length > PAGE && (
        <div style={{ padding: '10px 22px 16px' }}>
          <button className="btn btn-sm" onClick={() => setAll(!all)}>{all ? t('Show fewer') : t('Show all {n}', { n: list.length })}</button>
        </div>
      )}
    </div>
  );
}
