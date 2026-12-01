// The community's funds: every fund's balance and money in the account, the general fund in detail,
// and money moved between the general fund and a sport's fund.
import express from 'express';
import { db, getSplit, tx } from '../db.js';
import { toBani, toRon } from '../domain/money.js';
import { openVoucherValueByFund, openVouchers } from '../domain/vouchers.js';
import { computeCash, computeFunds, computeGeneral } from '../finance.js';
import { idParam, isDate, need, today } from '../http.js';

export const router = express.Router({ caseSensitive: true });

router.get('/funds', (req, res) => {
  const funds = computeFunds();
  // kept: money each fund keeps back for its unused vouchers, so it can't be moved away (see below).
  res.json({ ...funds, cash: computeCash(funds), split: getSplit(), kept: openVoucherValueByFund() });
});

router.get('/funds/general', (req, res) => {
  const r = computeGeneral();
  // Vouchers for non-sport event types are paid from the general fund when they're used.
  r.openVouchers = openVouchers('(v.sport_id IS NULL OR t.is_sport = 0)');
  res.json(r);
});

// A move (or undoing one) can't take more than a fund holds now, less what it keeps back for its unused vouchers.
// `side`: 'general' or the sport's fund. Throws (400) if it would.
function needAvailable(sportId, side, amount) {
  const funds = computeFunds(), kept = openVoucherValueByFund();
  const sport = funds.sports.find((s) => s.id === sportId);
  need(sport, 'Pick a sport fund');
  const available = side === 'general' ? funds.general.balance - kept.general : sport.balance - (kept.sports[sportId] || 0);
  need(toBani(amount) <= toBani(available), side === 'general'
    ? 'The general fund doesn’t have that much left' : 'The sport’s fund doesn’t have that much left');
}

// Moves `amount` from a sport's fund to the general fund ('to_general') or back ('to_sport').
router.post('/funds/transfers', (req, res) => {
  const b = req.body || {};
  const sportId = Number(b.sport_id);
  need(b.direction === 'to_general' || b.direction === 'to_sport', 'Pick which way the money goes');
  const amount = Number(b.amount);
  need(Number.isFinite(amount) && amount >= 0.01 && amount < 1e7, 'Enter the amount to move');
  need(!b.date || isDate(b.date), 'Invalid date');
  const note = String(b.note ?? '').trim();
  need(note.length <= 200, 'The note is too long');
  const id = tx(() => {
    needAvailable(sportId, b.direction === 'to_general' ? 'sport' : 'general', amount);
    return db.prepare('INSERT INTO fund_transfers (date, sport_id, direction, amount, note, created_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(b.date || today(), sportId, b.direction, toBani(amount), note || null, req.user.id).lastInsertRowid;
  });
  res.json({ ok: true, id: Number(id) });
});

// Undo a move: the money goes back, so the fund that got it must still have it.
router.delete('/funds/transfers/:id', (req, res) => {
  tx(() => {
    const m = db.prepare('SELECT * FROM fund_transfers WHERE id = ?').get(idParam(req));
    need(m, 'Move not found');
    needAvailable(m.sport_id, m.direction === 'to_general' ? 'general' : 'sport', toRon(m.amount));
    db.prepare('DELETE FROM fund_transfers WHERE id = ?').run(m.id);
  });
  res.json({ ok: true });
});
