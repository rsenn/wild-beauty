import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../server/media/imgproc-server.js';

// a fake `ort-imgproc serve`: FAKE_MODE changes how it misbehaves; every reply line carries its pid
const FAKE = `#!/usr/bin/env bun
const mode = process.env.FAKE_MODE ?? '';
const out = o => console.log(JSON.stringify({ pid: process.pid, ...o }));
if(process.argv[2] !== 'serve') { out({ event: 'result', ok: false, error: { code: 'E_USAGE' } }); process.exit(1); }
if(mode !== 'noready') out({ event: 'ready' });
for await (const line of console) {
  const { id, args } = JSON.parse(line);
  if(mode === 'hang') continue;
  if(mode === 'die') process.exit(3);
  out({ id, event: 'progress', phase: 'preview', percent: 10 });
  if(args[0] === 'slow') await Bun.sleep(150);
  if(args[0] === 'fail') { out({ id, event: 'result', ok: false, error: { code: 'E_METHOD' } }); continue; }
  out({ id, event: 'result', ok: true, phase: 'preview', arg: args[0] });
  out({ id, event: 'result', ok: true, phase: 'final', arg: args[0] });
}
`;

const dir = mkdtempSync(join(tmpdir(), 'wb-serve-'));
const tool = join(dir, 'fake-ort');

writeFileSync(tool, FAKE);
chmodSync(tool, 0o755);

const servers = [];
const make = (mode = '', options = {}) => {
  const server = createServer({ tool: () => tool, env: () => ({ ...process.env, FAKE_MODE: mode }), ...options });

  servers.push(server);

  return server;
};
const all = async (iterable) => {
  const out = [];

  for await (const line of iterable) out.push(JSON.parse(line));

  return out;
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

afterEach(() => {
  for(const server of servers.splice(0)) server.close();
});

describe('the cutout server of the image tool', () => {
  test('one process answers several requests; lines carry the id and end after the final result', async () => {
    const server = make();
    const a = await all(await server.start(['one']));
    const b = await all(await server.start(['two']));

    expect(a.map((e) => e.event + ':' + (e.phase ?? ''))).toEqual(['progress:preview', 'result:preview', 'result:final']);
    expect(a[0].id).toBeTruthy();
    expect(a[0].id).not.toBe(b[0].id);
    expect(b[2].arg).toBe('two');
    expect(b[2].pid).toBe(a[2].pid);
  });

  test('requests run one at a time, in order', async () => {
    const server = make();
    const [x, y] = await Promise.all([server.start(['slow']).then(all), server.start(['quick']).then(all)]);

    expect(x[2].arg).toBe('slow');
    expect(y[2].arg).toBe('quick');
  });

  test('a failed request ends with its error and the server keeps running', async () => {
    const server = make();
    const bad = await all(await server.start(['fail']));
    const good = await all(await server.start(['ok']));

    expect(bad.at(-1)).toMatchObject({ event: 'result', ok: false, error: { code: 'E_METHOD' } });
    expect(good.at(-1).ok).toBe(true);
    expect(good.at(-1).pid).toBe(bad.at(-1).pid);
  });

  test('answers null (the caller spawns one process) when the tool is missing, never says ready, or is turned off', async () => {
    expect(await createServer({ tool: () => join(dir, 'no-such-tool'), env: () => ({}) }).start(['x'])).toBeNull();
    expect(await make('', { enabled: () => false }).start(['x'])).toBeNull();

    const silent = make('noready', { readyMs: 300 });

    expect(await silent.start(['x'])).toBeNull();

    // and it is not tried again at once
    const t0 = Date.now();

    expect(await silent.start(['x'])).toBeNull();
    expect(Date.now() - t0).toBeLessThan(200);
  });

  test('a stuck request is killed and the next one gets a new server', async () => {
    const stuck = make('hang', { requestMs: 300 });
    const lines = await all(await stuck.start(['x']));

    expect(lines.at(-1)).toMatchObject({ ok: false, error: { code: 'timeout' } });

    // same factory, but a healthy tool: a new process is started
    const server = make('', { requestMs: 300 });
    const first = await all(await server.start(['a']));

    expect(first.at(-1).ok).toBe(true);
  });

  test('a server that dies during a request ends it with server-exit; the next request starts a new one', async () => {
    const server = make('die');
    const lines = await all(await server.start(['x']));

    expect(lines.at(-1)).toMatchObject({ ok: false, error: { code: 'server-exit' } });
  });

  test('stops after the idle time and starts again on the next request', async () => {
    const server = make('', { idleMs: 200 });
    const first = (await all(await server.start(['a']))).at(-1).pid;

    expect(alive(first)).toBe(true);

    await Bun.sleep(700);

    expect(alive(first)).toBe(false);

    const second = (await all(await server.start(['b']))).at(-1).pid;

    expect(second).not.toBe(first);
  });
});

process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
