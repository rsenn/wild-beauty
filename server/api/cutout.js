// POST /api/cutout: remove the background of a photo (docs/EDITOR.md E127). Runs
// `opencv-imgproc cutout` in two phases and streams NDJSON: `progress` lines of
// the tool, then a `derived` line per phase (the cut stored as a new upload of
// the caller, as a client sees an upload record), then `done`. Closing the
// request kills the tool.
import { mkdirSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { HASH, config, cutoutTool, imgprocEnv } from '../config.js';
import { log, logCommand } from '../log.js';
import { sessionFor } from '../session.js';
import { peer } from '../events.js';
import { keepCookie, storeFile } from './uploads.js';
import { lines } from '../media/lines.js';
import { photoFile } from './segment.js';
import { createServer } from '../media/imgproc-server.js';

// one warm `ort-imgproc serve` for all cutouts, stopped after 10 minutes without one (WB_IMGPROC_SERVE=0 turns it off)
export const cutoutServer = createServer({ tool: cutoutTool, env: imgprocEnv, enabled: () => process.env.WB_IMGPROC_SERVE !== '0', idleMs: Number(process.env.WB_SERVE_IDLE_MS) || 10 * 60 * 1000 });

const MODELS = process.env.WB_MODELS_DIR;
const VIEW_SIZE = 1024;

// the clip of a cut picture is a loose hull: the alpha does the fine cutting, so the outline may lie
// 1% of the long edge outside, with gaps and spurs smoothed away and at most 48 handles per object
const OUTLINE = ['--outline-smooth', '0.004', '--outline-grow', '0.01', '--outline-vertices', '48'];

const fail = (status, code, message) => Response.json({ error: { code, message } }, { status });

// the subjects the tool found, outlines as fractions (0..1) of the output picture, so
// they do not depend on the size of the file that is shown
export function subjects(event) {
  const [w, h] = [event.output?.width, event.output?.height];

  if(!(w > 0 && h > 0) || !Array.isArray(event.outlines)) return {};

  // every object of an outline (the tool lists holes too, a clip over a picture with alpha has no use for them)
  const outlines = event.outlines
    .flatMap(o => (Array.isArray(o?.polygons) && o.polygons.length ? o.polygons.filter(c => !c.hole).map(c => c.polygon) : [o?.polygon]))
    .filter(poly => Array.isArray(poly) && poly.length >= 3 && poly.every(q => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite)))
    .map(poly => poly.map(([x, y]) => [Math.round((x / w) * 1e5) / 1e5, Math.round((y / h) * 1e5) / 1e5]));

  return outlines.length ? { outlines } : {};
}

// the quality a user picks (fast, normal, accurate; normal when none or a bad one): `ort-imgproc` maps it to a model,
// `opencv-imgproc` ignores it (docs/EDITOR.md, server cutout)
const QUALITIES = ['fast', 'normal', 'accurate'];

export const cutoutArgs = ({ file, out, quality = 'normal' }) => {
  const args = ['cutout', '--in', file, '--out', resolve(out, 'cut.png'), '--view-size', String(VIEW_SIZE), '--phases', 'preview,final', '--refine', 'guided', '--subjects', 'all', '--progress', ...OUTLINE];

  args.push('--quality', QUALITIES.includes(quality) ? quality : 'normal');
  if(MODELS) args.push('--models-dir', MODELS);

  return args;
};

export async function cutoutRoute(req) {
  let body;

  try {
    body = await req.json();
  } catch {
    return fail(400, 'bad-json', 'bad request body');
  }

  if(typeof body?.photo !== 'string' || !HASH.test(body.photo)) return fail(400, 'bad-request', 'photo needed');

  const file = photoFile(body.photo);

  if(!file) return fail(404, 'no-photo', 'photo not found');

  const session = sessionFor(req);
  const out = resolve(config.tmpDir, `cutout-${crypto.randomUUID()}`);

  mkdirSync(out, { recursive: true });

  const argv = [cutoutTool(), ...cutoutArgs({ file, out, quality: body.quality })];

  logCommand(argv);

  const args = argv.slice(1);
  const served = await cutoutServer.start(args);
  let proc;

  // no server: one process per request
  if(!served) try {
    proc = Bun.spawn(argv, { env: imgprocEnv(), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', killSignal: 'SIGKILL' });
  } catch(e) {
    rmSync(out, { recursive: true, force: true });
    log('exec', `-> ${argv[0]} failed to start: ${e.message}`);

    return fail(503, 'no-tool', 'background removal is not available');
  }

  // the two passes may be more than the idle timeout apart
  peer.server?.timeout(req, 0);

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = object => {
        if(!closed) controller.enqueue(encoder.encode(JSON.stringify(object) + '\n'));
      };

      try {
        for await (const line of served ?? lines(proc.stdout)) {
          let event;

          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }

          if(event.event === 'progress') send({ event: 'progress', phase: event.phase, percent: event.percent });
          else if(event.event === 'result' && event.ok) {
            const path = event.output?.path && resolve(out, basename(event.output.path));
            const record = path && !closed && (await storeFile(session, path, 'cutout.png', { displayMax: 2048 }).catch(() => null));

            if(record) send({ event: 'derived', phase: event.phase ?? 'final', record, ...subjects(event) });
          } else if(event.event === 'result') send({ event: 'error', code: event.error?.code ?? 'failed' });
        }

        send({ event: 'done' });
      } finally {
        rmSync(out, { recursive: true, force: true });

        if(!closed) controller.close();
      }
    },
    cancel() {
      // a served request runs to its end (it cannot be cancelled): its lines are read and dropped
      closed = true;
      proc?.kill();
    },
  });

  req.signal.addEventListener('abort', () => proc?.kill());

  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'set-cookie': keepCookie(session) } });
}
