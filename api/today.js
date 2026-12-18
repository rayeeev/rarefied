// Serves the newest stored question pack. No call to Claude happens here.
import { list } from '@vercel/blob';

export default async function handler(req, res) {
  try {
    if (req.query && req.query.meta) {
      // Small status view: which files exist in storage, without sending a whole pack.
      const all = await list({ limit: 1000 });
      if (req.query.meta === 'status') {
        const st = all.blobs.filter((b) => b.pathname.startsWith('status/')).sort((a, b) => (a.pathname < b.pathname ? 1 : -1))[0];
        return res.status(200).send(st ? await (await fetch(st.url, { cache: 'no-store' })).text() : 'no status yet');
      }
      return res.status(200).json({ files: all.blobs.map((b) => [b.pathname, b.size]) });
    }
    const { blobs } = await list({ prefix: 'packs/', limit: 1000 });
    const packs = blobs.filter((b) => b.pathname.length === 21 && b.pathname.endsWith('.json'));
    const newest = packs.sort((a, b) => (a.pathname < b.pathname ? 1 : -1))[0];
    if (!newest) return res.status(404).json({ error: 'no question pack has been generated yet' });
    const r = await fetch(newest.url, { cache: 'no-store' });
    if (!r.ok) throw new Error('blob fetch failed');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=120, stale-while-revalidate=600');
    res.status(200).send(await r.text());
  } catch (e) {
    res.status(503).json({ error: 'question storage is unavailable' });
  }
}
