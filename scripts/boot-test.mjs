// Installs the packed plugin next to real Homebridge and drives it over HTTP
// against a simulated Carrier service: npm run test:boot
// Set BOOT_HOMEBRIDGE to test one version, such as BOOT_HOMEBRIDGE=2.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(path.join(tmpdir(), 'carrier-boot-'));
const OLD = 'homebridge-carrier-infinity';
const NEW = 'homebridge-carrier-infinity-plus';
const SECRETS = ['hunter2-secret', 'FAKE-ACCESS', 'FAKE-REFRESH'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = new Set();
let tarball;

before(async () => {
  if (!process.env.BOOT_SKIP_BUILD) {
    await run('npm', ['run', 'build'], { cwd: root });
  }
  const { stdout } = await run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], { cwd: root });
  const packed = JSON.parse(stdout);
  const { filename, files } = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  const extra = files.map((f) => f.path)
    .filter((f) => !/^(dist\/|(package|config\.schema)\.json$|(README|CHANGELOG)\.md$|LICENSE$)/.test(f));
  assert.deepEqual(extra, [], 'the package has files that users do not need');
  tarball = path.join(work, filename);
});
after(() => {
  children.forEach((c) => c.kill('SIGKILL'));
  rmSync(work, { recursive: true, force: true });
});

/** One zone in Celsius, heating: room 20.5, Away setpoint 19.0. */
async function startCloud() {
  const data = JSON.parse(readFileSync(path.join(root, 'testdata/boot-system.json'), 'utf8'));
  const cloud = { online: true, refuseLogin: false, logins: 0, sent: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      if (!cloud.online) {
        return req.socket.destroy();
      }
      const { query = '', variables } = JSON.parse(body);
      const name = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1];
      const token = { token_type: 'Bearer', expires_in: 3600, access_token: SECRETS[1], refresh_token: SECRETS[2], scope: 'x' };
      let reply;
      if (name === 'assistedLogin') {
        cloud.logins++;
        reply = { assistedLogin: cloud.refuseLogin
          ? { success: false, status: 'FAILED', errorMessage: 'refused', data: null }
          : { success: true, status: 'SUCCESS', data: token } };
      } else if (name === 'getUser') {
        reply = data.user;
      } else if (name === 'getInfinitySystems') {
        reply = data.systems;
      } else {
        cloud.sent.push([name, variables.input]);
        reply = { [name]: { etag: 'x' } };
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: reply }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  cloud.url = `http://127.0.0.1:${server.address().port}`;
  cloud.close = () => server.close();
  return cloud;
}

async function freePort() {
  const server = createServer().listen(0);
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return port;
}

for (const version of (process.env.BOOT_HOMEBRIDGE ?? '1,2').split(',')) {
  describe(`Homebridge ${version}`, { concurrency: 3 }, () => {
    const homes = {};
    before(async () => {
      await Promise.all([[NEW, tarball], [OLD, `${OLD}@1.11.4`]].map(async ([name, source]) => {
        homes[name] = path.join(work, `${version}-${name}`);
        mkdirSync(homes[name]);
        writeFileSync(path.join(homes[name], 'package.json'), '{"private":true}');
        await run('npm', ['install', '--no-audit', '--no-fund', `homebridge@${version}`, source], { cwd: homes[name] });
      }));
    });

    let count = 0;
    const storage = () => {
      const dir = path.join(work, `${version}-storage-${++count}`);
      mkdirSync(dir);
      return { dir, id: `0E:00:00:00:00:${count + 10}` };
    };

    async function start(plugin, store, cloud, settings) {
      const port = await freePort();
      const modules = path.join(homes[plugin], 'node_modules');
      const platforms = settings ? [{ platform: 'CarrierInfinity', name: 'Carrier', ...settings }] : [];
      writeFileSync(path.join(store.dir, 'config.json'),
        JSON.stringify({ bridge: { name: 'Boot', username: store.id, port, pin: '031-45-154' }, platforms }));
      const { bin } = JSON.parse(readFileSync(path.join(modules, 'homebridge/package.json'), 'utf8'));
      const child = spawn(process.execPath, [
        '--require', path.join(root, 'scripts/boot-preload.cjs'),
        path.join(modules, 'homebridge', typeof bin === 'string' ? bin : bin.homebridge),
        '-I', '-C', '-T', '-Q', '-U', store.dir, '-P', modules, '--strict-plugin-resolution',
      ], { env: { PATH: process.env.PATH, HOME: store.dir, BOOT_PLUGIN: path.join(modules, plugin), BOOT_CLOUD: cloud.url } });
      children.add(child);
      const app = { log: '', code: undefined };
      child.stdout.on('data', (d) => (app.log += d));
      child.stderr.on('data', (d) => (app.log += d));
      const closed = new Promise((r) => child.once('close', (code) => {
        app.code = code;
        children.delete(child);
        r();
      }));
      app.waitFor = async (text) => {
        for (let i = 0; i < 300 && !app.log.includes(text); i++) {
          assert.equal(app.code, undefined, `Homebridge stopped:\n${app.log}`);
          await sleep(100);
        }
        assert.ok(app.log.includes(text), `No "${text}" in:\n${app.log}`);
      };
      const http = async (method, url, body) => {
        const res = await fetch(`http://127.0.0.1:${port}${url}`, {
          method, body: body && JSON.stringify(body), headers: { authorization: '031-45-154', 'content-type': 'application/json' },
        });
        const text = await res.text();
        return text ? JSON.parse(text) : {};
      };
      app.tile = async () => {
        const { accessories } = await http('GET', '/accessories');
        const accessory = accessories.find((a) => a.services.some((s) => /^(0000004A|4A)\b/.test(s.type)));
        const find = (type) => accessory?.services.flatMap((s) => s.characteristics)
          .find((c) => c.type.split('-')[0].replace(/^0+/, '') === type);
        return accessory && { aid: accessory.aid, room: find('11'), target: find('35') };
      };
      // The original plugin loads a new tile's values only once HomeKit asks.
      app.shows = async (setpoint, ask = false) => {
        let tile;
        for (let i = 0; i < 40; i++) {
          tile = await app.tile();
          if (tile && ask) {
            await http('GET', `/characteristics?id=${tile.aid}.${tile.room.iid},${tile.aid}.${tile.target.iid}`);
          }
          if (tile?.target.value === setpoint && tile.room.value === 20.5) {
            return tile;
          }
          await sleep(250);
        }
        assert.fail(`Expected ${setpoint}, got ${tile?.target.value} (room ${tile?.room.value})\n${app.log}`);
      };
      app.readStatus = async ({ aid, target }) => {
        const reply = await http('GET', `/characteristics?id=${aid}.${target.iid}`);
        return reply.characteristics[0].status ?? 0;
      };
      app.set = async ({ aid, target }, value) => {
        const reply = await http('PUT', '/characteristics', { characteristics: [{ aid, iid: target.iid, value }] });
        return reply.characteristics?.[0].status ?? 0;
      };
      app.stop = async () => {
        child.kill('SIGTERM');
        await closed;
        assert.ok(!app.log.includes('BLOCKED'), 'tried to reach another host');
        assert.doesNotMatch(app.log, /unhandled|uncaught/i);
        for (const secret of SECRETS) {
          assert.ok(!app.log.includes(secret), `${secret} is in the log`);
        }
      };
      await app.waitFor('is running on port');
      return app;
    }
    const tiles = (store) => {
      const dir = path.join(store.dir, 'accessories');
      const file = readdirSync(dir).find((f) => f.startsWith('cachedAccessories') && !f.includes('.bak'));
      return JSON.parse(readFileSync(path.join(dir, file), 'utf8')).map((a) => a.UUID);
    };
    const account = { username: 'me@example.com', password: SECRETS[0], holdBehavior: 'forever' };

    test('replaces the original plugin: same tile, right setpoint, view-only until allowed', async () => {
      const cloud = await startCloud();
      const store = storage();
      let app = await start(OLD, store, cloud, account);
      const before = await app.shows(50, true); // the bug
      await app.stop();
      const saved = tiles(store);

      app = await start(NEW, store, cloud, account);
      let tile = await app.shows(19);
      assert.equal(tile.aid, before.aid);
      assert.notEqual(await app.set(tile, 21), 0);
      await app.waitFor('view-only');
      await sleep(3000);
      await app.stop();
      assert.deepEqual(cloud.sent, []);
      assert.deepEqual(tiles(store), saved);

      app = await start(NEW, store, cloud, { ...account, allowChanges: true });
      tile = await app.shows(19);
      assert.equal(await app.set(tile, 21), 0);
      await app.waitFor('pushing changes complete');
      await app.stop();
      assert.deepEqual(cloud.sent.map(([name, input]) => [name, input.htsp ?? input.hold]),
        [['updateInfinityZoneActivity', '21.0'], ['updateInfinityZoneConfig', 'on']]);
      cloud.close();
    });

    test('starts without settings, and with an empty login', async () => {
      const cloud = await startCloud();
      for (const settings of [undefined, {}]) {
        const app = await start(NEW, storage(), cloud, settings);
        await sleep(1500);
        assert.equal(app.code, undefined, app.log);
        await app.stop();
      }
      assert.equal(cloud.logins, 0);
      cloud.close();
    });

    test('a refused sign-in is tried once and does not stop Homebridge', async () => {
      const cloud = await startCloud();
      cloud.refuseLogin = true;
      const app = await start(NEW, storage(), cloud, account);
      await app.waitFor('Trying again in 60 minutes');
      await sleep(2500);
      assert.equal(app.code, undefined, app.log);
      assert.equal(cloud.logins, 1);
      await app.stop();
      cloud.close();
    });

    test('says No Response when Carrier is down at startup, then connects the same tile', async () => {
      const cloud = await startCloud();
      const store = storage();
      let app = await start(NEW, store, cloud, account);
      await app.shows(19);
      await app.stop();
      const saved = tiles(store);
      cloud.online = false;
      app = await start(NEW, store, cloud, { ...account, allowChanges: true });
      await app.waitFor('Could not refresh access token');
      assert.equal(app.code, undefined, app.log);
      const tile = await app.tile();
      assert.ok(tile);
      // No Response, and a change is not reported as done.
      assert.equal(await app.readStatus(tile), -70402);
      assert.equal(await app.set(tile, 21), -70402);
      assert.deepEqual(cloud.sent, []);

      cloud.online = true;
      await app.waitFor('Discovered system');
      await app.shows(19);
      assert.equal(await app.readStatus(tile), 0);
      assert.equal(await app.set(tile, 21), 0);
      await app.waitFor('pushing changes complete');
      await app.stop();
      assert.deepEqual(tiles(store), saved);
      cloud.close();
    });
  });
}
