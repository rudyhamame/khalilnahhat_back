'use strict';
// Admin: how much disk space the Echo app uses on this server (the OVH VPS), and how full the disk is.
const fs = require('node:fs');
const path = require('node:path');

const TTL_MS = 10 * 60 * 1000, WALK_LIMIT_MS = 45 * 1000;
let cache = null, inFlight = null;

function directories(env = process.env) {
  const listed = String(env.DISK_USAGE_DIRS || '').split(',').map((item) => item.trim()).filter(Boolean);
  const defaults = [env.MEDIA_STORAGE_DIR || '/app/.runtime/media-store', '/app/.runtime', path.resolve(__dirname, '..'), '/usage/frontend', '/opt/yt-dlp'];
  const unique = [...new Set((listed.length ? listed : defaults).map((item) => path.resolve(item)))].filter((item) => fs.existsSync(item));
  // A folder inside another one is already counted by it.
  return unique.filter((item) => !unique.some((other) => other !== item && item.startsWith(other + path.sep)));
}

// Total size of the files under a folder (symbolic links are not followed). Stops early when it takes too long.
async function sizeOf(root, deadline) {
  let bytes = 0, files = 0, partial = false;
  const stack = [root];
  while (stack.length) {
    if (Date.now() > deadline) { partial = true; break; }
    const folder = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(folder, { withFileTypes: true }); } catch { partial = true; continue; }
    await Promise.all(entries.map(async (entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) { stack.push(full); return; }
      if (!entry.isFile()) return;
      try { const stat = await fs.promises.stat(full); bytes += stat.size; files += 1; } catch { /* file vanished */ }
    }));
  }
  return { bytes, files, partial };
}

async function databaseUsage() {
  const connection = require('mongoose').connection;
  const external = /mongodb\+srv:|mongodb\.net/i.test(process.env.MONGODB_URI || '');
  try {
    if (!connection.db) throw Error('Database unavailable');
    // Aggregate storage metadata only: never read user documents to count them.
    const stats = await connection.db.command({ dbStats: 1, scale: 1, maxTimeMS: 10000 });
    return { bytes: Number(stats.storageSize || 0) + Number(stats.indexSize || 0), dataBytes: Number(stats.dataSize || 0), documents: Number(stats.objects || 0), collections: Number(stats.collections || 0), external, available: true };
  } catch { return { bytes: null, external, available: false }; }
}

async function measure() {
  const deadline = Date.now() + WALK_LIMIT_MS, folders = directories();
  const parts = [];
  for (const folder of folders) parts.push({ name: folder === '/usage/frontend' ? 'Website (UI)' : folder === '/app' ? 'API, uploads and runtime' : path.basename(folder) || folder, path: folder, ...(await sizeOf(folder, deadline)) });
  const root = folders[0] || '/', stats = await fs.promises.statfs(root);
  const totalBytes = Number(stats.blocks) * Number(stats.bsize), freeBytes = Number(stats.bavail) * Number(stats.bsize);
  const usedBytes = totalBytes - Number(stats.bfree) * Number(stats.bsize);
  return {
    filesystem: { totalBytes, usedBytes, freeBytes, percent: totalBytes ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0 },
    app: { bytes: parts.reduce((sum, part) => sum + part.bytes, 0), partial: parts.some((part) => part.partial), directories: parts.map(({ name, path: where, bytes, files, partial }) => ({ name, path: where, bytes, files, partial })) },
    database: await databaseUsage(),
    computedAt: new Date().toISOString(),
  };
}

function registerDiskUsage(app, { requireAdmin }) {
  app.get('/api/admin/disk-usage', requireAdmin, async (req, res) => {
    try {
      const fresh = req.query.refresh === '1';
      if (!fresh && cache && Date.now() - cache.at < TTL_MS) return res.set('Cache-Control', 'no-store').json(cache.value);
      inFlight ||= measure().finally(() => { inFlight = null; });
      const measured = await inFlight;
      const value = { ...measured, quota: require('./storage-quota').view(measured) };
      cache = { at: Date.now(), value };
      return res.set('Cache-Control', 'no-store').json(value);
    } catch (error) {
      return res.status(500).json({ message: 'Disk usage could not be measured.' });
    }
  });
}
module.exports = { registerDiskUsage, directories, sizeOf, databaseUsage, measure };
