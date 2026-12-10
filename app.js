'use strict';

/* ==========================================================
   Who Owes What? - Visual Group Expense & Settlement Visualizer
   Tier 2 (logic) is kept as pure functions so it can be tested
   independently of the UI (Tier 1) and storage (Tier 3).
   All money is stored as integer minor units (cents/paisa).
   ========================================================== */

var STORAGE_KEY = 'whoOwesWhat.v1';
var CURRENCIES = [
  { symbol: '৳', label: 'BDT (৳)' },
  { symbol: '$', label: 'USD ($)' },
  { symbol: '€', label: 'EUR (€)' },
  { symbol: '£', label: 'GBP (£)' },
  { symbol: '₹', label: 'INR (₹)' }
];

/* ---------------- Tier 2: Application & Logic ---------------- */

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

/** Parse "1250.50" into 125050. Returns null when invalid or <= 0. */
function toCents(text) {
  var t = String(text).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  var cents = Math.round(parseFloat(t) * 100);
  return cents > 0 ? cents : null;
}

function formatMoney(cents, symbol) {
  var sign = cents < 0 ? '-' : '';
  var abs = Math.abs(cents);
  var whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  var frac = ('0' + (abs % 100)).slice(-2);
  return sign + (symbol || '') + whole + '.' + frac;
}

/**
 * Split one expense among its sharers using integer maths so shares always
 * add up to the exact amount. Leftover cents go to the first sharers in
 * member order. Returns { memberId: shareInCents }.
 */
function splitExpense(expense, members) {
  var order = members.filter(function (m) { return expense.shareIds.indexOf(m.id) !== -1; });
  var result = {};
  var n = order.length;
  if (n === 0) return result;
  var base = Math.floor(expense.amount / n);
  var remainder = expense.amount - base * n;
  order.forEach(function (m, i) {
    result[m.id] = base + (i < remainder ? 1 : 0);
  });
  return result;
}

/** Per-member ledger: paid, fair share and net balance (paid - share). */
function computeLedger(session) {
  var rows = session.members.map(function (m) {
    return { id: m.id, name: m.name, paid: 0, share: 0, net: 0 };
  });
  var byId = {};
  rows.forEach(function (r) { byId[r.id] = r; });
  var total = 0;

  session.expenses.forEach(function (e) {
    total += e.amount;
    if (byId[e.payerId]) byId[e.payerId].paid += e.amount;
    var shares = splitExpense(e, session.members);
    Object.keys(shares).forEach(function (id) {
      if (byId[id]) byId[id].share += shares[id];
    });
  });

  rows.forEach(function (r) { r.net = r.paid - r.share; });
  return { rows: rows, total: total };
}

/**
 * Greedy debt simplification: repeatedly match the largest debtor with the
 * largest creditor and transfer the smaller of the two amounts.
 * Returns [{ from, to, amount }] (names + cents).
 */
function simplifyDebts(rows) {
  var creditors = [];
  var debtors = [];
  rows.forEach(function (r) {
    if (r.net > 0) creditors.push({ name: r.name, amt: r.net });
    else if (r.net < 0) debtors.push({ name: r.name, amt: -r.net });
  });
  var transfers = [];
  var byAmtDesc = function (a, b) { return b.amt - a.amt; };

  while (creditors.length && debtors.length) {
    creditors.sort(byAmtDesc);
    debtors.sort(byAmtDesc);
    var c = creditors[0];
    var d = debtors[0];
    var pay = Math.min(c.amt, d.amt);
    transfers.push({ from: d.name, to: c.name, amount: pay });
    c.amt -= pay;
    d.amt -= pay;
    if (c.amt === 0) creditors.shift();
    if (d.amt === 0) debtors.shift();
  }
  return transfers;
}

function buildSummary(session) {
  var sym = session.currency;
  var ledger = computeLedger(session);
  var transfers = simplifyDebts(ledger.rows);
  var lines = [];
  lines.push('Who Owes What? - ' + (session.title || 'Untitled event'));
  lines.push('Total spent: ' + formatMoney(ledger.total, sym) + ' across ' + session.expenses.length + ' expense(s)');
  lines.push('');
  lines.push('Balances (paid - fair share):');
  ledger.rows.forEach(function (r) {
    var tag = r.net > 0 ? 'gets back ' : r.net < 0 ? 'owes ' : 'settled ';
    var amt = r.net === 0 ? '' : formatMoney(Math.abs(r.net), sym);
    lines.push('- ' + r.name + ': paid ' + formatMoney(r.paid, sym) + ', share ' + formatMoney(r.share, sym) + ' -> ' + (tag + amt).trim());
  });
  lines.push('');
  if (transfers.length === 0) {
    lines.push('Settlement: everyone is settled. No payments needed.');
  } else {
    lines.push('Settlement (' + transfers.length + ' payment' + (transfers.length > 1 ? 's' : '') + '):');
    transfers.forEach(function (t, i) {
      lines.push((i + 1) + '. ' + t.from + ' pays ' + t.to + ' ' + formatMoney(t.amount, sym));
    });
  }
  return lines.join('\n');
}

function newSession(title) {
  return { id: uid(), title: title || 'New event', currency: '৳', members: [], expenses: [] };
}

/* Node-based tests load the logic only. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    toCents: toCents, formatMoney: formatMoney, splitExpense: splitExpense,
    computeLedger: computeLedger, simplifyDebts: simplifyDebts, buildSummary: buildSummary,
    newSession: newSession, esc: esc
  };
}

/* ---------------- Tier 3: Persistence ---------------- */

var store = { sessions: [], activeId: null };

function loadStore() {
  try {
    var raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.sessions)) store = parsed;
    }
  } catch (err) { /* storage blocked or corrupted: start fresh */ }

  if (!store.sessions.length) {
    var first = newSession('My first event');
    store.sessions.push(first);
    store.activeId = first.id;
  }
  if (!getActive()) store.activeId = store.sessions[0].id;
}

function saveStore() {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch (err) { /* ignore */ }
}

function getActive() {
  for (var i = 0; i < store.sessions.length; i++) {
    if (store.sessions[i].id === store.activeId) return store.sessions[i];
  }
  return null;
}

/* ---------------- Tier 1: Presentation ---------------- */

if (typeof document !== 'undefined') {
  var $ = function (id) { return document.getElementById(id); };
  var draft = { editingId: null, shareIds: null };   // shareIds null => everyone checked

  function setMsg(id, text, ok) {
    var el = $(id);
    el.textContent = text || '';
    el.className = 'msg' + (ok ? ' ok' : '');
  }

  function renderSessionBar() {
    var s = getActive();
    var sel = $('session-select');
    sel.innerHTML = store.sessions.map(function (x) {
      return '<option value="' + esc(x.id) + '"' + (x.id === s.id ? ' selected' : '') + '>' + esc(x.title || 'Untitled event') + '</option>';
    }).join('');
    $('session-title').value = s.title;
    var cur = $('session-currency');
    cur.innerHTML = CURRENCIES.map(function (c) {
      return '<option value="' + esc(c.symbol) + '"' + (c.symbol === s.currency ? ' selected' : '') + '>' + esc(c.label) + '</option>';
    }).join('');
  }

  function renderMembers() {
    var s = getActive();
    var list = $('member-list');
    if (!s.members.length) {
      list.innerHTML = '<li class="empty" style="background:none;border:0;padding:0">No members yet. Add at least two people.</li>';
    } else {
      list.innerHTML = s.members.map(function (m) {
        return '<li><span>' + esc(m.name) + '</span>' +
          '<button type="button" data-act="rename" data-id="' + esc(m.id) + '" aria-label="Rename ' + esc(m.name) + '">Edit</button>' +
          '<button type="button" data-act="remove" data-id="' + esc(m.id) + '" aria-label="Remove ' + esc(m.name) + '">&times;</button></li>';
      }).join('');
    }
    renderPayerAndSplit();
  }

  function renderPayerAndSplit() {
    var s = getActive();
    var payerSel = $('exp-payer');
    var prev = payerSel.value;
    payerSel.innerHTML = s.members.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>';
    }).join('');
    if (prev && s.members.some(function (m) { return m.id === prev; })) payerSel.value = prev;

    $('exp-split').innerHTML = s.members.map(function (m) {
      var checked = draft.shareIds === null || draft.shareIds.indexOf(m.id) !== -1;
      return '<label><input type="checkbox" value="' + esc(m.id) + '"' + (checked ? ' checked' : '') + '> ' + esc(m.name) + '</label>';
    }).join('') || '<span class="empty">Add members first.</span>';
  }

  function currentShareIds() {
    var boxes = $('exp-split').querySelectorAll('input[type="checkbox"]');
    var ids = [];
    for (var i = 0; i < boxes.length; i++) if (boxes[i].checked) ids.push(boxes[i].value);
    return ids;
  }

  function renderExpenses() {
    var s = getActive();
    var sym = s.currency;
    var box = $('expense-list');
    if (!s.expenses.length) {
      box.innerHTML = '<p class="empty">No expenses yet.</p>';
      return;
    }
    var nameOf = function (id) {
      for (var i = 0; i < s.members.length; i++) if (s.members[i].id === id) return s.members[i].name;
      return '(removed)';
    };
    var total = 0;
    box.innerHTML = s.expenses.map(function (e) {
      total += e.amount;
      var everyone = e.shareIds.length === s.members.length;
      var who = everyone ? 'everyone' : e.shareIds.map(nameOf).join(', ');
      return '<div class="exp"><div>' +
        '<div class="title">' + esc(e.desc) + '</div>' +
        '<div class="meta">Paid by ' + esc(nameOf(e.payerId)) + ' &middot; shared by ' + esc(who) + '</div>' +
        '<div class="acts"><button type="button" data-act="edit" data-id="' + esc(e.id) + '">Edit</button>' +
        '<button type="button" class="del" data-act="delete" data-id="' + esc(e.id) + '">Delete</button></div>' +
        '</div><div class="amt">' + esc(formatMoney(e.amount, sym)) + '</div></div>';
    }).join('') + '<div class="total">Total: ' + esc(formatMoney(total, sym)) + '</div>';
  }

  function renderDashboard() {
    var s = getActive();
    var sym = s.currency;
    var ledger = computeLedger(s);
    var rows = ledger.rows;

    // Net balance bars
    if (!rows.length || !s.expenses.length) {
      $('balance-bars').innerHTML = '<p class="empty">Balances appear once you add expenses.</p>';
      $('compare-bars').innerHTML = '<p class="empty">Add expenses to compare what each person paid with their fair share.</p>';
    } else {
      var maxAbs = Math.max.apply(null, rows.map(function (r) { return Math.abs(r.net); })) || 1;
      $('balance-bars').innerHTML = rows.map(function (r) {
        var pct = Math.round((Math.abs(r.net) / maxAbs) * 50 * 100) / 100;
        var cls = r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : 'zero';
        var fill = r.net === 0 ? '' : '<div class="fill ' + cls + '" style="width:' + pct + '%"></div>';
        var label = r.net === 0 ? 'settled' : (r.net > 0 ? '+' : '-') + formatMoney(Math.abs(r.net), sym);
        return '<div class="bal"><div class="name" title="' + esc(r.name) + '">' + esc(r.name) + '</div>' +
          '<div class="axis">' + fill + '</div><div class="val ' + cls + '">' + esc(label) + '</div></div>';
      }).join('') +
        '<div class="legend"><span><i class="dot pos"></i>Gets money back (net payer)</span>' +
        '<span><i class="dot neg"></i>Owes money (net borrower)</span></div>';

      var maxVal = Math.max.apply(null, rows.map(function (r) { return Math.max(r.paid, r.share); })) || 1;
      $('compare-bars').innerHTML = rows.map(function (r) {
        return '<div class="cmp"><div class="name">' + esc(r.name) + '</div>' +
          '<div class="line"><div class="track"><div class="bar paid" style="width:' + (r.paid / maxVal * 100) + '%"></div></div>' +
          '<div class="num">Paid ' + esc(formatMoney(r.paid, sym)) + '</div></div>' +
          '<div class="line"><div class="track"><div class="bar share" style="width:' + (r.share / maxVal * 100) + '%"></div></div>' +
          '<div class="num">Share ' + esc(formatMoney(r.share, sym)) + '</div></div></div>';
      }).join('') +
        '<div class="legend"><span><i class="dot paid"></i>Total paid</span><span><i class="dot share"></i>Fair share</span></div>';
    }

    // Settlement cards
    var transfers = simplifyDebts(rows);
    if (!s.expenses.length) {
      $('settle-cards').innerHTML = '<p class="empty">Nothing to settle yet.</p>';
    } else if (!transfers.length) {
      $('settle-cards').innerHTML = '<div class="allclear">Everyone is settled. No payments needed.</div>';
    } else {
      $('settle-cards').innerHTML = '<p class="empty" style="margin-bottom:8px">' + transfers.length +
        ' payment' + (transfers.length > 1 ? 's' : '') + ' settle everything:</p>' +
        transfers.map(function (t) {
          return '<div class="settle"><span class="who">' + esc(t.from) + '</span><span class="arrow">pays</span>' +
            '<span class="who">' + esc(t.to) + '</span><span class="money">' + esc(formatMoney(t.amount, sym)) + '</span></div>';
        }).join('');
    }

    $('summary-text').value = buildSummary(s);
  }

  function renderAll() {
    renderSessionBar();
    renderMembers();
    renderExpenses();
    renderDashboard();
  }

  function resetExpenseForm() {
    draft.editingId = null;
    draft.shareIds = null;
    $('exp-desc').value = '';
    $('exp-amount').value = '';
    $('btn-save-exp').textContent = 'Add expense';
    $('btn-cancel-edit').hidden = true;
    $('h-expense').textContent = '3. Add Expense';
    setMsg('exp-msg', '');
    renderPayerAndSplit();
  }

  /* ----- Session events ----- */
  $('session-select').addEventListener('change', function (e) {
    store.activeId = e.target.value;
    saveStore();
    resetExpenseForm();
    renderAll();
  });

  $('btn-new-session').addEventListener('click', function () {
    var s = newSession('New event');
    store.sessions.push(s);
    store.activeId = s.id;
    saveStore();
    resetExpenseForm();
    renderAll();
    $('session-title').focus();
    $('session-title').select();
  });

  $('btn-delete-session').addEventListener('click', function () {
    var s = getActive();
    if (!window.confirm('Delete "' + (s.title || 'Untitled event') + '" and all of its expenses?')) return;
    store.sessions = store.sessions.filter(function (x) { return x.id !== s.id; });
    if (!store.sessions.length) store.sessions.push(newSession('My first event'));
    store.activeId = store.sessions[0].id;
    saveStore();
    resetExpenseForm();
    renderAll();
  });

  $('session-title').addEventListener('input', function (e) {
    var s = getActive();
    s.title = e.target.value.trim() ? e.target.value : '';
    saveStore();
    var opt = $('session-select').options[$('session-select').selectedIndex];
    if (opt) opt.textContent = s.title || 'Untitled event';
    $('summary-text').value = buildSummary(s);
  });

  $('session-currency').addEventListener('change', function (e) {
    getActive().currency = e.target.value;
    saveStore();
    renderExpenses();
    renderDashboard();
  });

  /* ----- Member events ----- */
  $('member-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var s = getActive();
    var name = $('member-name').value.trim().replace(/\s+/g, ' ');
    if (!name) { setMsg('member-msg', 'Please enter a name.'); return; }
    var dup = s.members.some(function (m) { return m.name.toLowerCase() === name.toLowerCase(); });
    if (dup) { setMsg('member-msg', 'That name is already in the group. Use a different name.'); return; }
    var member = { id: uid(), name: name };
    s.members.push(member);
    if (draft.shareIds !== null) draft.shareIds.push(member.id);
    saveStore();
    $('member-name').value = '';
    setMsg('member-msg', '');
    renderMembers();
    renderDashboard();
    $('member-name').focus();
  });

  $('member-list').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var s = getActive();
    var id = btn.getAttribute('data-id');
    var member = s.members.filter(function (m) { return m.id === id; })[0];
    if (!member) return;

    if (btn.getAttribute('data-act') === 'rename') {
      var next = window.prompt('Rename member:', member.name);
      if (next === null) return;
      next = next.trim().replace(/\s+/g, ' ');
      if (!next) { setMsg('member-msg', 'Name cannot be empty.'); return; }
      var clash = s.members.some(function (m) { return m.id !== id && m.name.toLowerCase() === next.toLowerCase(); });
      if (clash) { setMsg('member-msg', 'That name is already in the group.'); return; }
      member.name = next;
      setMsg('member-msg', '');
    } else {
      var used = s.expenses.some(function (x) { return x.payerId === id || x.shareIds.indexOf(id) !== -1; });
      if (used) {
        setMsg('member-msg', member.name + ' is part of existing expenses. Delete or edit those expenses first.');
        return;
      }
      s.members = s.members.filter(function (m) { return m.id !== id; });
      if (draft.shareIds !== null) draft.shareIds = draft.shareIds.filter(function (x) { return x !== id; });
      setMsg('member-msg', '');
    }
    saveStore();
    renderMembers();
    renderExpenses();
    renderDashboard();
  });

  /* ----- Expense events ----- */
  $('exp-split').addEventListener('change', function () {
    draft.shareIds = currentShareIds();
  });
  $('btn-all').addEventListener('click', function () {
    draft.shareIds = null;
    renderPayerAndSplit();
  });
  $('btn-none').addEventListener('click', function () {
    draft.shareIds = [];
    renderPayerAndSplit();
  });

  $('expense-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var s = getActive();
    var desc = $('exp-desc').value.trim();
    var amount = toCents($('exp-amount').value);
    var payerId = $('exp-payer').value;
    var shareIds = currentShareIds();

    if (s.members.length < 2) return setMsg('exp-msg', 'Add at least two members before logging expenses.');
    if (!desc) return setMsg('exp-msg', 'Please enter an item description.');
    if (amount === null) return setMsg('exp-msg', 'Enter a valid amount greater than 0 (numbers only, up to 2 decimals).');
    if (!payerId) return setMsg('exp-msg', 'Choose who paid.');
    if (!shareIds.length) return setMsg('exp-msg', 'Select at least one member who shared this expense.');

    if (draft.editingId) {
      var ex = s.expenses.filter(function (x) { return x.id === draft.editingId; })[0];
      if (ex) { ex.desc = desc; ex.amount = amount; ex.payerId = payerId; ex.shareIds = shareIds; }
    } else {
      s.expenses.push({ id: uid(), desc: desc, amount: amount, payerId: payerId, shareIds: shareIds });
    }
    saveStore();
    resetExpenseForm();
    renderExpenses();
    renderDashboard();
    $('exp-desc').focus();
  });

  $('btn-cancel-edit').addEventListener('click', resetExpenseForm);

  $('expense-list').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var s = getActive();
    var id = btn.getAttribute('data-id');
    var ex = s.expenses.filter(function (x) { return x.id === id; })[0];
    if (!ex) return;

    if (btn.getAttribute('data-act') === 'delete') {
      if (!window.confirm('Delete expense "' + ex.desc + '"?')) return;
      s.expenses = s.expenses.filter(function (x) { return x.id !== id; });
      if (draft.editingId === id) resetExpenseForm();
      saveStore();
      renderExpenses();
      renderDashboard();
    } else {
      draft.editingId = id;
      draft.shareIds = ex.shareIds.slice();
      $('exp-desc').value = ex.desc;
      $('exp-amount').value = (ex.amount / 100).toFixed(2);
      renderPayerAndSplit();
      $('exp-payer').value = ex.payerId;
      $('btn-save-exp').textContent = 'Update expense';
      $('btn-cancel-edit').hidden = false;
      $('h-expense').textContent = '3. Edit Expense';
      setMsg('exp-msg', '');
      $('expense-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('exp-desc').focus();
    }
  });

  /* ----- Export events ----- */
  $('btn-copy').addEventListener('click', function () {
    var text = $('summary-text').value;
    var done = function () { setMsg('copy-msg', 'Summary copied to clipboard.', true); };
    var fallback = function () {
      var ta = $('summary-text');
      ta.removeAttribute('readonly');
      ta.select();
      try { document.execCommand('copy'); done(); } catch (err) { setMsg('copy-msg', 'Press Ctrl+C to copy the selected text.'); }
      ta.setAttribute('readonly', 'readonly');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  });

  $('btn-print').addEventListener('click', function () { window.print(); });

  /* ----- Start ----- */
  loadStore();
  renderAll();
}
