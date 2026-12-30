import { getUser, supabaseAdmin } from '../_lib/auth.js';
import { plaid, Products, CountryCode, plaidErrorMessage } from '../_lib/plaid.js';

// Vercel's default function timeout is 10s — Plaid linkTokenCreate on a
// cold Lambda can occasionally exceed that. 30s gives us comfortable
// headroom without ever feeling slow to the user.
export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method not allowed' });
  }
  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'unauthorized' });

    // Optional: when reconnecting an expired item, pass its id. We look up
    // the access_token server-side and build a link token in Update Mode so
    // the user can reauthenticate without creating a duplicate item.
    const reconnectItemId = req.body?.reconnect_item_id || null;
    let accessTokenForUpdate = null;
    if (reconnectItemId) {
      const { data: item } = await supabaseAdmin
        .from('plaid_items')
        .select('id, plaid_access_token')
        .eq('id', reconnectItemId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!item) return res.status(404).json({ error: 'item not found' });
      accessTokenForUpdate = item.plaid_access_token;
    }

    const t0 = Date.now();
    const baseParams = {
      user: { client_user_id: user.id },
      client_name: 'Vela',
      country_codes: [CountryCode.Us],
      language: 'en',
    };
    const params = accessTokenForUpdate
      ? { ...baseParams, access_token: accessTokenForUpdate }
      : { ...baseParams, products: [Products.Transactions] };

    const { data } = await plaid.linkTokenCreate(params);
    console.info(
      `[plaid] linkTokenCreate ok in ${Date.now() - t0}ms`,
      accessTokenForUpdate ? '(update mode)' : '(new item)',
    );

    res.status(200).json({ link_token: data.link_token, expiration: data.expiration });
  } catch (err) {
    console.error('[plaid] create-link-token failed', plaidErrorMessage(err));
    res.status(500).json({ error: plaidErrorMessage(err) });
  }
}
