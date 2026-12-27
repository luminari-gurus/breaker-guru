import { cp, copyFile } from 'node:fs/promises';

await cp('public', 'dist', { recursive: true });
// Ship the display-sized logo (138px, 3x the 46px header); the 1254px
// original in assets/ stays for documentation only.
await copyFile('assets/breaker-guru-logo-display.png', 'dist/breaker-guru-logo-display.png');
