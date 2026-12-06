import React, { useState } from 'react';
import { api } from '../api';
import { TempPasswordModal } from './PasswordModals';

export function AdminUsers({ currentUser, users, cells, onChanged }) {
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [tempPwModal, setTempPwModal] = useState(null);

  // Filters
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [showInactive, setShowInactive] = useState(true);

  // Create form
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState('leader');
  const [cellId, setCellId] = useState('');
  const [password, setPassword] = useState('');
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [busyCreate, setBusyCreate] = useState(false);

  // Edit modal
  const [editingUser, setEditingUser] = useState(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editCellId, setEditCellId] = useState('');
  const [editReplace, setEditReplace] = useState(false);
  const [editConflict, setEditConflict] = useState('');
  const [busyEdit, setBusyEdit] = useState(false);

  const activeCells = cells.filter((c) => c.is_active);
  const selectedCreateCell = activeCells.find((c) => String(c.id) === String(cellId));

  const clearAlerts = () => {
    setError('');
    setMessage('');
  };

  const createUser = async (e) => {
    e.preventDefault();
    clearAlerts();
    setBusyCreate(true);
    try {
      const payload = {
        name,
        phone,
        role,
        ...(role === 'leader' ? { cell_id: Number(cellId), replace_existing_leader: replaceExisting } : {}),
        ...(password ? { password } : {})
      };
      const data = await api('/auth/users', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setTempPwModal({
        title: 'User Created — Temporary Password',
        userName: data.user.name,
        userPhone: data.user.phone,
        password: data.temporary_password
      });
      setName('');
      setPhone('');
      setCellId('');
      setPassword('');
      setReplaceExisting(false);
      setMessage(`Created ${data.user.role} "${data.user.name}".`);
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyCreate(false);
    }
  };

  const startEdit = (u) => {
    setEditingUser(u);
    setEditName(u.name);
    setEditPhone(u.phone);
    setEditCellId(u.cell_id ? String(u.cell_id) : '');
    setEditReplace(false);
    setEditConflict('');
  };

  const saveEdit = async (e) => {
    e.preventDefault();
    clearAlerts();
    setEditConflict('');
    setBusyEdit(true);
    try {
      await api(`/auth/users/${editingUser.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName,
          phone: editPhone,
          ...(editingUser.role === 'leader'
            ? { cell_id: Number(editCellId), replace_existing_leader: editReplace }
            : {})
        })
      });
      setMessage(`Updated "${editName}".`);
      setEditingUser(null);
      await onChanged();
    } catch (err) {
      if (err.data?.code === 'CELL_HAS_LEADER') {
        setEditConflict(err.message);
      } else {
        setError(err.message);
      }
    } finally {
      setBusyEdit(false);
    }
  };

  const resetPassword = async (u) => {
    if (!window.confirm(`Reset password for ${u.name} (${u.phone})? They will receive a new one-time temporary password.`)) {
      return;
    }
    clearAlerts();
    try {
      const data = await api(`/auth/users/${u.id}/reset-password`, { method: 'POST' });
      setTempPwModal({
        title: 'Password Reset — Temporary Password',
        userName: u.name,
        userPhone: u.phone,
        password: data.temporary_password
      });
      setMessage(`Password reset for "${u.name}".`);
      await onChanged();
    } catch (err) {
      setError(err.message);
    }
  };

  const deactivateUser = async (u) => {
    if (!window.confirm(`Deactivate ${u.name}? Past offerings and reimbursements will remain intact.`)) {
      return;
    }
    clearAlerts();
    try {
      await api(`/auth/users/${u.id}/deactivate`, { method: 'PATCH' });
      setMessage(`Deactivated "${u.name}".`);
      await onChanged();
    } catch (err) {
      setError(err.message);
    }
  };

  const reactivateUser = async (u, replaceLeader = false) => {
    clearAlerts();
    try {
      await api(`/auth/users/${u.id}/reactivate`, {
        method: 'PATCH',
        body: JSON.stringify({ replace_existing_leader: replaceLeader })
      });
      setMessage(`Reactivated "${u.name}".`);
      await onChanged();
    } catch (err) {
      if (err.data?.code === 'CELL_HAS_LEADER') {
        const existingName = err.data.existing_leader?.name || 'the current leader';
        if (window.confirm(`${err.message}\n\nReplace ${existingName} and reactivate ${u.name}?`)) {
          return reactivateUser(u, true);
        }
      } else {
        setError(err.message);
      }
    }
  };

  const filteredUsers = users.filter((u) => {
    if (!showInactive && !u.is_active) return false;
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hay = `${u.name} ${u.phone} ${u.cell_name || ''} ${u.zone_name || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return (
    <div className="stack">
      {message && <div className="alert success">{message}</div>}
      {error && <div className="alert error">{error}</div>}

      {/* CREATE USER */}
      <form className="card" onSubmit={createUser}>
        <h2>Add User</h2>
        <p className="muted small">
          Leave password blank to auto-generate a one-time temporary password (recommended).
        </p>

        <div className="form-grid">
          <label>Full name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ama Mensah"
              required
            />
          </label>
          <label>Phone number
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. 0244123456"
              inputMode="tel"
              required
            />
          </label>
          <label>Role
            <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="leader">Cell Leader</option>
              <option value="treasurer">Treasurer</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          {role === 'leader' && (
            <label>Assigned cell
              <select
                className="select"
                value={cellId}
                onChange={(e) => { setCellId(e.target.value); setReplaceExisting(false); }}
                required
              >
                <option value="">Select active cell…</option>
                {activeCells.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.zone_name} — {c.name}{c.leader_name ? ` (Leader: ${c.leader_name})` : ' (Unassigned)'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>Temporary password (optional)
            <input
              type="text"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Auto-generated if left blank"
              minLength={8}
            />
          </label>
        </div>

        {role === 'leader' && selectedCreateCell?.leader_name && (
          <label className="checkbox-row alert warning small">
            <input
              type="checkbox"
              checked={replaceExisting}
              onChange={(e) => setReplaceExisting(e.target.checked)}
            />
            <span>
              <strong>{selectedCreateCell.name}</strong> already has an active leader (<strong>{selectedCreateCell.leader_name}</strong>).
              Check this box to deactivate the previous leader and assign this new leader.
            </span>
          </label>
        )}

        <div className="btn-row">
          <button
            className="btn btn-primary"
            disabled={busyCreate || (role === 'leader' && selectedCreateCell?.leader_name && !replaceExisting)}
          >
            {busyCreate ? 'Creating…' : '+ Create user'}
          </button>
        </div>
      </form>

      {/* USERS LIST */}
      <div className="card">
        <h2>All Users ({filteredUsers.length})</h2>
        <div className="filter-grid" style={{ marginBottom: 12 }}>
          <input
            className="input filter-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, or cell…"
          />
          <select
            className="select"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="all">All roles</option>
            <option value="leader">Leaders</option>
            <option value="treasurer">Treasurers</option>
            <option value="admin">Admins</option>
          </select>
          <label className="checkbox-inline small muted">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Show inactive
          </label>
        </div>

        {filteredUsers.length === 0 && <p className="muted small">No matching users.</p>}
        {filteredUsers.map((u) => (
          <div key={u.id} className="row">
            <div>
              <strong>{u.name}</strong> · <span className="muted small">{u.phone}</span>
              <span className="badge" style={{ marginLeft: 6 }}>{u.role}</span>
              {!u.is_active && <span className="badge badge-inactive" style={{ marginLeft: 6 }}>inactive</span>}
              {Boolean(u.must_change_password) && (
                <span className="badge badge-pending" style={{ marginLeft: 6 }}>temp password</span>
              )}
              <div className="muted small">
                {u.role === 'leader'
                  ? (u.cell_name ? `${u.zone_name} — ${u.cell_name}` : 'No cell assigned')
                  : 'Church-wide access'}
              </div>
            </div>
            <div className="row-right wrap-actions">
              <button type="button" className="btn btn-outline btn-sm" onClick={() => startEdit(u)}>
                Edit
              </button>
              {u.id !== currentUser.id && (
                <button type="button" className="btn btn-outline btn-sm" onClick={() => resetPassword(u)}>
                  Reset PW
                </button>
              )}
              {u.is_active ? (
                u.id !== currentUser.id && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm text-danger"
                    onClick={() => deactivateUser(u)}
                  >
                    Deactivate
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="btn btn-verify btn-sm"
                  onClick={() => reactivateUser(u, false)}
                >
                  Reactivate
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* EDIT USER MODAL */}
      {editingUser && (
        <div className="modal-backdrop" onClick={() => setEditingUser(null)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()}>
            <h3>Edit {editingUser.role}: {editingUser.name}</h3>
            {editConflict && <div className="alert warning small">{editConflict}</div>}
            <form onSubmit={saveEdit}>
              <label>Full name
                <input value={editName} onChange={(e) => setEditName(e.target.value)} required />
              </label>
              <label>Phone number
                <input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} required />
              </label>
              {editingUser.role === 'leader' && (
                <label>Assigned cell
                  <select
                    className="select"
                    value={editCellId}
                    onChange={(e) => { setEditCellId(e.target.value); setEditReplace(false); setEditConflict(''); }}
                    required
                  >
                    <option value="">Select active cell…</option>
                    {activeCells.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.zone_name} — {c.name}
                        {c.leader_name && c.leader_id !== editingUser.id ? ` (Leader: ${c.leader_name})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {editingUser.role === 'leader' && (editConflict || (() => {
                const chosen = activeCells.find((c) => String(c.id) === String(editCellId));
                return chosen && chosen.leader_id && chosen.leader_id !== editingUser.id;
              })()) && (
                <label className="checkbox-row alert warning small" style={{ marginTop: 12 }}>
                  <input
                    type="checkbox"
                    checked={editReplace}
                    onChange={(e) => setEditReplace(e.target.checked)}
                  />
                  <span>Replace existing active leader in this cell (previous leader will be deactivated).</span>
                </label>
              )}
              <div className="btn-row">
                <button type="button" className="btn btn-outline" onClick={() => setEditingUser(null)}>
                  Cancel
                </button>
                <button className="btn btn-primary" disabled={busyEdit}>
                  {busyEdit ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ONE-TIME TEMP PASSWORD MODAL */}
      {tempPwModal && (
        <TempPasswordModal
          title={tempPwModal.title}
          userName={tempPwModal.userName}
          userPhone={tempPwModal.userPhone}
          password={tempPwModal.password}
          onClose={() => setTempPwModal(null)}
        />
      )}
    </div>
  );
}
