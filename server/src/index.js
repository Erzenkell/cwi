import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import cookieParser from 'cookie-parser';

import { query } from './db.js';
import authRoutes from './routes/auth.routes.js';
import entityRoutes from './routes/entities.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
import adminRoutes from './routes/admin.routes.js';
import recordRoutes from './routes/records.routes.js';
import appUsersRoutes from './routes/app-users.routes.js';
import quotesRoutes from './routes/quotes.routes.js';
import auditRoutes from './routes/audit.routes.js';
import invoiceDocumentsRoutes from './routes/invoice-documents.routes.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 4000;
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin not allowed by CORS'));
  },
  credentials: true,
  exposedHeaders: ['Content-Disposition'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

app.use(express.json());
app.use(cookieParser());

app.get('/api/health', async (_, res) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok' });
  } catch (error) {
    res.status(503).json({ status: 'error', message: 'Database unavailable' });
  }
});

app.use('/api/quotes', quotesRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/entities', entityRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/records', recordRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/app-users', appUsersRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/invoice-documents', invoiceDocumentsRoutes);

await query(`
  ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS pair_rates jsonb,
    ADD COLUMN IF NOT EXISTS language_pairs text, ADD COLUMN IF NOT EXISTS word_rate numeric,
    ADD COLUMN IF NOT EXISTS flat_rate numeric;
  ALTER TABLE opportunities ADD COLUMN IF NOT EXISTS subcontractant_total_paid boolean DEFAULT false,
    ADD COLUMN IF NOT EXISTS subcontractant2_total_paid boolean DEFAULT false,
    ADD COLUMN IF NOT EXISTS reader_total_paid boolean DEFAULT false;
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='invoice_opportunities'
        AND column_name='order_number' AND character_maximum_length < 255
    ) THEN
      ALTER TABLE invoice_opportunities ALTER COLUMN order_number TYPE varchar(255);
    END IF;
  END $$;
  ALTER TABLE abstract_invoices ADD COLUMN IF NOT EXISTS crm_lines jsonb,
    ADD COLUMN IF NOT EXISTS crm_vat_number text;
`);
app.listen(PORT, '::', () => {
  console.log(`CRM API running on port ${PORT}`);
});