import React from 'react';

export function OfferingsFilterBar({
  filters,
  onChange,
  onReset,
  onExport,
  exporting = false,
  zones = [],
  cells = [],
  showStatus = true,
  searchPlaceholder = 'Search txn ID, leader, or cell…'
}) {
  const filteredCells = filters.zone_id && filters.zone_id !== 'all'
    ? cells.filter((c) => String(c.zone_id) === String(filters.zone_id))
    : cells;

  const setField = (field, value) => {
    const next = { ...filters, [field]: value };
    if (field === 'zone_id') {
      next.cell_id = 'all';
    }
    onChange(next);
  };

  const hasActiveFilter = Boolean(
    filters.q ||
    (filters.zone_id && filters.zone_id !== 'all') ||
    (filters.cell_id && filters.cell_id !== 'all') ||
    (showStatus && filters.status && filters.status !== 'all') ||
    filters.from ||
    filters.to
  );

  return (
    <div className="filter-bar">
      <div className="filter-grid">
        <input
          className="input filter-search"
          type="search"
          value={filters.q || ''}
          onChange={(e) => setField('q', e.target.value)}
          placeholder={searchPlaceholder}
        />

        <select
          className="select"
          value={filters.zone_id || 'all'}
          onChange={(e) => setField('zone_id', e.target.value)}
          aria-label="Filter by zone"
        >
          <option value="all">All zones</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>{z.name}</option>
          ))}
        </select>

        <select
          className="select"
          value={filters.cell_id || 'all'}
          onChange={(e) => setField('cell_id', e.target.value)}
          aria-label="Filter by cell"
        >
          <option value="all">All cells</option>
          {filteredCells.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}{!c.is_active ? ' (archived)' : ''}
            </option>
          ))}
        </select>

        {showStatus && (
          <select
            className="select"
            value={filters.status || 'all'}
            onChange={(e) => setField('status', e.target.value)}
            aria-label="Filter by status"
          >
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="verified">Verified (unreimbursed)</option>
            <option value="reimbursed">Reimbursed</option>
            <option value="rejected">Rejected</option>
          </select>
        )}

        <label className="date-label">
          <span>From</span>
          <input
            className="input"
            type="date"
            value={filters.from || ''}
            onChange={(e) => setField('from', e.target.value)}
          />
        </label>

        <label className="date-label">
          <span>To</span>
          <input
            className="input"
            type="date"
            value={filters.to || ''}
            onChange={(e) => setField('to', e.target.value)}
          />
        </label>
      </div>

      <div className="filter-actions">
        {hasActiveFilter && (
          <button type="button" className="btn btn-outline btn-sm" onClick={onReset}>
            Clear filters
          </button>
        )}
        {onExport && (
          <button
            type="button"
            className="btn btn-gold btn-sm"
            disabled={exporting}
            onClick={onExport}
          >
            {exporting ? 'Exporting…' : '⬇ Download CSV'}
          </button>
        )}
      </div>
    </div>
  );
}
