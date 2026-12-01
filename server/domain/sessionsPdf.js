// The practice's PDFs: a patient's sessions done between two dates with their history from before the app (patient page →
// PDF), and the sessions each patient of a legal entity did in a period (Statistics → PDF). Written with the DejaVu font bundled in
// server/assets/fonts (free licence), which has the Romanian letters the PDF's built-in fonts lack (ș, ț, ă…).
import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';

const font = (f) => fileURLToPath(new URL(`../assets/fonts/${f}`, import.meta.url));
const REGULAR = font('DejaVuSans.ttf'), BOLD = font('DejaVuSans-Bold.ttf');

const WORDS = {
  en: {
    title: 'Sessions done', patient: 'Patient', period: 'Period', date: 'Date', time: 'Time', service: 'Service',
    therapist: 'Therapist', place: 'Place', duration: 'Duration', home: 'Home', practice: 'Practice',
    total: 'Total', sessions: (n) => `${n} ${n === 1 ? 'session' : 'sessions'}`, none: 'No sessions done in this period.',
    noTime: (n) => `${n} without a duration, not counted in the hours`, made: 'Made on', page: (i, n) => `Page ${i} of ${n}`,
    history: 'Before the app', inHours: 'no dates',
    entityTitle: 'Sessions by legal entity', entity: 'Legal entity', count: 'Sessions', noService: 'No service',
    grand: (p, n) => `Total: ${p} ${p === 1 ? 'patient' : 'patients'}, ${n} ${n === 1 ? 'session' : 'sessions'}`,
    patients: (p) => `Total: ${p} ${p === 1 ? 'patient' : 'patients'}`,
    filters: { done: 'Done', cancelled: 'Cancelled', both: 'Done and cancelled' },
    noneOf: { cancelled: 'No cancelled sessions in this period.', both: 'No sessions done or cancelled in this period.' },
  },
  ro: {
    title: 'Ședințe efectuate', patient: 'Pacient', period: 'Perioada', date: 'Data', time: 'Ora', service: 'Serviciu',
    therapist: 'Terapeut', place: 'Loc', duration: 'Durata', home: 'Acasă', practice: 'Cabinet',
    total: 'Total', sessions: (n) => `${n} ${n === 1 ? 'ședință' : 'ședințe'}`, none: 'Nicio ședință efectuată în această perioadă.',
    noTime: (n) => `${n} fără durată, necontorizate în ore`, made: 'Generat la', page: (i, n) => `Pagina ${i} din ${n}`,
    history: 'Înainte de aplicație', inHours: 'fără date',
    entityTitle: 'Ședințe pe entitate juridică', entity: 'Entitate juridică', count: 'Ședințe', noService: 'Fără serviciu',
    grand: (p, n) => `Total: ${p} ${p === 1 ? 'pacient' : 'pacienți'}, ${n} ${n === 1 ? 'ședință' : 'ședințe'}`,
    patients: (p) => `Total: ${p} ${p === 1 ? 'pacient' : 'pacienți'}`,
    filters: { done: 'Efectuate', cancelled: 'Anulate', both: 'Efectuate și anulate' },
    noneOf: { cancelled: 'Nicio ședință anulată în această perioadă.', both: 'Nicio ședință efectuată sau anulată în această perioadă.' },
  },
};

const minutesOf = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
/** Same rule as Statistics: end − start, else the service's duration. */
export const sessionMinutes = (a) => (a.start_time && a.end_time ? minutesOf(a.end_time) - minutesOf(a.start_time) : a.type_duration || null);
const hours = (min) => { const h = Math.floor(min / 60), m = min % 60; return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`; };

const wordsOf = (business) => WORDS[business?.language] || WORDS.en;
const formatDay = (business, s) => new Date(`${s}T12:00:00Z`).toLocaleDateString(business?.locale || 'ro-RO',
  { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });

/** Starts an A4 PDF written to `out`: the business's name, the title and the `lines` under it ([label, value]). */
function startPdf(out, business, title, lines) {
  const w = wordsOf(business), locale = business?.locale || 'ro-RO';
  const day = (d) => formatDay(business, d);
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: [title, lines[0]?.[1]].filter(Boolean).join(' — ') } });
  doc.registerFont('r', REGULAR).registerFont('b', BOLD);
  doc.pipe(out);
  if (business?.name) doc.font('b').fontSize(10).fillColor('#666').text(business.name);
  doc.moveDown(0.3).font('b').fontSize(18).fillColor('#000').text(title);
  doc.moveDown(0.4).fontSize(10);
  for (const [label, value] of lines) doc.font('b').text(`${label}: `, { continued: true }).font('r').text(value);
  doc.moveDown(1);
  const left = doc.page.margins.left, width = doc.page.width - left - doc.page.margins.right;
  return { doc, w, locale, day, left, width };
}

/** A table across the page: cols [{ label, w, right }], one col with w 0 taking the rest. Returns row(cells, { bold })
 *  and header(); a row that doesn't fit goes on a new page, under the header again. */
function table({ doc, left, width }, cols) {
  const free = cols.find((c) => !c.w);
  if (free) free.w = width - cols.reduce((a, c) => a + c.w, 0);
  const pad = 4;
  // carry: the first cell's text when the row starts a new page with it empty (whose rows these are, e.g. the patient's).
  const row = (cells, { bold = false, fill = null, carry = null } = {}) => {
    const height = () => { doc.font(bold ? 'b' : 'r').fontSize(9); return Math.max(...cells.map((t, i) => doc.heightOfString(t || '', { width: cols[i].w - 2 * pad }))) + 2 * pad; };
    let h = height();
    if (doc.y + h > doc.page.height - doc.page.margins.bottom - 20) {
      doc.addPage(); if (!fill) header();
      if (carry && !cells[0]) cells = [carry, ...cells.slice(1)];
      h = height();
    }
    const y = doc.y;
    if (fill) doc.rect(left, y, width, h).fill(fill).fillColor('#000');
    let x = left;
    cells.forEach((t, i) => {
      doc.text(t || '', x + pad, y + pad, { width: cols[i].w - 2 * pad, align: cols[i].right ? 'right' : 'left' });
      x += cols[i].w;
    });
    doc.moveTo(left, y + h).lineTo(left + width, y + h).lineWidth(0.5).strokeColor('#ccc').stroke();
    doc.x = left; doc.y = y + h;
  };
  const header = () => row(cols.map((c) => c.label), { bold: true, fill: '#eee' });
  return { row, header };
}

/** Footer on every page (when it was made, and the page number), then ends the PDF. */
function finishPdf({ doc, w, locale, left, width }) {
  const made = `${w.made} ${new Date().toLocaleString(locale, { timeZone: 'Europe/Bucharest', dateStyle: 'short', timeStyle: 'short' })}`;
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const y = doc.page.height - doc.page.margins.bottom - 10;
    const bottom = doc.page.margins.bottom; doc.page.margins.bottom = 0; // writing in the margin mustn't add a page
    doc.font('r').fontSize(7).fillColor('#888');
    doc.text(made, left, y, { width, lineBreak: false });
    doc.text(w.page(i + 1, range.count), left, y, { width, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
}

/** Writes the PDF to `out` (a response). sessions: loadAppointments rows, oldest first; history: the patient's
 *  entries from before the app ({ kind: 'hours', service_name, hours, place } or { kind: 'dates', service_name,
 *  dates: [{ date, minutes, place }], duration }), shown in the same table, before the sessions. */
export function writeSessionsPdf(out, { business, client, from, to, sessions, history = [] }) {
  const w = wordsOf(business);
  const pdf = startPdf(out, business, w.title, [[w.patient, client.name], [w.period, `${formatDay(business, from)} – ${formatDay(business, to)}`]]);
  const { doc, day, left } = pdf;
  const { row, header } = table(pdf, [
    { label: w.date, w: 64 }, { label: w.time, w: 66 }, { label: w.service, w: 120 }, { label: w.therapist, w: 100 },
    { label: w.place, w: 0 }, { label: w.duration, w: 80, right: true },
  ]);

  // One table: the history from before the app first (hours entries, then each dated day, by date), then the
  // sessions done in the period. A history day's duration is the one entered for it, else the service's usual one.
  const where = (a) => (a.venue === 'practice' ? [w.practice, a.location].filter(Boolean).join(' · ')
    // At home: their address only when the session was somewhere else than the one on their page.
    : [w.home, a.address && a.address !== client.address ? a.address : null].filter(Boolean).join(' · '));
  const rows = [
    ...history.filter((h) => h.kind !== 'dates').map((h) => ({ date: '—', time: '', service: h.service_name, place: [w.history, h.place, w.inHours].filter(Boolean).join(' · '), min: Math.round(h.hours * 60), count: 0 })),
    ...history.filter((h) => h.kind === 'dates').flatMap((h) => h.dates.map((d) => ({
      sort: d.date, date: day(d.date), service: h.service_name, place: [w.history, d.place].filter(Boolean).join(' · '), min: d.minutes || h.duration || null, count: 1,
    }))).sort((x, y) => x.sort.localeCompare(y.sort)),
    ...sessions.map((a) => ({
      date: day(a.date), time: [a.start_time, a.end_time].filter(Boolean).join('–'), service: a.type_name, therapist: a.therapist,
      place: where(a), min: sessionMinutes(a), count: 1,
    })),
  ];
  if (!rows.length) {
    doc.font('r').fontSize(10).text(w.none);
  } else {
    header();
    let total = 0, noTime = 0, count = 0;
    for (const r of rows) {
      if (r.min > 0) total += r.min; else noTime += 1;
      count += r.count;
      row([r.date, r.time, r.service, r.therapist, r.place, r.min > 0 ? hours(r.min) : '—']);
    }
    row([w.total, '', w.sessions(count), '', '', hours(total)], { bold: true });
    if (noTime) doc.moveDown(0.5).font('r').fontSize(8).fillColor('#666').text(w.noTime(noTime), left).fillColor('#000');
  }
  finishPdf(pdf);
}

/** Writes the sessions each patient of a legal entity did in a period: patients [{ name, services: [{ service,
 *  done, cancelled }] }], in the order to print. status: which sessions are counted ('done', 'cancelled' or 'both':
 *  done, cancelled and their total in columns of their own). Only names and counts: nothing else about the patients. */
export function writeEntityPdf(out, { business, entity, from, to, status = 'done', patients }) {
  const w = wordsOf(business);
  const pdf = startPdf(out, business, w.entityTitle, [[w.entity, entity], [w.period, `${formatDay(business, from)} – ${formatDay(business, to)}`],
    [w.count, w.filters[status]]]);
  const { doc } = pdf;
  // The number columns, each a count of a service's sessions ({ done, cancelled }).
  const both = status === 'both';
  const counts = both
    ? [{ label: w.filters.done, n: (s) => s.done }, { label: w.filters.cancelled, n: (s) => s.cancelled }, { label: w.total, n: (s) => s.done + s.cancelled }]
    : [{ label: w.count, n: (s) => s[status] }];
  const { row, header } = table(pdf, [{ label: w.patient, w: 0 }, { label: w.service, w: 200 },
    ...counts.map((c) => ({ label: c.label, w: 70, right: true }))]);
  if (!patients.length) {
    doc.font('r').fontSize(10).text(w.noneOf[status] ?? w.none);
  } else {
    header();
    const sum = (list) => list.reduce((a, s) => ({ done: a.done + s.done, cancelled: a.cancelled + s.cancelled }), { done: 0, cancelled: 0 });
    const numbers = (s) => counts.map((c) => String(c.n(s)));
    for (const p of patients) {
      p.services.forEach((s, i) => row([i ? '' : p.name, s.service || w.noService, ...numbers(s)], { carry: p.name }));
      const t = sum(p.services);
      if (p.services.length > 1) row(['', w.total, ...numbers(t)], { bold: true, carry: p.name });
    }
    const all = sum(patients.flatMap((p) => p.services));
    row(both ? [w.patients(patients.length), '', ...numbers(all)] : [w.grand(patients.length, counts[0].n(all)), '', ''], { bold: true, fill: '#eee' });
  }
  finishPdf(pdf);
}
