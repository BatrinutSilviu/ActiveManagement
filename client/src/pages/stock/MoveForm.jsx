import { useState } from 'react';
import { api } from '../../api.js';
import { number } from '../../format.js';
import Modal from '../../components/Modal.jsx';
import Select from '../../components/Select.jsx';
import { t } from '../../i18n/index.js';
import { blankPurchase, purchaseBody, PurchaseFields } from './PurchaseFields.jsx';

export function MoveForm({ item, people, founders, mode, onClose, onSaved }) {
  const [f, setF] = useState({ from: mode === 'move' ? item.holdings[0]?.person_id || '' : '', to: '', person_id: '', qty: '', note: '' });
  const [purchase, setPurchase] = useState(blankPurchase);
  const [error, setError] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  // "Add" asks where it comes from; coming from another founder is a move (no money), like "Move".
  const moving = mode === 'move' || purchase.how === 'moved';
  const others = item.holdings.filter((h) => String(h.person_id) !== String(f.person_id));
  const save = async () => {
    try {
      if (mode === 'add' && !purchase.how) throw new Error(t('Choose where it comes from'));
      if (mode === 'add' && purchase.how === 'moved') await api.post('/stock/transfer', { item_id: item.id, from: Number(f.from), to: Number(f.person_id), qty: f.qty, note: f.note });
      else if (mode === 'add') await api.put('/stock/holdings', { item_id: item.id, person_id: f.person_id, qty: f.qty, mode: 'add', ...purchaseBody(purchase, f.person_id, f.qty, item.unit_price), note: f.note });
      else await api.post('/stock/transfer', { item_id: item.id, from: Number(f.from), to: Number(f.to), qty: f.qty, note: f.note });
      onSaved();
    } catch (e) { setError(e.message); }
  };
  return (
    <Modal title={mode === 'add' ? t('Add {name}', { name: item.name }) : t('Move {name}', { name: item.name })} onClose={onClose} onSubmit={save}
      footer={<><button type="button" className="btn" onClick={onClose}>{t('Cancel')}</button><button className="btn btn-primary">{t('Save')}</button></>}>
      {error && <div className="error-box">{error}</div>}
      <div className="form-grid">
        {mode === 'add' ? (
          <label className="field">{t('Kept by')}
            <Select value={f.person_id} onChange={set('person_id')} required>
              <option value="">{t('Choose founder…')}</option>
              {founders.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </label>
        ) : (
          <>
            <label className="field">{t('From')}
              <Select value={f.from} onChange={set('from')} required>
                {item.holdings.map((h) => <option key={h.person_id} value={h.person_id}>{h.name} ({number(h.qty)})</option>)}
              </Select>
            </label>
            <label className="field">{t('Goes to')}
              <Select value={f.to} onChange={set('to')} required>
                <option value="">{t('Choose founder…')}</option>
                {founders.filter((p) => String(p.id) !== String(f.from)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </label>
          </>
        )}
        <label className="field">{t('Quantity')} ({item.unit})<input type="number" min="0.01" step="any" value={f.qty} onChange={set('qty')} autoFocus required /></label>
        {mode === 'add' && <PurchaseFields p={purchase} setP={setPurchase} people={people} holder={f.person_id} qty={f.qty} price={item.unit_price}
          ways={item.holdings.length ? ['bought', 'moved', 'had'] : ['bought', 'had']} />}
        {mode === 'add' && purchase.how === 'moved' && (
          <label className="field">{t('From')}
            <Select value={f.from} onChange={set('from')} required>
              <option value="">{t('Choose founder…')}</option>
              {others.map((h) => <option key={h.person_id} value={h.person_id}>{h.name} ({number(h.qty)})</option>)}
            </Select>
          </label>
        )}
        <label className="field" style={{ gridColumn: '1 / -1' }}>{t('Note')}
          <input value={f.note} maxLength={200} onChange={set('note')} placeholder={t('Why, for the history (optional)')} />
        </label>
      </div>
      {mode === 'add' && <p className="hint" style={{ margin: 0 }}>{moving ? t('Taken from the first person and added to the second.') : t('Adds to what this person already holds. To correct a count, edit the number in the table.')}</p>}
    </Modal>
  );
}
