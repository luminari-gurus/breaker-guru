import { cp, copyFile } from 'node:fs/promises';

await cp('public', 'dist', { recursive: true });
await copyFile('assets/breaker-guru-logo.png', 'dist/breaker-guru-logo.png');
