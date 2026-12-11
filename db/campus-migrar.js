import {readFileSync} from 'node:fs';
import {createMigrationPool} from './migration-pool.js';
const pool=createMigrationPool();
try { await pool.query(readFileSync(new URL('./identidades-campus.sql',import.meta.url),'utf8')); console.log('Migración Campus completada'); } finally { await pool.end(); }
