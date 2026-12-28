// Separate CI process, profile, evidence and timeout from the ordinary worker suite.
import assert from 'node:assert/strict';

assert.equal(process.argv.length, 2, 'Run this entry without other worker modes');
process.argv.push('--existing-only');
await import('./verify-workers-electron.mjs');
