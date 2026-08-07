const express = require('express');
const sfmc = require('../lib/sfmc');

const router = express.Router();

let deCache = { data: null, at: 0 };
const CACHE_MS = 5 * 60 * 1000;

router.get('/dataextensions', async (req, res) => {
  try {
    const mid = req.query.mid || undefined;
    if (!mid && deCache.data && Date.now() - deCache.at < CACHE_MS) {
      return res.json({ items: deCache.data, cached: true });
    }
    const items = await sfmc.listDataExtensions(mid);
    if (!mid) deCache = { data: items, at: Date.now() };
    return res.json({ items });
  } catch (err) {
    console.error('[api/dataextensions]', err.message);
    return res.status(500).json({ message: err.message });
  }
});

router.get('/dataextensions/:key/fields', async (req, res) => {
  try {
    const fields = await sfmc.getDataExtensionFields(req.params.key, req.query.mid || undefined);
    return res.json({ fields });
  } catch (err) {
    console.error('[api/fields]', err.message);
    return res.status(500).json({ message: err.message });
  }
});

module.exports = router;
