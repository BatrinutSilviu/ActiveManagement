import Select from './Select.jsx';
import { t } from '../i18n/index.js';

// A 24-hour time picker: an hour list (00–23) and a minutes list, the same on every phone and browser
// (the native time input shows AM/PM in some). value is "HH:MM" or ""; onChange(value) gets the new string.
// `step`: minutes between choices (default 5); a saved time off the step stays as a choice.
// `allowEmpty` (default: when not required) adds "—" to the hours, which clears the time.

const pad = (n) => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, i) => pad(i));

export default function TimeSelect({ value, onChange, step = 5, required, allowEmpty = !required, disabled }) {
  const [h = '', m = ''] = /^\d{2}:\d{2}/.test(value || '') ? value.split(':') : [];
  const minutes = Array.from({ length: Math.ceil(60 / step) }, (_, i) => pad(i * step));
  if (m && !minutes.includes(m)) { minutes.push(m); minutes.sort(); }
  const pickHour = (e) => onChange(e.target.value ? `${e.target.value}:${m || '00'}` : '');
  const pickMinute = (e) => onChange(`${h}:${e.target.value}`);
  return (
    <div className="time-select">
      <Select value={h} onChange={pickHour} required={required} disabled={disabled} searchable={false} aria-label={t('Hour')}>
        {allowEmpty && <option value="">—</option>}
        {HOURS.map((x) => <option key={x} value={x}>{x}</option>)}
      </Select>
      <span aria-hidden="true">:</span>
      <Select value={m} onChange={pickMinute} disabled={disabled || !h} searchable={false} aria-label={t('Minutes')}>
        {minutes.map((x) => <option key={x} value={x}>{x}</option>)}
      </Select>
    </div>
  );
}
