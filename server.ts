import 'dotenv/config';
import { startServer } from './server/src/index.ts';

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
