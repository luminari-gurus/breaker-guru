import { access, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

// Loopback-only development server for the built app in dist/. It mirrors
// the static server the browser tests use (same dist-root asset allowlist
// and content types) but reads files from disk per request, so running
// "npm run build" and reloading the page picks up changes without a
// restart. No watch mode and no source maps: the tests observe every
// request, so the dev loop stays within the same asset allowlist they do.
// The tests and CI keep their own in-memory servers and do not use this.

const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' };
const assetPath = /^\/[a-z-]+\.(html|js|css|png)$/;

const defaultPort = 4173;
let port = defaultPort;
if (process.argv[2] !== undefined) {
  port = Number(process.argv[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error('Usage: node serve.mjs [port] (an integer from 1 to 65535)');
    process.exit(1);
  }
}

try {
  await access('dist/index.html');
} catch {
  console.error('dist/ is missing or incomplete. Run "npm run build" first.');
  process.exit(1);
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.writeHead(405).end();
  }
  // Only plain root-level asset names are served, matching the test
  // allowlist; anything else (including traversal attempts) is a 404.
  const path = (req.url ?? '').split('?')[0];
  const asset = path === '/' ? '/index.html' : path;
  const match = assetPath.exec(asset);
  const type = match && types[match[1]];
  if (!type) return res.writeHead(404).end();
  try {
    const data = await readFile('dist' + asset);
    res.setHeader('Content-Type', type);
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Stop that server or choose another port: npm run serve -- <port>`
    : `Could not serve on 127.0.0.1:${port}: ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Serving dist/ at http://127.0.0.1:${port} (loopback only). Press Ctrl+C to stop.`);
});