import { expect, it, vi } from 'vitest';
import { collectPages } from '../src/services/pagedRecords';

it('collects every bounded page rather than truncating records at the server cap', async () => {
  const fetch = vi.fn(async page => ({ items: [page], totalPages: 3 }));
  expect(await collectPages(fetch, () => true)).toEqual([1, 2, 3]);
  expect(fetch).toHaveBeenCalledTimes(3);
});
it('discards an old response and stops requesting pages after the session changes', async () => {
  let current = true;
  const fetch = vi.fn(async () => { current = false; return { items: ['foreign-session'], totalPages: 5 }; });
  await expect(collectPages(fetch, () => current)).rejects.toThrow('Session changed');
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('does not return a partial list when a later page fails', async () => {
  const fetch = vi.fn().mockResolvedValueOnce({ items: [1], totalPages: 2 }).mockRejectedValueOnce(new Error('Unavailable'));
  await expect(collectPages(fetch, () => true)).rejects.toThrow('Unavailable');
});
it('rejects malformed pagination metadata', async () => {
  await expect(collectPages(async () => ({ items: [], totalPages: Infinity }), () => true)).rejects.toThrow('Invalid');
});
