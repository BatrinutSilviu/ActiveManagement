// Stock: products, their categories, who holds how much, and purchases (see domain/stock.js).
import express from 'express';
import { db, tx } from '../db.js';
import { r2, toBani, toRon } from '../domain/money.js';
import { deleteSale, ensureStockCategories, logStock, movePurchaseFunds, needFounder, purchaseFund, recordPurchase, recordSale, stockSalesReady } from '../domain/stock.js';
import { purchaseLines, saleLines } from '../finance.js';
import { httpError, idParam, need } from '../http.js';

export const router = express.Router({ caseSensitive: true });

// Only reached where stock is on (index.js): its sales table and selling prices exist from the first request.
router.use((req, res, next) => { stockSalesReady(); next(); });

router.get('/stock', (req, res) => {
  ensureStockCategories();
  const items = db.prepare('SELECT * FROM stock_items ORDER BY name').all();
  const holdings = db.prepare(`
    SELECT h.item_id, h.person_id, h.qty, p.name FROM stock_holdings h JOIN people p ON p.id = h.person_id
    WHERE h.qty != 0 ORDER BY p.name`).all();
  const used = db.prepare('SELECT item_id, SUM(qty) AS qty FROM event_stock GROUP BY item_id').all();
  res.json(items.map((i) => {
    const hs = holdings.filter((h) => h.item_id === i.id).map(({ person_id, name, qty }) => ({ person_id, name, qty }));
    const qty = hs.reduce((s, h) => s + h.qty, 0);
    return { ...i, unit_price: toRon(i.unit_price), sell_price: toRon(i.sell_price), holdings: hs, qty, value: r2(qty * toRon(i.unit_price)),
      used: used.find((u) => u.item_id === i.id)?.qty || 0 };
  }));
});

/* ------------------------------------------------------ stock categories */

router.get('/stock/categories', (req, res) => {
  ensureStockCategories();
  res.json(db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM stock_items i WHERE i.category_id = c.id) AS items
    FROM stock_categories c ORDER BY c.sport_id IS NULL AND c.parent_id IS NULL, c.name COLLATE NOCASE`).all());
});

// Subcategories only: the big categories are the sports and Miscellaneous.
router.post('/stock/categories', (req, res) => {
  need(req.body.name?.trim(), 'Name is required');
  const parent = db.prepare('SELECT * FROM stock_categories WHERE id = ?').get(Number(req.body.parent_id));
  need(parent, 'Choose the category it belongs to');
  need(!db.prepare('SELECT 1 FROM stock_categories WHERE parent_id = ? AND name = ? COLLATE NOCASE').get(parent.id, req.body.name.trim()),
    'That subcategory already exists');
  const { lastInsertRowid } = db.prepare('INSERT INTO stock_categories (name, parent_id) VALUES (?, ?)').run(req.body.name.trim(), parent.id);
  res.json({ id: Number(lastInsertRowid) });
});

router.put('/stock/categories/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM stock_categories WHERE id = ?').get(idParam(req));
  need(c?.parent_id, 'Only subcategories can be renamed — sports are renamed in Settings');
  need(req.body.name?.trim(), 'Name is required');
  db.prepare('UPDATE stock_categories SET name = ? WHERE id = ?').run(req.body.name.trim(), c.id);
  res.json({ ok: true });
});

// Deleting a subcategory moves its products (and its own subcategories) up to its parent.
router.delete('/stock/categories/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM stock_categories WHERE id = ?').get(idParam(req));
  need(c?.parent_id, 'Only subcategories can be deleted');
  tx(() => {
    db.prepare('UPDATE stock_items SET category_id = ? WHERE category_id = ?').run(c.parent_id, c.id);
    db.prepare('UPDATE stock_categories SET parent_id = ? WHERE parent_id = ?').run(c.parent_id, c.id);
    db.prepare('DELETE FROM stock_categories WHERE id = ?').run(c.id);
  });
  res.json({ ok: true });
});

/* --------------------------------------------------------------- products */

function readItem(body) {
  need(body.name?.trim(), 'Item name is required');
  need(Number(body.unit_price) >= 0, 'Price must be 0 or more');
  need(!body.sell_price || Number(body.sell_price) >= 0, 'The selling price must be 0 or more');
  const category = Number(body.category_id) || ensureStockCategories();
  need(db.prepare('SELECT 1 FROM stock_categories WHERE id = ?').get(category), 'Unknown category');
  return [body.name.trim(), body.unit?.trim() || 'pcs', toBani(body.unit_price), toBani(body.sell_price || 0), category, body.prepaid ? 1 : 0];
}

router.post('/stock/items', (req, res) => {
  const result = tx(() => {
    let id;
    try {
      id = Number(db.prepare('INSERT INTO stock_items (name, unit, unit_price, sell_price, category_id, prepaid) VALUES (?, ?, ?, ?, ?, ?)').run(...readItem(req.body)).lastInsertRowid);
    } catch (e) {
      if (e.status) throw e;
      throw httpError(400, 'An item with this name already exists');
    }
    if (req.body.person_id && Number(req.body.qty) > 0) {
      needFounder(req.body.person_id);
      db.prepare('INSERT INTO stock_holdings (item_id, person_id, qty) VALUES (?, ?, ?)').run(id, Number(req.body.person_id), Number(req.body.qty));
      if (req.body.purchase) recordPurchase(id, req.body.person_id, req.body.qty, req.body, req.user.id);
      logStock({ kind: req.body.purchase ? 'bought' : 'added', itemId: id, to: req.body.person_id, qty: req.body.qty, note: req.body.note, userId: req.user.id });
    }
    return { id };
  });
  res.json(result);
});

router.put('/stock/items/:id', (req, res) => {
  tx(() => {
    db.prepare('UPDATE stock_items SET name = ?, unit = ?, unit_price = ?, sell_price = ?, category_id = ?, prepaid = ? WHERE id = ?').run(...readItem(req.body), idParam(req));
    movePurchaseFunds(idParam(req));
  });
  res.json({ ok: true });
});

// Move several products to another category at once.
router.post('/stock/items/move', (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Boolean);
  need(ids.length, 'Choose the products to move');
  need(db.prepare('SELECT 1 FROM stock_categories WHERE id = ?').get(Number(req.body.category_id)), 'Choose a category');
  tx(() => {
    db.prepare(`UPDATE stock_items SET category_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run(Number(req.body.category_id), ...ids);
    for (const id of ids) movePurchaseFunds(id);
  });
  res.json({ ok: true, moved: ids.length });
});

router.delete('/stock/items/:id', (req, res) => {
  need(!db.prepare('SELECT 1 FROM event_stock WHERE item_id = ?').get(idParam(req)), 'This item was used at events and cannot be deleted');
  tx(() => {
    // What its holders still had leaves with it (noted in the history, which keeps the product's name).
    for (const h of db.prepare('SELECT person_id, qty FROM stock_holdings WHERE item_id = ? AND qty != 0').all(idParam(req))) {
      logStock({ kind: 'edited', itemId: idParam(req), from: h.person_id, qty: h.qty, detail: 'deleted', userId: req.user.id });
    }
    // Its purchases and sales go too, and with them the money they took from or brought into the fund.
    db.prepare(`DELETE FROM transactions WHERE id IN (SELECT transaction_id FROM stock_purchases WHERE item_id = ?
      UNION SELECT transaction_id FROM stock_sales WHERE item_id = ?)`).run(idParam(req), idParam(req));
    db.prepare('DELETE FROM stock_items WHERE id = ?').run(idParam(req));
  });
  res.json({ ok: true });
});

/* ------------------------------------------------- purchases and holdings */

router.get('/stock/purchases', (req, res) => res.json(purchaseLines()));

// Paid earlier (already in the budget) or not: switches whether it's spent from the fund.
router.put('/stock/purchases/:id/paid-before', (req, res) => {
  need(db.prepare('SELECT 1 FROM stock_purchases WHERE id = ?').get(idParam(req)), 'Purchase not found');
  tx(() => {
    db.prepare('UPDATE stock_purchases SET paid_before = ? WHERE id = ?').run(req.body.paid_before ? 1 : 0, idParam(req));
    purchaseFund(idParam(req), req.user.id);
  });
  res.json({ ok: true });
});

// Undoing a purchase takes the quantity back from whoever keeps it (as much as they still hold).
router.delete('/stock/purchases/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM stock_purchases WHERE id = ?').get(idParam(req));
  need(p, 'Purchase not found');
  tx(() => {
    const taken = p.holder_id ? takeBack(p.item_id, p.holder_id, p.qty) : 0;
    if (taken) logStock({ kind: 'purchase_undone', itemId: p.item_id, from: p.holder_id, qty: taken, userId: req.user.id });
    if (p.transaction_id) db.prepare('DELETE FROM transactions WHERE id = ?').run(p.transaction_id);
    db.prepare('DELETE FROM stock_purchases WHERE id = ?').run(p.id);
  });
  res.json({ ok: true });
});

// Recorded as bought, but it wasn't: it was passed on by another founder, or we already had it. The purchase, its money
// from the fund and its points go; the holder keeps the quantity. With `from`, that person gives it up (as much as
// they still hold); without, the counts are taken as already right.
router.post('/stock/purchases/:id/not-bought', (req, res) => {
  const p = db.prepare('SELECT * FROM stock_purchases WHERE id = ?').get(idParam(req));
  need(p, 'Purchase not found');
  const from = req.body.from ? Number(req.body.from) : null;
  need(!from || from !== p.holder_id, 'Choose someone other than who keeps it');
  tx(() => {
    const taken = from ? takeBack(p.item_id, from, p.qty) : 0;
    // The holder keeps it: from whoever passed it on (as a move), or the counts were already right.
    logStock({ kind: 'not_bought', itemId: p.item_id, from: taken ? from : null, to: p.holder_id, qty: taken || null,
      detail: taken ? null : 'counts kept', userId: req.user.id });
    if (p.transaction_id) db.prepare('DELETE FROM transactions WHERE id = ?').run(p.transaction_id);
    db.prepare('DELETE FROM stock_purchases WHERE id = ?').run(p.id);
  });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ sales */

router.get('/stock/sales', (req, res) => res.json(saleLines()));

router.post('/stock/sales', (req, res) => res.json({ id: tx(() => recordSale(req.body, req.user.id)) }));

router.delete('/stock/sales/:id', (req, res) => {
  tx(() => deleteSale(idParam(req), req.user.id));
  res.json({ ok: true });
});

// Set (mode 'set') or add to (mode 'add') the quantity one person holds.
router.put('/stock/holdings', (req, res) => {
  const { item_id, person_id, qty, mode = 'set' } = req.body;
  need(item_id && person_id && Number.isFinite(Number(qty)), 'Item, person and quantity are required');
  const cur = db.prepare('SELECT qty FROM stock_holdings WHERE item_id = ? AND person_id = ?').get(item_id, person_id)?.qty || 0;
  const next = mode === 'add' ? cur + Number(qty) : Number(qty);
  need(next >= 0, 'Quantity cannot go below 0');
  need(!req.body.purchase || (mode === 'add' && Number(qty) > 0), 'A purchase needs a quantity');
  if (next > cur) needFounder(person_id); // lowering what a non-founder still holds stays possible
  tx(() => {
    db.prepare(`INSERT INTO stock_holdings (item_id, person_id, qty) VALUES (?, ?, ?)
      ON CONFLICT(item_id, person_id) DO UPDATE SET qty = excluded.qty`).run(item_id, person_id, next);
    if (req.body.purchase) recordPurchase(item_id, person_id, qty, req.body, req.user.id);
    if (next !== cur) {
      logStock({ kind: req.body.purchase ? 'bought' : mode === 'add' ? 'added' : 'edited', itemId: item_id, to: person_id, qty: next - cur,
        detail: mode === 'set' ? `${cur} → ${next}` : null, note: req.body.note, userId: req.user.id });
    }
  });
  res.json({ qty: next });
});

/** Takes up to `qty` back from a holder (as much as they still hold); returns how much was taken. */
function takeBack(itemId, personId, qty) {
  const held = db.prepare('SELECT qty FROM stock_holdings WHERE item_id = ? AND person_id = ?').get(itemId, personId)?.qty || 0;
  const taken = Math.min(held, Number(qty));
  if (taken > 0) db.prepare('UPDATE stock_holdings SET qty = qty - ? WHERE item_id = ? AND person_id = ?').run(taken, itemId, personId);
  return Math.max(taken, 0);
}

/** Moves a quantity from one founder to another (no money); refused when the giver holds less. */
function move(itemId, from, to, qty) {
  const cur = db.prepare('SELECT qty FROM stock_holdings WHERE item_id = ? AND person_id = ?').get(itemId, from)?.qty || 0;
  need(cur >= Number(qty), `Only ${cur} available to move`);
  db.prepare('UPDATE stock_holdings SET qty = qty - ? WHERE item_id = ? AND person_id = ?').run(Number(qty), itemId, from);
  db.prepare(`INSERT INTO stock_holdings (item_id, person_id, qty) VALUES (?, ?, ?)
    ON CONFLICT(item_id, person_id) DO UPDATE SET qty = qty + excluded.qty`).run(itemId, to, Number(qty));
}

router.post('/stock/transfer', (req, res) => {
  const { item_id, from, to, qty } = req.body;
  need(item_id && from && to && from !== to && Number(qty) > 0, 'Choose an item, two different people and a quantity');
  needFounder(to);
  tx(() => {
    move(item_id, from, to, qty);
    logStock({ kind: 'moved', itemId: item_id, from, to, qty, note: req.body.note, userId: req.user.id });
  });
  res.json({ ok: true });
});

/* ---------------------------------------------------------------- history */

// Kinds the History tab filters by.
const KIND_GROUPS = {
  moves: ['moved'], edits: ['edited', 'added'], purchases: ['bought', 'purchase_undone', 'not_bought'],
  sales: ['sold', 'sale_undone'], events: ['event_used', 'event_returned'], equipment: ['equipment'],
};

// Newest first, 50 at a time (`before`: the last id already shown).
router.get('/stock/history', (req, res) => {
  const where = [], args = [];
  const item = Number(req.query.item_id), person = Number(req.query.person_id), before = Number(req.query.before);
  if (item) { where.push('m.item_id = ?'); args.push(item); }
  if (person) { where.push('(m.from_id = ? OR m.to_id = ?)'); args.push(person, person); }
  const kinds = KIND_GROUPS[req.query.kind];
  if (kinds) { where.push(`m.kind IN (${kinds.map(() => '?').join(',')})`); args.push(...kinds); }
  if (before) { where.push('m.id < ?'); args.push(before); }
  const rows = db.prepare(`SELECT m.*, u.name AS by_name, EXISTS (SELECT 1 FROM stock_moves x WHERE x.undo_of = m.id) AS undone
    FROM stock_moves m LEFT JOIN users u ON u.id = m.created_by ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY m.id DESC LIMIT 51`).all(...args);
  res.json({ rows: rows.slice(0, 50).map((r) => ({ ...r, undone: !!r.undone })), more: rows.length > 50 });
});

// Undoing a move: it goes back to whoever gave it, if the receiver still holds it. Both rows stay in the history.
router.post('/stock/history/:id/undo', (req, res) => {
  tx(() => {
    const m = db.prepare('SELECT * FROM stock_moves WHERE id = ?').get(idParam(req));
    need(m?.kind === 'moved' && !m.undo_of && m.item_id && m.from_id && m.to_id, 'Only a move between two people can be undone');
    need(!db.prepare('SELECT 1 FROM stock_moves WHERE undo_of = ?').get(m.id), 'This move was already undone');
    needFounder(m.from_id);
    move(m.item_id, m.to_id, m.from_id, m.qty);
    logStock({ kind: 'moved', itemId: m.item_id, from: m.to_id, to: m.from_id, qty: m.qty, undoOf: m.id, userId: req.user.id });
  });
  res.json({ ok: true });
});
