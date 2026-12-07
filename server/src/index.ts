import 'dotenv/config';
import { createExpressApp } from './app.ts';
import { SERVER_CONFIG } from './config/env.ts';

export async function startServer() {
  const app = await createExpressApp();
  app.listen(SERVER_CONFIG.port, '0.0.0.0', () => {
    console.log(`Masseillan Global Digital server running on http://0.0.0.0:${SERVER_CONFIG.port}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer().catch((err) => {
    console.error('Server failed to start:', err);
    process.exit(1);
  });
}
