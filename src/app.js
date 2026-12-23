import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeEnv } from './config/env.js';
import { runMigrations } from './db/migrations.js';
import { runSeed } from './db/seed.js';
import { startRateScheduler } from './services/rateScheduler.js';
import { errorHandler } from './middleware/errorHandler.js';
import { installAsyncErrorForwarding } from './middleware/asyncErrors.js';
import { localHostOnly } from './middleware/localHostOnly.js';
import authRouter from './routes/auth.js';
import categoriesRouter from './routes/categories.js';
import transactionsRouter from './routes/transactions.js';
import dashboardRouter from './routes/dashboard.js';
import dolarRouter from './routes/dolar.js';
import paymentMethodsRouter, { issuersRouter } from './routes/paymentMethods.js';
import budgetPlansRouter from './routes/budgetPlans.js';
import invitationsRouter from './routes/invitations.js';
import incomesRouter from './routes/incomes.js';
import contributionsRouter from './routes/contributions.js';
import allocationsRouter from './routes/allocations.js';
import suggestionsRouter from './routes/suggestions.js';
import despiojeRouter from './routes/despioje.js';
import recurrentesRouter from './routes/recurrentes.js';
import reconciliationRouter from './routes/reconciliation.js';
installAsyncErrorForwarding();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '127.0.0.1';
export function createApp() {
  const app = express();
  app.use(localHostOnly);
  app.use(
    express.json({
      limit: '10mb',
    }),
  );
  app.use('/api/auth', authRouter);
  app.use('/api/categories', categoriesRouter);
  app.use('/api/transactions', transactionsRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/dolar', dolarRouter);
  app.use('/api/payment-methods', paymentMethodsRouter);
  app.use('/api/payment-issuers', issuersRouter);
  app.use('/api/budget-plans', budgetPlansRouter);
  app.use('/api/invitations', invitationsRouter);
  app.use('/api/incomes', incomesRouter);
  app.use('/api/contributions', contributionsRouter);
  app.use('/api/allocations', allocationsRouter);
  app.use('/api/suggestions', suggestionsRouter);
  app.use('/api/despioje', despiojeRouter);
  app.use('/api/recurrentes', recurrentesRouter);
  app.use('/api/reconciliation', reconciliationRouter);
  app.get('/health', (req, res) =>
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      node: process.version,
      env: process.env.NODE_ENV,
    }),
  );
  app.use(express.static(path.join(__dirname, '../public')));
  const NOT_SPA_RE = /^\/api(\/|$)/i;
  app.get('*', (req, res) => {
    if (NOT_SPA_RE.test(req.path))
      return res.status(404).json({
        error: 'Not found',
      });
    res.sendFile(path.join(__dirname, '../public/index.html'));
  });
  app.use(errorHandler);
  return app;
}
export async function startApp() {
  runMigrations();
  const seeded = runSeed().then(() => {
    if (activeEnv() !== 'test') startRateScheduler();
  });
  const app = createApp();
  const listening = new Promise((resolve, reject) => {
    const server = app.listen(PORT, HOST, () => {
      console.log(`✓ Eximio corriendo en http://${HOST}:${PORT}`);
      resolve(server);
    });
    server.once('error', reject);
  });
  await Promise.all([seeded, listening]);
}
