// `npm start` — serve the production build the way a PaaS expects it:
// bind 0.0.0.0 and honour $PORT. Uses Vite's JS API so it works on Windows
// without shell-specific env expansion.
import { preview } from 'vite';

const port = Number(process.env.PORT) || 3000;

const server = await preview({
  preview: { port, host: '0.0.0.0' },
  logLevel: 'info'
});

server.printUrls();
