// Loaded into the server the tests start, ahead of its own code.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const { syncBuiltinESMExports } = require('node:module');

// Nothing is really opened or shown in Finder: what /usr/bin/open would have been handed is
// written down instead.
const { execFile } = childProcess;
childProcess.execFile = (cmd, args, ...rest) => {
  if (cmd !== '/usr/bin/open') return execFile(cmd, args, ...rest);
  fs.appendFileSync(process.env.DOCKET_TEST_OPENED, `${JSON.stringify(args)}\n`);
  rest.at(-1)(null);
};
syncBuiltinESMExports();

// A test can say which address a request comes from, to stand in for another device.
const { emit } = http.Server.prototype;
http.Server.prototype.emit = function (name, req, ...rest) {
  if (name === 'request') Object.defineProperty(req.socket, 'remoteAddress', { configurable: true, value: req.headers['x-test-from'] || '127.0.0.1' });
  return emit.call(this, name, req, ...rest);
};
