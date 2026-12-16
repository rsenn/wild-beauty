// A long-running `ort-imgproc serve` for the cutout route (docs/EDITOR.md, server cutout). The tool loads RMBG
// once and answers requests one line of JSON at a time on stdin ({id, args}), every reply line comes back on
// stdout with the same `id`; a cold one-shot process costs about 5 s, a warm request 0.6 s. Requests run one at a
// time: a second one waits for the first. A request cannot be cancelled while it runs, so a caller that
// leaves just stops reading. `start` answers null when there is no server (tool missing, no `ready` line in time,
// start failed): the caller then spawns the tool once per request, as before.
import { lines } from './lines.js';
import { log } from '../log.js';

// the last line of a request: a failure, or any result that is not the preview of two phases
const ends = event => event.event === 'result' && (event.ok === false || event.phase !== 'preview');
const failure = code => JSON.stringify({ event: 'result', ok: false, error: { code } });

export function createServer({ tool, env, enabled = () => true, serveArgs = ['serve', '--preload', 'normal'], idleMs = 10 * 60 * 1000, readyMs = 60000, requestMs = 60000, retryMs = 5 * 60 * 1000 }) {
  let current = null;
  let tail = Promise.resolve();
  let idle = null;
  let downUntil = 0;

  function launch() {
    const cmd = tool();

    if(!Bun.which(cmd)) return null;

    let child;

    try {
      child = Bun.spawn([cmd, ...serveArgs], { env: env(), stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', killSignal: 'SIGKILL' });
    } catch(e) {
      log('exec', `-> ${cmd} serve failed to start: ${e.message}`);

      return null;
    }

    log('exec', `${cmd} ${serveArgs.join(' ')} (pid ${child.pid})`);

    const srv = { child, alive: true, handler: null, ready: null };

    srv.ready = new Promise(resolve => {
      const timer = setTimeout(() => {
        log('exec', `-> ${cmd} serve: no ready line in ${readyMs} ms`);
        child.kill();
      }, readyMs);

      (async () => {
        let up = false;

        for await (const line of lines(child.stdout)) {
          let event;

          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }

          if(!up) {
            if(event.event === 'ready') {
              up = true;
              clearTimeout(timer);
              resolve(true);
            }
          } else srv.handler?.(event, line);
        }
      })()
        .catch(() => {})
        .finally(() => {
          srv.alive = false;
          clearTimeout(timer);
          resolve(false);
          srv.handler?.(null);

          if(current === srv) current = null;
        });
    });

    return srv;
  }

  async function ensure() {
    if(Date.now() < downUntil) return null;

    if(!current?.alive) current = launch();

    const srv = current;
    const up = srv && (await srv.ready) && srv.alive;

    if(!up) {
      if(current === srv) current = null;

      downUntil = Date.now() + retryMs;

      return null;
    }

    return srv;
  }

  // stop the server after a quiet period; the next request starts a new one
  function arm() {
    clearTimeout(idle);

    idle = setTimeout(() => {
      const srv = current;

      current = null;

      if(srv?.alive) {
        log('exec', `ort-imgproc serve (pid ${srv.child.pid}) stopped after ${Math.round(idleMs / 1000)} s idle`);
        srv.child.stdin.end();
      }
    }, idleMs);

    idle.unref?.();
  }

  // the lines of one request (as strings, with the `id`), or null when there is no server
  async function start(args) {
    if(!enabled()) return null;

    const before = tail;
    let release;

    tail = new Promise(resolve => (release = resolve));

    await before;
    clearTimeout(idle);

    const srv = await ensure();

    if(!srv) {
      release();
      arm();

      return null;
    }

    const id = crypto.randomUUID();
    const queue = [];
    let wake = null;
    let over = false;
    let timer;

    const push = item => {
      queue.push(item);
      wake?.();
      wake = null;
    };

    const finish = () => {
      if(over) return;

      over = true;
      clearTimeout(timer);
      srv.handler = null;
      release();
      arm();
      push(null);
    };

    srv.handler = (event, line) => {
      if(event === null) {
        push(failure('server-exit'));
        finish();
      } else if(event.id === id) {
        push(line);

        if(ends(event)) finish();
      }
    };

    try {
      srv.child.stdin.write(JSON.stringify({ id, args }) + '\n');
      srv.child.stdin.flush();
    } catch(e) {
      log('exec', `-> ort-imgproc serve: write failed: ${e.message}`);
      srv.handler = null;
      over = true;
      release();
      srv.child.kill();

      return null;
    }

    // a request that never ends: the server is stuck, kill it (the next request starts a new one)
    timer = setTimeout(() => {
      log('exec', `-> ort-imgproc serve: request ${id} took more than ${requestMs} ms, killed`);
      push(failure('timeout'));
      srv.child.kill();
      finish();
    }, requestMs);

    return (async function* () {
      for(;;) {
        while(!queue.length) await new Promise(resolve => (wake = resolve));

        const item = queue.shift();

        if(item === null) return;

        yield item;
      }
    })();
  }

  // stop the server now (tests, shutdown)
  function close() {
    clearTimeout(idle);
    current?.child.kill();
    current = null;
  }

  return { start, close };
}
