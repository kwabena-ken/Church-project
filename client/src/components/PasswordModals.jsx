import React, { useState } from 'react';
import { api, saveSession } from '../api';
import { copyToClipboard } from '../utils';

export function ForceChangePassword({ user, onChanged, onLogout }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    if (newPassword === currentPassword) {
      setError('New password must be different from your temporary password');
      return;
    }

    setBusy(true);
    try {
      const data = await api('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword
        })
      });
      saveSession(data.token, data.user);
      onChanged(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit}>
        <h1>🔒 Set Your Password</h1>
        <p className="muted">
          Welcome, <strong>{user.name}</strong>. Please choose a personal password before continuing.
        </p>
        {error && <div className="alert error">{error}</div>}
        <label>Current (temporary) password
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Enter the password you just used"
            required
          />
        </label>
        <label>New password (min 8 characters)
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Choose a strong password"
            minLength={8}
            required
          />
        </label>
        <label>Confirm new password
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter your new password"
            minLength={8}
            required
          />
        </label>
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Saving…' : 'Set new password & continue'}
        </button>
        <button
          type="button"
          className="btn btn-outline btn-block"
          style={{ marginTop: 8 }}
          onClick={onLogout}
        >
          Log out
        </button>
      </form>
    </div>
  );
}

export function ChangePasswordModal({ onClose, onChanged }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    if (newPassword === currentPassword) {
      setError('New password must be different from your current password');
      return;
    }

    setBusy(true);
    try {
      const data = await api('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword
        })
      });
      saveSession(data.token, data.user);
      onChanged && onChanged(data.user);
      setSuccess('Password updated successfully!');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <h3>Change Password</h3>
        <p className="muted small">Choose a new password of at least 8 characters.</p>
        {error && <div className="alert error">{error}</div>}
        {success && <div className="alert success">{success}</div>}
        <form onSubmit={submit}>
          <label>Current password
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </label>
          <label>New password
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          <label>Confirm new password
            <input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              minLength={8}
              required
            />
          </label>
          <div className="btn-row">
            <button type="button" className="btn btn-outline" onClick={onClose}>
              Close
            </button>
            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Update password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function TempPasswordModal({ title, userName, userPhone, password, onClose }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await copyToClipboard(password);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback: user can still highlight and copy manually
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()}>
        <h3>🔑 {title || 'Temporary Password'}</h3>
        <p className="muted small">
          Share this one-time password with <strong>{userName}</strong> ({userPhone}) via WhatsApp or SMS.
          They will be required to choose a personal password as soon as they sign in.
        </p>

        <div className="temp-pw-box">
          <code>{password}</code>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleCopy}>
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>

        <div className="alert warning small">
          This password is shown <strong>only once</strong>. If lost, click Reset Password to generate a new one.
        </div>

        <div className="btn-row">
          <button type="button" className="btn btn-primary btn-block" style={{ marginTop: 4 }} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
