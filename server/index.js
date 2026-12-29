import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { boot } from './boot.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), distDir = path.join(root, 'dist');
const { app, db } = await boot({ dir: process.env.DATA_DIR || path.join(root, 'data'), distDir: fs.existsSync(distDir) ? distDir : undefined, hosted: false });
const port = Number(process.env.PORT || 3000);
const server = app.listen(port, () => console.log(`Trade Storm is running at http://localhost:${port}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(async () => { await db.close(); process.exit(0); }); server.closeIdleConnections(); });
