import { useState } from 'react';

export function PasswordModal({ title, entries, onClose }) {
  const [copied, setCopied] = useState(false);

  if (!entries || entries.length === 0) return null;

  const copyText =
    entries.length === 1
      ? entries[0].password
      : entries.map((e) => `${e.email},${e.password}`).join('\n');

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card">
        <h2>{title}</h2>
        <div className="alert alert-warning">
          Save these credentials now — passwords will not be shown again.
        </div>

        <div className="stack">
          {entries.map((entry) => (
            <div className="list-item" key={entry.email}>
              <div className="muted">{entry.email}</div>
              <div className="mono">{entry.password}</div>
            </div>
          ))}
        </div>

        <div className="row-wrap">
          <button className="btn btn-primary btn-sm" type="button" onClick={handleCopy}>
            {copied ? 'Copied!' : entries.length === 1 ? 'Copy Password' : 'Copy All (CSV)'}
          </button>
          <button className="btn btn-ghost btn-sm" type="button" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
