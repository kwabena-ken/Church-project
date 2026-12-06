import React, { useState } from 'react';
import { api } from '../api';
import { buildCsv, copyToClipboard, downloadTextFile } from '../utils';

const SAMPLE_CSV = [
  'zone_name,cell_name,leader_name,leader_phone',
  'North Zone,Grace Cell,Ama Mensah,0244100001',
  'North Zone,Hope Cell,Kofi Boateng,0244100002',
  'South Zone,Mercy Cell,Yaw Owusu,0244100003'
].join('\r\n') + '\r\n';

export function AdminZonesCells({ zones, cells, onChanged }) {
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  // Zones state
  const [newZoneName, setNewZoneName] = useState('');
  const [editingZoneId, setEditingZoneId] = useState(null);
  const [editZoneName, setEditZoneName] = useState('');
  const [busyZone, setBusyZone] = useState(false);

  // Cells state
  const [newCellName, setNewCellName] = useState('');
  const [newCellZoneId, setNewCellZoneId] = useState('');
  const [editingCellId, setEditingCellId] = useState(null);
  const [editCellName, setEditCellName] = useState('');
  const [editCellZoneId, setEditCellZoneId] = useState('');
  const [busyCell, setBusyCell] = useState(false);

  // Bulk CSV Import state
  const [csvText, setCsvText] = useState('');
  const [preview, setPreview] = useState(null);
  const [importResult, setImportResult] = useState(null);
  const [busyImport, setBusyImport] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState('');

  const clearAlerts = () => {
    setError('');
    setMessage('');
  };

  /* --- ZONES --- */
  const createZone = async (e) => {
    e.preventDefault();
    clearAlerts();
    setBusyZone(true);
    try {
      await api('/zones', {
        method: 'POST',
        body: JSON.stringify({ name: newZoneName })
      });
      setNewZoneName('');
      setMessage('Zone created.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyZone(false);
    }
  };

  const saveZoneRename = async (id) => {
    clearAlerts();
    setBusyZone(true);
    try {
      await api(`/zones/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: editZoneName })
      });
      setEditingZoneId(null);
      setMessage('Zone renamed.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyZone(false);
    }
  };

  /* --- CELLS --- */
  const createCell = async (e) => {
    e.preventDefault();
    clearAlerts();
    setBusyCell(true);
    try {
      await api('/cells', {
        method: 'POST',
        body: JSON.stringify({
          name: newCellName,
          zone_id: Number(newCellZoneId)
        })
      });
      setNewCellName('');
      setMessage('Cell created.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyCell(false);
    }
  };

  const startEditCell = (cell) => {
    setEditingCellId(cell.id);
    setEditCellName(cell.name);
    setEditCellZoneId(String(cell.zone_id));
  };

  const saveCellEdit = async (id) => {
    clearAlerts();
    setBusyCell(true);
    try {
      await api(`/cells/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editCellName,
          zone_id: Number(editCellZoneId)
        })
      });
      setEditingCellId(null);
      setMessage('Cell updated.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyCell(false);
    }
  };

  const toggleCellActive = async (cell) => {
    const nextActive = !cell.is_active;
    if (!nextActive && !window.confirm(`Archive cell "${cell.name}"? Past offerings and reimbursements will be kept intact.`)) {
      return;
    }
    clearAlerts();
    setBusyCell(true);
    try {
      await api(`/cells/${cell.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive })
      });
      setMessage(nextActive ? `Cell "${cell.name}" reactivated.` : `Cell "${cell.name}" archived.`);
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyCell(false);
    }
  };

  /* --- BULK CSV IMPORT --- */
  const downloadTemplate = () => {
    downloadTextFile('cells-import-template.csv', SAMPLE_CSV);
  };

  const runPreview = async (textToPreview) => {
    clearAlerts();
    setImportResult(null);
    if (!textToPreview.trim()) {
      setPreview(null);
      return;
    }
    setBusyImport(true);
    try {
      const data = await api('/cells/import', {
        method: 'POST',
        body: JSON.stringify({ csv: textToPreview, dry_run: true })
      });
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(err.message);
    } finally {
      setBusyImport(false);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      setCsvText(content);
      runPreview(content);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const confirmImport = async () => {
    clearAlerts();
    setBusyImport(true);
    try {
      const data = await api('/cells/import', {
        method: 'POST',
        body: JSON.stringify({ csv: csvText, dry_run: false })
      });
      setImportResult(data);
      setPreview(null);
      setCsvText('');
      setMessage(`Imported ${data.created.length} cell(s) and leader(s)! Download their temporary passwords below.`);
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyImport(false);
    }
  };

  const downloadPasswordsCsv = () => {
    if (!importResult?.created?.length) return;
    const csv = buildCsv(
      ['Zone', 'Cell', 'Leader Name', 'Leader Phone', 'Temporary Password'],
      importResult.created.map((r) => [
        r.zone_name,
        r.cell_name,
        r.leader_name,
        r.leader_phone,
        r.temporary_password
      ])
    );
    const today = new Date().toISOString().slice(0, 10);
    downloadTextFile(`leader-temp-passwords-${today}.csv`, csv);
  };

  const copyPw = async (phone, pw) => {
    await copyToClipboard(pw);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(''), 2000);
  };

  return (
    <div className="stack">
      {message && <div className="alert success">{message}</div>}
      {error && <div className="alert error">{error}</div>}

      {/* BULK CSV IMPORT */}
      <div className="card">
        <div className="card-header-row">
          <div>
            <h2>Bulk CSV Import</h2>
            <p className="muted small">
              Import zones, cells, and leaders from Excel or Google Sheets in one step.
            </p>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={downloadTemplate}>
            ⬇ Sample CSV
          </button>
        </div>

        <div className="import-controls">
          <label className="file-upload-btn btn btn-primary btn-sm">
            Upload CSV file
            <input type="file" accept=".csv,text/csv" onChange={handleFileUpload} hidden />
          </label>
          <span className="muted small">or paste CSV text below (columns: <code>zone_name,cell_name,leader_name,leader_phone</code>)</span>
        </div>

        <textarea
          className="textarea"
          rows={4}
          value={csvText}
          onChange={(e) => { setCsvText(e.target.value); setPreview(null); }}
          placeholder={'zone_name,cell_name,leader_name,leader_phone\nNorth Zone,Grace Cell,Ama Mensah,0244100001'}
        />

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busyImport || !csvText.trim()}
            onClick={() => runPreview(csvText)}
          >
            {busyImport ? 'Checking…' : 'Preview & validate'}
          </button>
          {preview && preview.valid && (
            <button
              type="button"
              className="btn btn-verify btn-sm"
              disabled={busyImport}
              onClick={confirmImport}
            >
              {busyImport ? 'Importing…' : `Confirm import (${preview.summary.valid_count} rows)`}
            </button>
          )}
        </div>

        {preview && (
          <div className="preview-section">
            <div className="preview-summary">
              <span className="badge badge-verified">{preview.summary.valid_count} valid</span>
              {preview.summary.error_count > 0 && (
                <span className="badge badge-rejected">{preview.summary.error_count} error(s)</span>
              )}
              <span className="muted small">
                {preview.summary.new_zones} new zone(s) · {preview.summary.new_cells} new cell(s) · {preview.summary.new_leaders} new leader(s)
              </span>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Zone</th>
                    <th>Cell</th>
                    <th>Leader</th>
                    <th>Phone</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.row_number} className={r.valid ? '' : 'row-error'}>
                      <td>{r.row_number}</td>
                      <td>
                        {r.zone_name || <em className="muted">—</em>}
                        {r.zone_status === 'new' && <span className="mini-tag">new</span>}
                      </td>
                      <td>{r.cell_name || <em className="muted">—</em>}</td>
                      <td>{r.leader_name || <em className="muted">—</em>}</td>
                      <td>{r.leader_phone || <em className="muted">—</em>}</td>
                      <td>
                        {r.valid ? (
                          <span className="badge badge-verified">Ready</span>
                        ) : (
                          <span className="text-danger small">{r.errors.join('; ')}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {importResult && (
          <div className="preview-section">
            <div className="alert warning small">
              <strong>One-time temporary passwords:</strong> Download or copy these now to send to your cell leaders. They will not be shown again once you leave this screen.
            </div>
            <div className="btn-row" style={{ marginBottom: 10 }}>
              <button type="button" className="btn btn-gold btn-sm" onClick={downloadPasswordsCsv}>
                ⬇ Download Temporary Passwords CSV
              </button>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setImportResult(null)}>
                Dismiss
              </button>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Zone</th>
                    <th>Cell</th>
                    <th>Leader</th>
                    <th>Phone</th>
                    <th>Temporary Password</th>
                  </tr>
                </thead>
                <tbody>
                  {importResult.created.map((r) => (
                    <tr key={r.user_id}>
                      <td>{r.zone_name}</td>
                      <td>{r.cell_name}</td>
                      <td>{r.leader_name}</td>
                      <td>{r.leader_phone}</td>
                      <td>
                        <div className="inline-copy">
                          <code>{r.temporary_password}</code>
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => copyPw(r.leader_phone, r.temporary_password)}
                          >
                            {copiedPhone === r.leader_phone ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* ZONES */}
      <div className="card">
        <h2>Zones ({zones.length})</h2>
        <form className="inline-form" onSubmit={createZone}>
          <input
            className="input"
            value={newZoneName}
            onChange={(e) => setNewZoneName(e.target.value)}
            placeholder="New zone name (e.g. East Zone)"
            required
          />
          <button className="btn btn-primary btn-sm" disabled={busyZone}>
            + Add zone
          </button>
        </form>

        {zones.length === 0 && <p className="muted small">No zones yet. Create one above or use Bulk CSV Import.</p>}
        {zones.map((z) => (
          <div key={z.id} className="row">
            {editingZoneId === z.id ? (
              <div className="inline-form" style={{ flex: 1, marginBottom: 0 }}>
                <input
                  className="input"
                  value={editZoneName}
                  onChange={(e) => setEditZoneName(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="btn btn-verify btn-sm"
                  disabled={busyZone}
                  onClick={() => saveZoneRename(z.id)}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setEditingZoneId(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <div>
                  <strong>{z.name}</strong>
                  <div className="muted small">
                    {z.active_cell_count} active cell{z.active_cell_count === 1 ? '' : 's'}
                    {z.cell_count > z.active_cell_count ? ` (${z.cell_count - z.active_cell_count} archived)` : ''}
                  </div>
                </div>
                <div className="row-right">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => { setEditingZoneId(z.id); setEditZoneName(z.name); }}
                  >
                    Rename
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>

      {/* CELLS */}
      <div className="card">
        <h2>Cells ({cells.length})</h2>
        <form className="inline-form" onSubmit={createCell}>
          <input
            className="input"
            value={newCellName}
            onChange={(e) => setNewCellName(e.target.value)}
            placeholder="New cell name (e.g. Victory Cell)"
            required
          />
          <select
            className="select"
            value={newCellZoneId}
            onChange={(e) => setNewCellZoneId(e.target.value)}
            required
          >
            <option value="">Select zone…</option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>{z.name}</option>
            ))}
          </select>
          <button className="btn btn-primary btn-sm" disabled={busyCell || zones.length === 0}>
            + Add cell
          </button>
        </form>

        {cells.length === 0 && <p className="muted small">No cells yet.</p>}
        {cells.map((c) => (
          <div key={c.id} className="row">
            {editingCellId === c.id ? (
              <div className="inline-form" style={{ flex: 1, marginBottom: 0 }}>
                <input
                  className="input"
                  value={editCellName}
                  onChange={(e) => setEditCellName(e.target.value)}
                  required
                />
                <select
                  className="select"
                  value={editCellZoneId}
                  onChange={(e) => setEditCellZoneId(e.target.value)}
                >
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>{z.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-verify btn-sm"
                  disabled={busyCell}
                  onClick={() => saveCellEdit(c.id)}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setEditingCellId(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <div>
                  <strong>{c.name}</strong> · <span className="muted small">{c.zone_name}</span>
                  {!c.is_active && <span className="badge badge-inactive" style={{ marginLeft: 6 }}>archived</span>}
                  <div className="muted small">
                    {c.leader_name
                      ? `Leader: ${c.leader_name} (${c.leader_phone})`
                      : 'No active leader assigned'}
                  </div>
                </div>
                <div className="row-right">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => startEditCell(c)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={c.is_active ? 'btn btn-outline btn-sm' : 'btn btn-verify btn-sm'}
                    disabled={busyCell}
                    onClick={() => toggleCellActive(c)}
                  >
                    {c.is_active ? 'Archive' : 'Reactivate'}
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
