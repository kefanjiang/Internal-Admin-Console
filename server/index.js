const path = require('node:path');
const { openDb, resetSchema } = require('./db');
const { seedDemo } = require('./seed');
const { createApp } = require('./app');

const dbPath = path.resolve(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db'));
const port = Number(process.env.PORT || 3000);
const keep = process.argv.includes('--keep-data');

const db = openDb(dbPath);
if (!keep) {
  resetSchema(db);
  seedDemo(db);
  console.log(`Demo data initialized at ${dbPath}`);
}
const app = createApp({ db, dbPath, staticDir: path.join(__dirname, '..', 'web', 'dist') });
app.listen(port, () => {
  console.log(`Certificate admin console: http://localhost:${port}`);
  console.log('Actors: X-Actor: alice@east.test (East) | X-Actor: bob@west.test (West)');
});
