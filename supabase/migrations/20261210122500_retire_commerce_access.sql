-- The free tips API manages current tips and the caller's historical copies.
-- Keep the rows for existing owners and revoke the obsolete client entry points.
revoke execute on function
  public.angler_market_list(text,bigint), angler_market.list_items(text,bigint),
  public.angler_market_detail(uuid), angler_market.detail(uuid),
  public.angler_market_discover(text,bigint), angler_market.discover(text,bigint),
  public.angler_market_withdraw(uuid), angler_market.withdraw(uuid)
from public, anon, authenticated;
