// Meeting memory prototype, local server: node server.mjs (port 4350, or PORT).
// Everything else is in app.mjs, which Vercel also uses (api/index.js).
import http from 'node:http';
import handler, { HOSTED, watchModel } from './app.mjs';

const PORT = Number(process.env.PORT || 4350);
http.createServer(handler).listen(PORT, () => {
  console.log(`Meeting memory on http://localhost:${PORT}${HOSTED ? ' (hosted mode: demo state per browser, in a cookie)' : ''}`);
  watchModel();
});
