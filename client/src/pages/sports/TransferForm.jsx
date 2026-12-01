import { useState } from 'react';
import { api } from '../../api.js';
import { useApi } from '../../hooks.js';
import { date, money, signedMoney2, today } from '../../format.js';
import Modal from '../../components/Modal.jsx';
import Select from '../../components/Select.jsx';
import { t } from '../../i18n/index.js';

/**
 * Moves money between the general fund and a sport's fund, either way. `sport` ({ id, name }) fixes the sport
 * (on its page); without it (the general fund's page) one is picked. It can't take more than the giving fund holds.
 */
export function TransferForm({ sport, onClose, onSaved }) {
  const { data: funds } = useApi('/funds');
  const [direction, setDirection] = useState(sport ? 'to_general' : 'to_sport');
  const [pickedId, setPickedId] = useState('');
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(today);
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const sportId = sport ? sport.id : Number(pickedId);
  const picked = funds?.sports.find((s) => s.id === sportId);
  const [from, fromName] = direction === 'to_general'
    ? [picked, picked ? t('the {sport} fund', { sport: picked.name }) : t('the sport’s fund')] : [funds?.general, t('the general fund')];
  // What the giving fund can spare: its balance less what it keeps for its unused vouchers.
  const kept = !from ? 0 : from === picked ? funds.kept.sports[picked.id] || 0 : funds.kept.general;
  const available = from ? Math.round((from.balance - kept) * 100) / 100 : 0;
  const tooMuch = from && Number(amount) > available + 0.001;
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try { await api.post('/funds/transfers', { sport_id: sportId, direction, amount, date: day, note }); onSaved(); } catch (e) { setError(e.message); setSaving(false); }
  };
  const sportLabel = picked?.name ?? sport?.name ?? t('a sport fund');

  return (
    <Modal title={t('Move money between funds')} onClose={onClose} onSubmit={save}
      footer={<><button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button>
        <button className="btn btn-primary" disabled={saving || !sportId || tooMuch}>{t('Move {amount}', { amount: money(Number(amount) || 0) })}</button></>}>
      {error && <div className="error-box">{error}</div>}
      <p className="hint" style={{ margin: 0 }}>{t('Only changes which fund holds the money: it isn’t income or spending, and the money in the account stays the same.')}</p>
      <div className="form-grid">
        <label className="field">{t('Direction')}
          <Select value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="to_general">{t('From {sport} to the general fund', { sport: sportLabel })}</option>
            <option value="to_sport">{t('From the general fund to {sport}', { sport: sportLabel })}</option>
          </Select>
        </label>
        {!sport && (
          <label className="field">{t('Sport fund')}
            <Select value={pickedId} onChange={(e) => setPickedId(e.target.value)} required>
              <option value="">{t('Pick a sport')}</option>
              {funds?.sports.map((s) => <option key={s.id} value={s.id}>{s.name} · {money(s.balance)}</option>)}
            </Select>
          </label>
        )}
        <label className="field">{t('Amount')}
          <input type="number" step="0.01" min="0.01" value={amount} placeholder="0" onChange={(e) => setAmount(e.target.value)} required autoFocus />
          {from && <span className={`hint ${tooMuch ? 'neg' : ''}`}>{t('{fund} has {amount} left', { fund: fromName, amount: money(from.balance) })}
            {kept >= 0.01 ? ` · ${t('{amount} kept for unused vouchers, so up to {available} can move', { amount: money(kept), available: money(available) })}` : ''}</span>}
        </label>
        <label className="field">{t('Date')}<input type="date" value={day} onChange={(e) => setDay(e.target.value)} required /></label>
        <label className="field" style={{ gridColumn: '1 / -1' }}>{t('Note')}
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder={t('Why it’s moved (optional)')} />
        </label>
      </div>
    </Modal>
  );
}

/** The moves between the general fund and the sport funds, newest first, with an undo per move. */
export function TransfersCard({ rows, general, canEdit, onChanged }) {
  if (!rows.length) return null;
  const del = async (m) => {
    if (!window.confirm(t('Undo moving {amount}? The money goes back to the fund it came from.', { amount: money(m.amount) }))) return;
    try { await api.del(`/funds/transfers/${m.id}`); } catch (e) { window.alert(e.message); }
    onChanged();
  };
  return (
    <div className="card">
      <div className="card-pad card-head" style={{ marginBottom: 0 }}><div><h2>{t('Moved between funds')}</h2>
        <p>{general ? t('Money moved between the general fund and the sport funds') : t('Money moved between this fund and the general fund')}</p></div></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>{t('Date')}</th><th>{t('Movement')}</th><th className="hide-sm">{t('Note')}</th><th className="r">{t('Amount')}</th>{canEdit && <th />}</tr></thead>
          <tbody>
            {rows.map((m) => {
              const change = general ? -m.toSport : m.toSport; // what the move did to this page's fund
              return (
                <tr key={m.id}>
                  <td>{date(m.date)}</td>
                  <td className="cell-wrap">
                    {m.direction === 'to_general' ? t('{sport} → general fund', { sport: m.sport_name }) : t('General fund → {sport}', { sport: m.sport_name })}
                    {m.note && <div className="row-sub show-sm">{m.note}</div>}
                  </td>
                  <td className="secondary hide-sm cell-wrap">{m.note || '—'}</td>
                  <td className={`r ${change > 0 ? 'pos' : 'neg'}`}><strong>{signedMoney2(change)}</strong></td>
                  {canEdit && <td className="r actions"><button className="btn btn-sm" onClick={() => del(m)}>{t('Undo')}</button></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
