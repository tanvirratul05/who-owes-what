-- =====================================================================
-- ITM 428 - Software Engineering Project
-- Visual Group Expense & Settlement Visualizer ("Who Owes What?")
-- Student : Tanvir Dewan Ratul (ID 093241510004)
-- Database: relational schema (SQLite dialect) for Sessions, Members,
--           Expenses and Expense_Shares, as described in the proposal's
--           optional backend / Tier 3 relational persistence layer.
-- Money is stored as INTEGER minor units (e.g. paisa/cents) to avoid
-- floating-point rounding errors.
-- =====================================================================

PRAGMA foreign_keys = ON;

DROP VIEW  IF EXISTS v_member_balances;
DROP VIEW  IF EXISTS v_session_totals;
DROP TABLE IF EXISTS expense_shares;
DROP TABLE IF EXISTS expenses;
DROP TABLE IF EXISTS members;
DROP TABLE IF EXISTS sessions;

-- ---------------------------------------------------------------------
-- Event / trip sessions
-- ---------------------------------------------------------------------
CREATE TABLE sessions (
    session_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT    NOT NULL CHECK (length(trim(title)) > 0),
    currency     TEXT    NOT NULL DEFAULT 'BDT',
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------
-- Group members (participants) of a session
-- ---------------------------------------------------------------------
CREATE TABLE members (
    member_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   INTEGER NOT NULL,
    name         TEXT    NOT NULL CHECK (length(trim(name)) > 0),
    FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE,
    UNIQUE (session_id, name)
);

-- ---------------------------------------------------------------------
-- Expenses: one row per shared bill, with the member who paid
-- ---------------------------------------------------------------------
CREATE TABLE expenses (
    expense_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id    INTEGER NOT NULL,
    description   TEXT    NOT NULL CHECK (length(trim(description)) > 0),
    amount_minor  INTEGER NOT NULL CHECK (amount_minor > 0),
    payer_id      INTEGER NOT NULL,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE,
    FOREIGN KEY (payer_id)   REFERENCES members(member_id)
);

-- ---------------------------------------------------------------------
-- Expense_Shares: which members share each expense (full-group or custom
-- subset). share_minor holds the exact integer share; leftover minor units
-- from uneven division go to the first sharers (lowest member_id), so the
-- shares of an expense always add up to its amount.
-- ---------------------------------------------------------------------
CREATE TABLE expense_shares (
    expense_id   INTEGER NOT NULL,
    member_id    INTEGER NOT NULL,
    share_minor  INTEGER NOT NULL CHECK (share_minor >= 0),
    PRIMARY KEY (expense_id, member_id),
    FOREIGN KEY (expense_id) REFERENCES expenses(expense_id) ON DELETE CASCADE,
    FOREIGN KEY (member_id)  REFERENCES members(member_id)
);

CREATE INDEX idx_members_session   ON members(session_id);
CREATE INDEX idx_expenses_session  ON expenses(session_id);
CREATE INDEX idx_expenses_payer    ON expenses(payer_id);
CREATE INDEX idx_shares_member     ON expense_shares(member_id);

-- ---------------------------------------------------------------------
-- Views used by the balance engine
-- ---------------------------------------------------------------------

-- Net balance per member: total paid - fair share.
-- Positive = creditor (gets money back), negative = debtor (owes money).
CREATE VIEW v_member_balances AS
SELECT
    m.session_id,
    m.member_id,
    m.name,
    COALESCE((SELECT SUM(e.amount_minor)  FROM expenses e        WHERE e.payer_id  = m.member_id), 0) AS paid_minor,
    COALESCE((SELECT SUM(s.share_minor)   FROM expense_shares s  WHERE s.member_id = m.member_id), 0) AS share_minor,
    COALESCE((SELECT SUM(e.amount_minor)  FROM expenses e        WHERE e.payer_id  = m.member_id), 0)
  - COALESCE((SELECT SUM(s.share_minor)   FROM expense_shares s  WHERE s.member_id = m.member_id), 0) AS net_minor
FROM members m;

-- Total group spending per session.
CREATE VIEW v_session_totals AS
SELECT
    s.session_id,
    s.title,
    COUNT(e.expense_id)              AS expense_count,
    COALESCE(SUM(e.amount_minor), 0) AS total_minor
FROM sessions s
LEFT JOIN expenses e ON e.session_id = s.session_id
GROUP BY s.session_id, s.title;

-- ---------------------------------------------------------------------
-- Sample data: "Semester Study Tour" with four members
-- (amounts in paisa: 60000 = 600.00)
-- ---------------------------------------------------------------------
INSERT INTO sessions (title, currency) VALUES ('Semester Study Tour', 'BDT');

INSERT INTO members (session_id, name) VALUES
    (1, 'Ratul'),   -- member_id 1
    (1, 'Afia'),    -- member_id 2
    (1, 'Nabil'),   -- member_id 3
    (1, 'Sadia');   -- member_id 4

INSERT INTO expenses (session_id, description, amount_minor, payer_id) VALUES
    (1, 'Hotel booking', 60000, 1),   -- expense 1: paid by Ratul, shared by all
    (1, 'Group dinner',  20000, 2),   -- expense 2: paid by Afia, shared by all
    (1, 'Taxi',           9000, 3);   -- expense 3: paid by Nabil, shared by Nabil + Sadia

INSERT INTO expense_shares (expense_id, member_id, share_minor) VALUES
    (1, 1, 15000), (1, 2, 15000), (1, 3, 15000), (1, 4, 15000),
    (2, 1,  5000), (2, 2,  5000), (2, 3,  5000), (2, 4,  5000),
    (3, 3,  4500), (3, 4,  4500);

-- ---------------------------------------------------------------------
-- Example queries
-- ---------------------------------------------------------------------

-- 1) Paid, fair share and net balance for every member of session 1
SELECT name, paid_minor / 100.0 AS paid, share_minor / 100.0 AS fair_share, net_minor / 100.0 AS net_balance
FROM v_member_balances
WHERE session_id = 1
ORDER BY net_minor DESC;

-- 2) Creditors (positive) and debtors (negative) used by the settlement engine
SELECT name, net_minor / 100.0 AS creditor_amount
FROM v_member_balances WHERE session_id = 1 AND net_minor > 0 ORDER BY net_minor DESC;

SELECT name, -net_minor / 100.0 AS debtor_amount
FROM v_member_balances WHERE session_id = 1 AND net_minor < 0 ORDER BY net_minor ASC;

-- 3) Total spending per session
SELECT * FROM v_session_totals;

-- 4) Itemised expenses with payer and number of sharers
SELECT e.description, e.amount_minor / 100.0 AS amount, p.name AS paid_by, COUNT(s.member_id) AS shared_by
FROM expenses e
JOIN members p ON p.member_id = e.payer_id
JOIN expense_shares s ON s.expense_id = e.expense_id
WHERE e.session_id = 1
GROUP BY e.expense_id, e.description, e.amount_minor, p.name;

-- 5) Integrity check: net balances of a session must always sum to zero
SELECT SUM(net_minor) AS must_be_zero FROM v_member_balances WHERE session_id = 1;
