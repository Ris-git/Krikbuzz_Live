import fs from 'node:fs/promises';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz' });
try {
  await pool.query(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  console.log('Krikbuzz database schema is ready.');
} finally { await pool.end(); }
