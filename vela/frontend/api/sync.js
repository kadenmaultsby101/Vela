import { getUser, supabaseAdmin } from './_lib/auth.js';
import {
  plaid,
  plaidErrorMessage,
  isoDateOffset,
  upsertAccountsFromPlaid,
  fetchAllTransactions,
  upsertTransactionsFromPlaid,
} from './_lib/plaid.js';
import { CountryCode } from 'plaid';

export const config = { maxDuration: 60 };

// Plaid error codes that mean "the user has to re-authenticate at their
// bank" — ITEM_LOGIN_REQUIRED is the standard OAuth-expired code (hits
// every 90–180 days for Chase/Amex/Capital One/Robinhood). The others
// cover credential-revoke and MFA-timeout scenarios. When any of these
// come back we mark the plaid_items row so the UI can show a reconnect
// banner, instead of silently returning stale data.
const REAUTH_ERROR_CODES = new Set([
  'ITEM_LOGIN_REQUIRED',
  'INVALID_CREDENTIALS',
  'INSUFFICIENT_CREDENTIALS',
  'INVALID_MFA',
  'ACCESS_NOT_GRANTED',
  'PENDING_DISCONNECT',
]);

function errorCode(err) {
  return err?.response?.data?.error_code || null;
}

// Self-heal: if an item is missing branding (logo/color) — either because it
// was created before migration 04, or because institutionsGetById was rate-
// limited during exchange — fetch it now and patch the row. Best-effort,
// silent on failure.
async function backfillBranding(item) {
  if (!item.institution_id) return;
  if (item.institution_logo && item.institution_color) return;
  try {
    const { data } = await plaid.institutionsGetById({
      institution_id: item.institution_id,
      country_codes: [CountryCode.Us],
      options: { include_optional_metadata: true },
    });
    const patch = {};
    if (!item.institution_logo && data?.institution?.logo) {
      patch.institution_logo = data.institution.logo;
    }
    if (!item.institution_color && data?.institution?.primary_color) {
      patch.institution_color = data.institution.primary_color;
    }
    if (Object.keys(patch).length > 0) {
      await supabaseAdmin.from('plaid_items').update(patch).eq('id', item.id);
      console.info(`[plaid] backfilled branding for ${item.institution_name}`, Object.keys(patch));
    }
  } catch (e) {
    console.warn('[plaid] branding backfill failed:', plaidErrorMessage(e));
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method not allowed' });
  }
  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'unauthorized' });

    const { data: items, error: itemsErr } = await supabaseAdmin
      .from('plaid_items')
      .select('id, plaid_access_token, institution_name, institution_id, institution_logo, institution_color')
      .eq('user_id', user.id);
    if (itemsErr) throw itemsErr;

    if (!items || items.length === 0) {
      return res.status(200).json({ success: true, new_transactions: 0, items: 0 });
    }

    // 90-day rolling window. Idempotent upsert by plaid_transaction_id
    // makes re-fetching cheap; the wider window catches late-posted
    // credit card transactions (1-3 day post-swipe lag is common) and
    // back-fills if Plaid's initial pull hadn't finished at link time.
    const start = isoDateOffset(-90);
    const end = isoDateOffset(0);
    let newTxns = 0;
    let branded = 0;
    const pending = [];
    const needsReauth = []; // institution names whose OAuth expired

    for (const item of items) {
      let itemFatalError = null;
      let itemSuccess = false;
      try {
        await backfillBranding(item);
        if (item.institution_logo || item.institution_color) branded += 1;

        // Try accountsBalanceGet first — it forces a real-time balance pull
        // from the institution (needed for fintechs like Robinhood where
        // Plaid's cached balances lag 12–24h). Fall back to accountsGet if
        // the balance product isn't enabled for this item, so sync never
        // fully breaks over one flaky account.
        let acc;
        try {
          const r = await plaid.accountsBalanceGet({ access_token: item.plaid_access_token });
          acc = r.data;
          console.info(
            `[plaid] sync: ${item.institution_name} returned ${acc.accounts.length} accounts (fresh)`,
            acc.accounts.map((a) => ({
              n: a.name, m: a.mask, bal: a.balances?.current, upd: a.balances?.last_updated_datetime,
            })),
          );
        } catch (balErr) {
          // Re-throw auth errors so the outer catch records needs_reauth;
          // a balance call is the fastest signal that OAuth has expired.
          if (REAUTH_ERROR_CODES.has(errorCode(balErr))) throw balErr;
          console.warn(
            `[plaid] accountsBalanceGet failed for ${item.institution_name}, falling back to accountsGet:`,
            plaidErrorMessage(balErr),
          );
          const r = await plaid.accountsGet({ access_token: item.plaid_access_token });
          acc = r.data;
          console.info(`[plaid] sync: ${item.institution_name} returned ${acc.accounts.length} accounts (cached fallback)`);
        }
        await upsertAccountsFromPlaid(supabaseAdmin, user.id, item.id, acc.accounts);

        try {
          const txns = await fetchAllTransactions(item.plaid_access_token, start, end);
          newTxns += await upsertTransactionsFromPlaid(supabaseAdmin, user.id, txns);
        } catch (txErr) {
          const code = errorCode(txErr);
          if (code === 'PRODUCT_NOT_READY' || code === 'TRANSACTIONS_LIMIT') {
            // Plaid's initial pull for this item is still warming up. Common
            // for credit cards in the first 30 min after link.
            pending.push(item.institution_name);
            console.info(`[plaid] sync: ${item.institution_name} txns not ready yet (${code})`);
          } else {
            throw txErr;
          }
        }
        itemSuccess = true;
      } catch (itemErr) {
        itemFatalError = itemErr;
        const code = errorCode(itemErr);
        const msg = plaidErrorMessage(itemErr);
        console.warn(
          `[plaid] sync failed for item ${item.id} (${item.institution_name}) code=${code}`,
          msg,
        );
        if (REAUTH_ERROR_CODES.has(code)) {
          needsReauth.push({
            plaid_item_id: item.id,
            institution_name: item.institution_name,
            code,
          });
        }
      }

      // Record outcome on the item so the UI can show re-auth banners etc.
      const patch = { last_sync_at: new Date().toISOString() };
      if (itemSuccess) {
        patch.needs_reauth = false;
        patch.reauth_detected_at = null;
        patch.last_sync_error = null;
      } else if (itemFatalError && REAUTH_ERROR_CODES.has(errorCode(itemFatalError))) {
        patch.needs_reauth = true;
        patch.reauth_detected_at = new Date().toISOString();
        patch.last_sync_error = `${errorCode(itemFatalError)}: ${plaidErrorMessage(itemFatalError)}`;
      } else if (itemFatalError) {
        patch.last_sync_error = plaidErrorMessage(itemFatalError);
      }
      try {
        await supabaseAdmin.from('plaid_items').update(patch).eq('id', item.id);
      } catch (writeErr) {
        console.warn('[plaid] failed to patch plaid_items row', writeErr?.message);
      }
    }

    res.status(200).json({
      success: true,
      new_transactions: newTxns,
      items: items.length,
      branded,
      pending,
      needs_reauth: needsReauth,
    });
  } catch (err) {
    console.error('[plaid] sync failed', plaidErrorMessage(err));
    res.status(500).json({ error: plaidErrorMessage(err) });
  }
}
