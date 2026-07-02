// server.js
const express = require('express');
const cors    = require('cors');
const path    = require('path');
require('dotenv').config();

// Boot DB connection + claims schema fix (nullable lost_id/found_id for product-page claims)
const { getPool } = require('./db');
const { ensureClaimsSchema } = require('./lib/claimsDb');
getPool()
  .then((pool) => ensureClaimsSchema(pool))
  .then(() => console.log('Claims schema ready'))
  .catch((err) => console.error('DB startup failed:', err.message));

const authRoutes    = require('./routes/auth');
const userRoutes    = require('./routes/user');
const itemsRoutes   = require('./routes/items');
const adminRoutes   = require('./routes/admin');
const contactRoutes = require('./routes/contact');
const matchesRoutes = require('./routes/matches');
const app  = express();
const PORT = process.env.PORT || 5000;

// ── Middleware ───────────────────────────────────────────────────
app.use(cors({ origin: 'http://localhost:3000' }));
app.use(express.json());

// ── Serve uploaded images as static files ────────────────────────
// Access via: http://localhost:5000/uploads/filename.jpg
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

    // ── Routes ───────────────────────────────────────────────────────
app.use('/api/auth',    authRoutes);
app.use('/api/user',    userRoutes);
app.use('/api/items',   itemsRoutes);
app.use('/api/admin',   adminRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/matches', matchesRoutes);
// ── Health check ─────────────────────────────────────────────────
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));