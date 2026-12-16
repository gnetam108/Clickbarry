import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { createOrderHandler, publicKeyHandler, verifyPaymentHandler } from './server/razorpay';

dotenv.config({ override: true });
dotenv.config({ path: '.env.local' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const isProd = process.env.NODE_ENV === 'production';
const PORT = isProd
  ? parseInt(process.env.PORT || '3000', 10)
  : parseInt(
      (process.env.PORT && process.env.PORT !== process.env.NGINX_PORT
        ? process.env.PORT
        : process.env.DEFAULT_APP_PORT) || '3000',
      10
    );

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// CORS allowlist for /api/* when static frontend (e.g. clickbarry.com) calls a separately hosted Express backend
const ALLOWED_API_ORIGINS = new Set([
  'https://clickbarry.com',
  'https://www.clickbarry.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_API_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Razorpay Standard Checkout Backend API
app.get('/api/razorpay-key', publicKeyHandler());
app.post('/api/create-order', createOrderHandler());
app.post('/api/verify-payment', verifyPaymentHandler());

// -----------------------------------------------------------------------------
// MOUNT VITE IN DEV MODE OR SERVE BUILD IN PROD
// -----------------------------------------------------------------------------
async function startServer() {
  let vite: Awaited<ReturnType<typeof import('vite')['createServer']>> | null = null;

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const hmrEnabled = process.env.DISABLE_HMR !== 'true';
    vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrEnabled,
        ws: hmrEnabled ? undefined : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClickBarry Server running on http://0.0.0.0:${PORT}`);
  });

  httpServer.on('error', (err) => {
    console.error('Server listen error:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    httpServer.close();
    if (vite) {
      await vite.close().catch(() => {});
    }
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start ClickBarry server:', err);
  process.exit(1);
});
