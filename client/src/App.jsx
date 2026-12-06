import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  api,
  apiDownload,
  buildQuery,
  clearLegacyStorage
} from './api';
import { money, StatusBadge } from './utils';
import { ForceChangePassword, ChangePasswordModal } from './components/PasswordModals';
import { OfferingsFilterBar } from './components/OfferingsFilterBar';
import { AdminZonesCells } from './components/AdminZonesCells';
import { AdminUsers } from './components/AdminUsers';

const EMPTY_FILTERS = {
  q: '',
  zone_id: 'all',
  cell_id: 'all',
  status: 'all',
  from: '',
  to: ''
};

function Header({ user, onOpenChangePassword, onLogout }) {
  return (
    <header className="header">
      <div>
        <h1>🕊️ Cell Offerings Tracker</h1>
        <p className="muted">
          {user.name} · <span className="role-tag">{user.role}</span>
          {user.cell_name ? ` · ${user.cell_name}` : ''}
        </p>
      </div>
      <div className="header-actions">
        <button className="btn btn-outline btn-sm" onClick={onOpenChangePassword}>
          Change Password
        </button>
        <button className="btn btn-outline btn-sm" onClick={onLogout}>
          Log out
        </button>
      </div>
    </header>
  );
}

/* ---------------- LOGIN ---------------- */

function Login({ onLogin }) {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ phone, password })
      });
      onLogin(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit}>
        <h1>🕊️ Cell Offerings Tracker</h1>
        <p className="muted">Sign in to continue</p>
        {error && <div className="alert error">{error}</div>}
        <label>Phone number
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. 0244123456"
            inputMode="tel"
            required
          />
        </label>
        <label>Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Your password"
            required
          />
        </label>
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

/* ---------------- LEADER ---------------- */

function SubmitOffering({ onDone, prefill, onClearPrefill }) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [txn, setTxn] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (prefill) {
      setAmount(String(prefill.amount));
      setDate(prefill.meeting_date);
      setTxn(prefill.momo_transaction_id);
      setError('');
      setSuccess('');
    }
  }, [prefill]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setBusy(true);
    try {
      await api('/offerings', {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(amount),
          meeting_date: date,
          momo_transaction_id: txn.trim()
        })
      });
      setSuccess('Offering submitted! It is now pending verification by the treasurer.');
      setAmount('');
      setTxn('');
      onClearPrefill && onClearPrefill();
      onDone && onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <div className="card-header-row">
        <div>
          <h2>{prefill ? `Resubmit Offering #${prefill.id}` : 'Submit Offering'}</h2>
          <p className="muted">Send the offering to the church momo number, then enter the details here.</p>
        </div>
        {prefill && (
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => {
              setAmount('');
              setTxn('');
              setDate(new Date().toISOString().slice(0, 10));
              onClearPrefill();
            }}
          >
            Cancel resubmit
          </button>
        )}
      </div>

      {prefill && (
        <div className="alert warning small">
          <strong>Resubmitting rejected offering:</strong>{' '}
          {prefill.rejection_reason
            ? `Treasurer noted "${prefill.rejection_reason}". Fix the details below and submit again.`
            : 'Review and correct the details below, then submit again.'}
        </div>
      )}

      {error && <div className="alert error">{error}</div>}
      {success && <div className="alert success">{success}</div>}
      <label>Amount (GHS)
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          type="number"
          min="1"
          step="0.01"
          inputMode="decimal"
          placeholder="e.g. 150"
          required
        />
      </label>
      <label>Meeting date
        <input value={date} onChange={(e) => setDate(e.target.value)} type="date" required />
      </label>
      <label>Momo transaction ID
        <input
          value={txn}
          onChange={(e) => setTxn(e.target.value)}
          placeholder="From your payment confirmation SMS"
          required
        />
      </label>
      <button className="btn btn-primary btn-block" disabled={busy}>
        {busy ? 'Submitting…' : prefill ? 'Resubmit offering' : 'Submit offering'}
      </button>
    </form>
  );
}

function LeaderHome() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('history');
  const [reimbursed, setReimbursed] = useState([]);
  const [resubmitTarget, setResubmitTarget] = useState(null);
  const submitFormRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const [mine, reimb] = await Promise.all([
        api('/offerings/mine'),
        api('/reimbursements/mine')
      ]);
      setData(mine);
      setReimbursed(reimb.reimbursements);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleResubmit = (offering) => {
    setResubmitTarget(offering);
    submitFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (error) return <div className="alert error">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;

  return (
    <div className="stack">
      <div className="stats-row">
        <div className="stat-card">
          <span className="stat-label">Awaiting reimbursement</span>
          <span className="stat-value gold">{money(data.totals.verified)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Reimbursed</span>
          <span className="stat-value green">{money(data.totals.reimbursed)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Pending</span>
          <span className="stat-value">{money(data.totals.pending)}</span>
        </div>
      </div>

      <div ref={submitFormRef}>
        <SubmitOffering
          onDone={load}
          prefill={resubmitTarget}
          onClearPrefill={() => setResubmitTarget(null)}
        />
      </div>

      <div className="tabs">
        <button className={tab === 'history' ? 'tab active' : 'tab'} onClick={() => setTab('history')}>
          My submissions
        </button>
        <button className={tab === 'reimb' ? 'tab active' : 'tab'} onClick={() => setTab('reimb')}>
          Reimbursements
        </button>
      </div>

      {tab === 'history' && (
        <div className="card">
          {data.offerings.length === 0 && <p className="muted">No submissions yet.</p>}
          {data.offerings.map((o) => (
            <div key={o.id} className="row">
              <div>
                <strong>{money(o.amount)}</strong> · {o.meeting_date}
                <div className="muted small">Txn: {o.momo_transaction_id}</div>
                {o.status === 'rejected' && o.rejection_reason && (
                  <div className="alert error small">Rejected: {o.rejection_reason}</div>
                )}
              </div>
              <div className="row-right">
                {o.status === 'rejected' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleResubmit(o)}
                  >
                    Resubmit
                  </button>
                )}
                {o.reimbursed_at && <span className="badge badge-reimbursed">reimbursed</span>}
                <StatusBadge status={o.status} />
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'reimb' && (
        <div className="card">
          {reimbursed.length === 0 && (
            <p className="muted">
              No reimbursements yet. Verified offerings will appear here once paid out on Sunday.
            </p>
          )}
          {reimbursed.map((r) => (
            <div key={r.id} className="row">
              <div>
                <strong>{money(r.amount)}</strong> · {r.meeting_date}
                <div className="muted small">Txn: {r.momo_transaction_id} · Paid {r.paid_at}</div>
              </div>
              <span className="badge badge-reimbursed">paid</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- TREASURER ---------------- */

function RejectDialog({ offering, onDone, onCancel }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/offerings/${offering.id}/reject`, {
        method: 'PATCH',
        body: JSON.stringify({ reason })
      });
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h3>Reject offering #{offering.id} — {offering.cell_name} ({money(offering.amount)})</h3>
      {error && <div className="alert error">{error}</div>}
      <label>Reason (the leader will see this)
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Transaction ID not found in momo messages"
          required
        />
      </label>
      <div className="btn-row">
        <button type="button" className="btn btn-outline" onClick={onCancel}>Cancel</button>
        <button className="btn btn-danger" disabled={busy}>{busy ? 'Rejecting…' : 'Reject'}</button>
      </div>
    </form>
  );
}

function TreasurerHome() {
  const [pending, setPending] = useState([]);
  const [due, setDue] = useState([]);
  const [totalDue, setTotalDue] = useState(0);
  const [offerings, setOfferings] = useState([]);
  const [allReimb, setAllReimb] = useState([]);
  const [zones, setZones] = useState([]);
  const [cells, setCells] = useState([]);

  const [offeringFilters, setOfferingFilters] = useState(EMPTY_FILTERS);
  const [reimbFilters, setReimbFilters] = useState(EMPTY_FILTERS);
  const [exporting, setExporting] = useState(false);

  const [error, setError] = useState('');
  const [tab, setTab] = useState('pending');
  const [rejecting, setRejecting] = useState(null);
  const [message, setMessage] = useState('');

  const loadCore = useCallback(async () => {
    try {
      const [p, d, z, c] = await Promise.all([
        api('/offerings/pending'),
        api('/reimbursements/due'),
        api('/zones'),
        api('/cells')
      ]);
      setPending(p.offerings);
      setDue(d.due);
      setTotalDue(d.total_due);
      setZones(z.zones);
      setCells(c.cells);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const loadOfferings = useCallback(async (filters) => {
    try {
      const data = await api(`/offerings${buildQuery(filters)}`);
      setOfferings(data.offerings);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const loadReimbursements = useCallback(async (filters) => {
    try {
      const data = await api(`/reimbursements${buildQuery(filters)}`);
      setAllReimb(data.reimbursements);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => { loadCore(); }, [loadCore]);
  useEffect(() => { loadOfferings(offeringFilters); }, [loadOfferings, offeringFilters]);
  useEffect(() => { loadReimbursements(reimbFilters); }, [loadReimbursements, reimbFilters]);

  const reloadAll = () => {
    loadCore();
    loadOfferings(offeringFilters);
    loadReimbursements(reimbFilters);
  };

  const verify = async (id) => {
    setError('');
    setMessage('');
    try {
      await api(`/offerings/${id}/verify`, { method: 'PATCH' });
      setMessage(`Offering #${id} verified.`);
      reloadAll();
    } catch (err) {
      setError(err.message);
    }
  };

  const reimburse = async (offeringId) => {
    setError('');
    setMessage('');
    try {
      await api('/reimbursements', {
        method: 'POST',
        body: JSON.stringify({ offering_id: offeringId })
      });
      setMessage(`Reimbursed offering #${offeringId}.`);
      reloadAll();
    } catch (err) {
      setError(err.message);
    }
  };

  const exportCsv = async (endpoint, filters, fallback) => {
    setError('');
    setExporting(true);
    try {
      await apiDownload(`${endpoint}${buildQuery(filters)}`, fallback);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="stack">
      <div className="stats-row">
        <div className="stat-card">
          <span className="stat-label">Pending verification</span>
          <span className="stat-value">{pending.length}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Total to reimburse</span>
          <span className="stat-value gold">{money(totalDue)}</span>
        </div>
      </div>

      {message && <div className="alert success">{message}</div>}
      {error && <div className="alert error">{error}</div>}

      {rejecting && (
        <RejectDialog
          offering={rejecting}
          onDone={() => { setRejecting(null); setMessage('Offering rejected.'); reloadAll(); }}
          onCancel={() => setRejecting(null)}
        />
      )}

      <div className="tabs">
        <button className={tab === 'pending' ? 'tab active' : 'tab'} onClick={() => setTab('pending')}>
          Pending ({pending.length})
        </button>
        <button className={tab === 'due' ? 'tab active' : 'tab'} onClick={() => setTab('due')}>
          To reimburse ({due.length})
        </button>
        <button className={tab === 'offerings' ? 'tab active' : 'tab'} onClick={() => setTab('offerings')}>
          All offerings
        </button>
        <button className={tab === 'history' ? 'tab active' : 'tab'} onClick={() => setTab('history')}>
          Reimbursements
        </button>
      </div>

      {tab === 'pending' && (
        <div className="card">
          <p className="muted">Cross-check each transaction ID against the church momo messages, then verify or reject.</p>
          {pending.length === 0 && <p className="muted">Nothing pending. 🎉</p>}
          {pending.map((o) => (
            <div key={o.id} className="row">
              <div>
                <strong>{o.cell_name}</strong> <span className="muted small">({o.zone_name})</span> · {money(o.amount)} · {o.meeting_date}
                <div className="muted small">Txn: {o.momo_transaction_id} · by {o.leader_name} ({o.leader_phone})</div>
              </div>
              <div className="row-right">
                <button className="btn btn-verify btn-sm" onClick={() => verify(o.id)}>Verify</button>
                <button className="btn btn-outline btn-sm" onClick={() => setRejecting(o)}>Reject</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'due' && (
        <div className="card">
          <p className="muted">Verified offerings awaiting their Sunday payout.</p>
          {due.length === 0 && <p className="muted">Nothing to reimburse. 🎉</p>}
          {due.map((o) => (
            <div key={o.offering_id} className="row">
              <div>
                <strong>{o.cell_name}</strong> <span className="muted small">({o.zone_name})</span> · {money(o.amount)} · {o.meeting_date}
                <div className="muted small">Leader: {o.leader_name} ({o.leader_phone}) · Txn: {o.momo_transaction_id}</div>
              </div>
              <button className="btn btn-primary btn-sm" onClick={() => reimburse(o.offering_id)}>
                Mark reimbursed
              </button>
            </div>
          ))}
        </div>
      )}

      {tab === 'offerings' && (
        <div className="card">
          <h2>All offerings ({offerings.length})</h2>
          <OfferingsFilterBar
            filters={offeringFilters}
            onChange={setOfferingFilters}
            onReset={() => setOfferingFilters(EMPTY_FILTERS)}
            onExport={() => exportCsv('/offerings/export', offeringFilters, 'offerings.csv')}
            exporting={exporting}
            zones={zones}
            cells={cells}
            showStatus
          />
          {offerings.length === 0 && <p className="muted small">No offerings match your filters.</p>}
          {offerings.map((o) => (
            <div key={o.id} className="row">
              <div>
                <strong>{o.cell_name}</strong> <span className="muted small">({o.zone_name})</span> · {money(o.amount)} · {o.meeting_date}
                <div className="muted small">Txn: {o.momo_transaction_id} · by {o.leader_name}</div>
                {o.status === 'rejected' && o.rejection_reason && (
                  <div className="muted small text-danger">Reason: {o.rejection_reason}</div>
                )}
              </div>
              <div className="row-right">
                {o.reimbursed_at && <span className="badge badge-reimbursed">reimbursed</span>}
                <StatusBadge status={o.status} />
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'history' && (
        <div className="card">
          <h2>Reimbursements ({allReimb.length})</h2>
          <OfferingsFilterBar
            filters={reimbFilters}
            onChange={setReimbFilters}
            onReset={() => setReimbFilters(EMPTY_FILTERS)}
            onExport={() => exportCsv('/reimbursements/export', reimbFilters, 'reimbursements.csv')}
            exporting={exporting}
            zones={zones}
            cells={cells}
            showStatus={false}
            searchPlaceholder="Search txn ID, cell, or leader…"
          />
          {allReimb.length === 0 && <p className="muted small">No reimbursements match your filters.</p>}
          {allReimb.map((r) => (
            <div key={r.id} className="row">
              <div>
                <strong>{r.cell_name}</strong> <span className="muted small">({r.zone_name})</span> · {money(r.amount)} · {r.meeting_date}
                <div className="muted small">
                  Txn {r.momo_transaction_id} · paid to {r.paid_to_name} by {r.paid_by_name} on {r.paid_at}
                </div>
              </div>
              <span className="badge badge-reimbursed">paid</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- ADMIN ---------------- */

function AdminHome({ user }) {
  const [tab, setTab] = useState('offerings');
  const [allOfferings, setAllOfferings] = useState([]);
  const [filteredOfferings, setFilteredOfferings] = useState([]);
  const [allReimb, setAllReimb] = useState([]);
  const [filteredReimb, setFilteredReimb] = useState([]);
  const [zones, setZones] = useState([]);
  const [cells, setCells] = useState([]);
  const [users, setUsers] = useState([]);

  const [offeringFilters, setOfferingFilters] = useState(EMPTY_FILTERS);
  const [reimbFilters, setReimbFilters] = useState(EMPTY_FILTERS);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const loadDirectory = useCallback(async () => {
    try {
      const [z, c, u, o, r] = await Promise.all([
        api('/zones'),
        api('/cells'),
        api('/auth/users'),
        api('/offerings'),
        api('/reimbursements')
      ]);
      setZones(z.zones);
      setCells(c.cells);
      setUsers(u.users);
      setAllOfferings(o.offerings);
      setAllReimb(r.reimbursements);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const loadFilteredOfferings = useCallback(async (filters) => {
    try {
      const data = await api(`/offerings${buildQuery(filters)}`);
      setFilteredOfferings(data.offerings);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const loadFilteredReimb = useCallback(async (filters) => {
    try {
      const data = await api(`/reimbursements${buildQuery(filters)}`);
      setFilteredReimb(data.reimbursements);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => { loadDirectory(); }, [loadDirectory]);
  useEffect(() => { loadFilteredOfferings(offeringFilters); }, [loadFilteredOfferings, offeringFilters]);
  useEffect(() => { loadFilteredReimb(reimbFilters); }, [loadFilteredReimb, reimbFilters]);

  const exportCsv = async (endpoint, filters, fallback) => {
    setError('');
    setExporting(true);
    try {
      await apiDownload(`${endpoint}${buildQuery(filters)}`, fallback);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  };

  const totalSubmitted = allOfferings
    .filter((o) => o.status !== 'rejected')
    .reduce((s, o) => s + o.amount, 0);
  const totalReimbursed = allReimb.reduce((s, r) => s + r.amount, 0);

  return (
    <div className="stack">
      <div className="stats-row">
        <div className="stat-card">
          <span className="stat-label">Total offerings (not rejected)</span>
          <span className="stat-value">{money(totalSubmitted)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Total reimbursed</span>
          <span className="stat-value gold">{money(totalReimbursed)}</span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Total submissions</span>
          <span className="stat-value">{allOfferings.length}</span>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="tabs">
        <button className={tab === 'offerings' ? 'tab active' : 'tab'} onClick={() => setTab('offerings')}>
          Offerings
        </button>
        <button className={tab === 'reimbursements' ? 'tab active' : 'tab'} onClick={() => setTab('reimbursements')}>
          Reimbursements
        </button>
        <button className={tab === 'zones' ? 'tab active' : 'tab'} onClick={() => setTab('zones')}>
          Zones & Cells
        </button>
        <button className={tab === 'users' ? 'tab active' : 'tab'} onClick={() => setTab('users')}>
          Users
        </button>
      </div>

      {tab === 'offerings' && (
        <div className="card">
          <h2>All offerings ({filteredOfferings.length})</h2>
          <p className="muted small">Read-only oversight view. Only the Treasurer can verify, reject, or reimburse.</p>
          <OfferingsFilterBar
            filters={offeringFilters}
            onChange={setOfferingFilters}
            onReset={() => setOfferingFilters(EMPTY_FILTERS)}
            onExport={() => exportCsv('/offerings/export', offeringFilters, 'offerings.csv')}
            exporting={exporting}
            zones={zones}
            cells={cells}
            showStatus
          />
          {filteredOfferings.length === 0 && <p className="muted small">No offerings found.</p>}
          {filteredOfferings.map((o) => (
            <div key={o.id} className="row">
              <div>
                <strong>{o.cell_name}</strong> <span className="muted small">({o.zone_name})</span> · {money(o.amount)} · {o.meeting_date}
                <div className="muted small">Txn {o.momo_transaction_id} · by {o.leader_name}</div>
                {o.status === 'rejected' && o.rejection_reason && (
                  <div className="muted small text-danger">Reason: {o.rejection_reason}</div>
                )}
              </div>
              <div className="row-right">
                {o.reimbursed_at && <span className="badge badge-reimbursed">reimbursed</span>}
                <StatusBadge status={o.status} />
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'reimbursements' && (
        <div className="card">
          <h2>All reimbursements ({filteredReimb.length})</h2>
          <OfferingsFilterBar
            filters={reimbFilters}
            onChange={setReimbFilters}
            onReset={() => setReimbFilters(EMPTY_FILTERS)}
            onExport={() => exportCsv('/reimbursements/export', reimbFilters, 'reimbursements.csv')}
            exporting={exporting}
            zones={zones}
            cells={cells}
            showStatus={false}
            searchPlaceholder="Search txn ID, cell, or leader…"
          />
          {filteredReimb.length === 0 && <p className="muted small">No reimbursements found.</p>}
          {filteredReimb.map((r) => (
            <div key={r.id} className="row">
              <div>
                <strong>{r.cell_name}</strong> <span className="muted small">({r.zone_name})</span> · {money(r.amount)} · {r.meeting_date}
                <div className="muted small">
                  Txn {r.momo_transaction_id} · paid to {r.paid_to_name} by {r.paid_by_name} on {r.paid_at}
                </div>
              </div>
              <span className="badge badge-reimbursed">paid</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'zones' && (
        <AdminZonesCells zones={zones} cells={cells} onChanged={loadDirectory} />
      )}

      {tab === 'users' && (
        <AdminUsers currentUser={user} users={users} cells={cells} onChanged={loadDirectory} />
      )}
    </div>
  );
}

/* ---------------- ROOT APP ---------------- */

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [showChangePw, setShowChangePw] = useState(false);

  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // Clear local UI state even if offline
    }
    clearLegacyStorage();
    setShowChangePw(false);
    setUser(null);
  };

  // Restore active HttpOnly cookie session on mount and clean up any legacy localStorage tokens
  useEffect(() => {
    clearLegacyStorage();
    api('/auth/me')
      .then((data) => {
        setUser(data.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => {
        setCheckingSession(false);
      });
  }, []);

  if (checkingSession) {
    return (
      <div className="login-wrap">
        <p className="muted">Loading…</p>
      </div>
    );
  }

  if (!user) return <Login onLogin={setUser} />;

  if (user.must_change_password) {
    return (
      <ForceChangePassword
        user={user}
        onChanged={(updated) => setUser(updated)}
        onLogout={logout}
      />
    );
  }

  return (
    <div className="app">
      <Header
        user={user}
        onOpenChangePassword={() => setShowChangePw(true)}
        onLogout={logout}
      />
      <main>
        {user.role === 'leader' && <LeaderHome user={user} />}
        {user.role === 'treasurer' && <TreasurerHome user={user} />}
        {user.role === 'admin' && <AdminHome user={user} />}
      </main>

      {showChangePw && (
        <ChangePasswordModal
          onClose={() => setShowChangePw(false)}
          onChanged={(updated) => setUser(updated)}
        />
      )}
    </div>
  );
}
