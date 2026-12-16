// Paths and limits (docs/PLAN.md S6.2, S9).
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
// WB_DATA and WB_UPLOADS move the writable directories (tests run a server on temporary ones)
const data = process.env.WB_DATA ? resolve(process.env.WB_DATA) : resolve(root, 'data');
const uploads = process.env.WB_UPLOADS ? resolve(process.env.WB_UPLOADS) : resolve(root, 'uploads');

export const config = {
  root,
  dataDir: data,
  photosDir: resolve(data, 'photos'),
  dbFile: resolve(data, 'wb.sqlite3'),
  uploadsDir: uploads,
  tmpDir: resolve(uploads, '.tmp'),
  // Bun.serve rejects larger bodies with 413 before the handler runs
  maxBytes: 40 * 1024 * 1024,
  // an upload (and the cookie that owns it) lives this long after its last upload
  uploadTtlMs: Number(process.env.WB_UPLOAD_TTL_MS) || 7 * 24 * 3600 * 1000,
  // the pixel limit handed to ImageMagick when it decodes an upload
  toolTimeoutMs: 30000,
};

// the image tool (docs/WAND.md): WB_IMGPROC, else `opencv-imgproc`; asked per call so tests can change the env
export const imgprocTool = () => process.env.WB_IMGPROC ?? 'opencv-imgproc';

// the tool of `cutout` only: WB_IMGPROC, else `ort-imgproc` (RMBG through qjs-ort; it implements nothing but the
// background removal) when installed, else `opencv-imgproc`. segment, cutpoly and edgemap always use imgprocTool()
export const cutoutTool = () => process.env.WB_IMGPROC ?? (Bun.which('ort-imgproc') ? 'ort-imgproc' : 'opencv-imgproc');

// the environment the tool runs with: nothing of the server's, only what it needs
export const imgprocEnv = () => ({
  PATH: process.env.PATH,
  LANG: 'C',
  HOME: process.env.HOME ?? '/tmp',
  ...(process.env.WB_MODELS_DIR && { WB_MODELS_DIR: process.env.WB_MODELS_DIR }),
  // the opencv-imgproc that ort-imgproc calls for refine and outlines
  ...(process.env.WB_OPENCV_IMGPROC && { WB_OPENCV_IMGPROC: process.env.WB_OPENCV_IMGPROC }),
  // ort-imgproc: the model behind each quality (WB_QUALITY_FAST|NORMAL|ACCURATE) and cpu or cuda (WB_ORT_PROVIDER)
  ...Object.fromEntries(['WB_QUALITY_FAST', 'WB_QUALITY_NORMAL', 'WB_QUALITY_ACCURATE', 'WB_ORT_PROVIDER'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
});

export const HASH = /^[0-9a-f]{64}$/;

// names under uploads/ that may be served: <hash>.<ext>, <hash>.display.<ext> or
// <hash>.card.jpg (the small preview of an upload card, made when first asked for)
export const UPLOAD_FILE = /^([0-9a-f]{64})(\.display|\.card)?\.(jpg|png|webp|gif|avif|heic|heif|tiff)$/;
