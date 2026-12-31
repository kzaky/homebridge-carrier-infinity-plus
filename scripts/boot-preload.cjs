// Loaded into Homebridge by boot-test.mjs. Points the plugin at the simulated
// Carrier service and blocks every other host, so a test never reaches Carrier.
const net = require('node:net');
const path = require('node:path');

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host : args[1];
  if (host && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    console.error(`BLOCKED ${host}`);
    throw new Error(`Blocked connection to ${host}`);
  }
  return connect.apply(this, args);
};

const settings = require(path.join(process.env.BOOT_PLUGIN, 'dist/settings.js'));
settings.INFINITY_GRAPHQL_ENDPOINT = `${process.env.BOOT_CLOUD}/graphql`;
settings.INFINITY_GRAPHQL_NO_AUTH_ENDPOINT = `${process.env.BOOT_CLOUD}/graphql-no-auth`;
settings.INFINITY_OAUTH_TOKEN_ENDPOINT = `${process.env.BOOT_CLOUD}/token`;
