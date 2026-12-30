import PlaidLinkButton from '../PlaidLinkButton';

// Surface Plaid items whose OAuth login expired. When this banner is
// present, Vela is silently returning stale data — that bank's balances
// and transactions have stopped updating until the user re-authenticates.
// Hidden entirely when nothing needs reauth, so it doesn't nag healthy
// setups.
export default function ReauthBanner({ plaidItems = [], onReconnected }) {
  const expired = plaidItems.filter((i) => i.needs_reauth);
  if (expired.length === 0) return null;

  return (
    <div className="card" style={{ borderColor: 'rgba(235,159,159,0.45)' }}>
      <div className="ctitle" style={{ color: 'var(--red, #eb9f9f)', display: 'flex', alignItems: 'center', gap: 6 }}>
        <span>⚠</span>
        {expired.length === 1 ? 'Reconnect your bank' : `Reconnect ${expired.length} banks`}
      </div>
      <div style={{ fontSize: 12, color: 'var(--t2)', lineHeight: 1.6, marginBottom: 12 }}>
        Your login expired at {expired.length === 1 ? 'this bank' : 'these banks'}, so Vela can't see new
        balances or transactions until you sign in again. Takes about 15 seconds.
      </div>
      {expired.map((item) => (
        <div
          key={item.id}
          style={{
            display: 'flex', alignItems: 'center', gap: 10,
            padding: '10px 0', borderTop: '1px solid var(--b1)',
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, color: 'var(--t1)', fontWeight: 500 }}>
              {item.institution_name || 'Unknown bank'}
            </div>
            {item.reauth_detected_at && (
              <div style={{ fontSize: 9, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--t3)', marginTop: 2 }}>
                Stopped updating {timeAgo(item.reauth_detected_at)}
              </div>
            )}
          </div>
          <div style={{ flexShrink: 0, minWidth: 110 }}>
            <PlaidLinkButton
              reconnectItemId={item.id}
              variant="secondary"
              label="Reconnect →"
              onConnected={() => onReconnected?.(item.id)}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function timeAgo(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  const diffMs = Date.now() - t;
  const mins = Math.round(diffMs / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}
