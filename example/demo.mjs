#!/usr/bin/env node
// `npm run demo`: builds the made-up workspace, then serves it.
import { makeDemo } from './make-demo.mjs';

const demo = makeDemo();
process.env.DOCKET_CONFIG = demo.config;
console.log(`Demo workspace built in ${demo.out}`);
console.log(`Open http://localhost:${Number(process.env.PORT) || demo.port}`);
await import('../app/server.mjs');
