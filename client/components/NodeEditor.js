import { accountChanged, keptUntil, openAccount, useAccount } from '../account.js';
import { useEffect, useRef, useState } from '../../vendor/hooks.js';
import { html } from '../html.js';
import { useI18n } from '../i18n.js';
import { UPLOAD_MIME } from '../files.js';
import { LIMITS, allIds, countPhotos, emptyNode, findStep, photoLimit, photoSteps, unique } from '../editor/core/model.js';
import { apply } from '../editor/core/commands.js';
import { createGesture } from '../editor/input/gesture.js';
import { aboutPoint } from '../editor/input/gestures.js';
import { alignShifts, extentOf } from '../editor/geometry/align.js';
import { orderCommands } from '../editor/view/ordering.js';
import { apply as applyMatrix, invert, multiply } from '../editor/geometry/matrix.js';
import { ADD_EVENT, SAVED_EVENT, takePending } from '../editor/core/pending.js';
import { QuickAdd } from './QuickAdd.js';
import { deleteNode, errorKey, loadNode, saveLarge, saveNode } from '../editor/io/save.js';
import { createLock } from '../editor/io/lock.js';
import * as history from '../editor/core/history.js';
import { DRAFT_DEBOUNCE, DRAFT_INTERVAL, browserStorage, clearDraft, isDirty, loadDraft, pruneDrafts, saveDraft } from '../editor/core/draft.js';
import { clearResume, pendingResume, saveResume, scrollWhenReady } from '../editor/core/resume.js';
import { anyMatrixOf, centreOf, hitTest, matrixOf, outlineOf, selectableIds } from '../editor/input/hit.js';
import { breakVertex, drag as dragVertices, dragMany, geometry, hitVertex, insideRect, joinVertex, removeVertices, verticesOf } from '../editor/tools/shape/vertexedit.js';
import { emptyDraft, preview, press, pull, shapeStep, undoVertex } from '../editor/tools/shape/shapetool.js';
import { cascade, photosOnPage } from '../editor/view/cascade.js';
import { documentLarge, documentThumb, exportImage, sceneCanvas, stepImage } from '../editor/io/export.js';
import { boxOfCached, setContext, setHolding, track, trackCommand } from '../events.js';
import { TextEdit } from './TextEdit.js';
import { measureText } from '../editor/geometry/measure.js';
import { LIMITS as TEXT_LIMITS, boxHeight, layout } from '../editor/core/text.js';
import { rasteriseSvg, svgFor, classify, copyPayload, pasteSteps, fromEvent, htmlFor, plainFor, readClipboard, writeClipboard } from '../editor/io/clipboard.js';
import { sendFile } from '../upload.js';
import { uploadPayload } from '../files.js';
import { sortFiles } from '../editor/io/quickadd.js';
import { scenePalette } from '../editor/view/scenepalette.js';
import { GalleryPane } from './GalleryPane.js';
import { useBoot } from '../boot.js';
import { eventUnits } from '../editor/geometry/stage.js';
import { fetchImage } from '../editor/io/preload.js';
import { visibleBox, visibleOutlines } from '../editor/tools/cutout/alpha.js';
import { contentBox, loadAlpha } from '../editor/tools/cutout/alphamap.js';
import { clampedImagePoint, defaultPick, imagePoint, readLines, regionOf, resultPolygon, runStale, selectionPath } from '../editor/tools/wand/wand.js';
import { canRebase, createQueue, refineBlocked } from '../editor/tools/wand/refine.js';
import { LASSO_SIZE, costFromEdgeMap, createWire, edgeMapUsable, edgeCost, lassoPath, outlineOfSegments, snap, workSize } from '../editor/tools/lasso/lasso.js';
import { clipFromStroke } from '../editor/tools/clip/clipstroke.js';
import { contains } from '../editor/geometry/polygon.js';
import { handlePoints, hitHandle, nudge, rotateDrag, scaleDrag } from '../editor/input/handles.js';
import { outlinesToStage, photoPolygon } from '../editor/tools/clip/clipping.js';
import { oneEuroPoint, resample, strokePath, strokeWidths } from '../editor/geometry/pen.js';
import { blocked } from '../editor/tools/cutout/job.js';
import { readQuality, serverQuality, writeQuality } from '../editor/tools/cutout/quality.js';
import { photoSteps as allPhotoSteps, renderNode, renderPhoto, slideOf, slideView } from '../editor/view/render.js';
import { clipPolygonsOf, crossedOutline, cutOutlines, insertOnEdge, nearestVertex, outlineCount } from '../editor/tools/clip/multiclip.js';
import { orderFor, shortcutFor, transformFor } from '../editor/input/shortcuts.js';
import { CURSOR_START, cycleId, inEditor, moveCursor } from '../editor/input/keyboard.js';
import { DEFAULT_TOOL, SLOTS, TOOLS, inField, slotOf, toolForKey } from '../editor/input/toolTable.js';
import { ToolSlot } from './ToolSlot.js';
import { SMALL, loupeEnabled, loupeShows, readPref, toggled, writePref } from '../editor/input/loupe.js';
import { editorStore } from '../editor/core/useEditor.js';
import { acuteCorner } from '../editor/core/walls.js';
import { STEP, alcove, canClose, corridorOf, corridorStep, roomsOf, snapVertex, wallOf } from '../editor/tools/shape/roomaid.js';
import { insertVertex, nearest as nearestOnPath } from '../editor/geometry/shapes.js';
import { NEW } from '../editor/core/store.js';
import { swatches, usedColours } from '../editor/view/swatches.js';
import { ContextBar } from './ContextBar.js';
import { MultiBar } from './MultiBar.js';
import { PlaceChip } from './PlaceChip.js';
import { Filmstrip } from './Filmstrip.js';
import { clampK, durationOf, positionAt } from '../editor/view/playback.js';
import { ModeSwitch } from './ModeSwitch.js';
import { PageStrip } from './PageStrip.js';
import { Palette } from './Palette.js';
import { Scrubber } from './Scrubber.js';
import { SlideStrip } from './SlideStrip.js';
import { Properties } from './Properties.js';
import { Popover } from './Popover.js';
import { Stage } from './Stage.js';

// Editor frame (docs/EDITOR.md S2.2): title row, tool column, square stage, action
// column, context bar and page strip. Everything that changes the node is a
// command through `dispatch`, so there is one history (undo, redo, keys) and
// one place that knows what is dirty. The page strip and the node-level
// actions stay inert until their tasks.
const ACTIONS = ['undo', 'redo', 'page', 'delete', 'save'];
// the keys the help popover lists (docs/EDITOR.md E73), each with `editor.keys.<name>`
// why a command that changed nothing was a wall refusal, or null: { key, params }
function wallRefusal(snap, command) {
  const step = findStep(snap.doc, command.id)?.step;

  if(step?.op !== 'shape') return null;

  if(command.type === 'setWall' && command.wall !== null) {
    if(snap.kind !== 'gallery') return { key: 'editor.wall.gallery' };

    const parsed = verticesOf(step);
    const acute = parsed && acuteCorner(parsed.vertices, step.closed);

    return acute ? { key: 'editor.wall.acute', params: { angle: Math.round(acute.angle) } } : null;
  }

  if(!step.wall) return null;

  const vertices = command.type === 'setVertices' ? command.vertices : command.type === 'updateShape' && typeof command.changes?.closed === 'boolean' ? verticesOf(step)?.vertices : null;
  const acute = vertices && acuteCorner(vertices, command.type === 'updateShape' ? command.changes.closed : step.closed);

  return acute ? { key: 'editor.wall.acute', params: { angle: Math.round(acute.angle) } } : null;
}

const KEYS = ['V P S C U T', 'W L B', 'PageDown PageUp', 'Escape', 'Arrows', '+ -', ', .', '[ ]', 'Delete', '\\', 'Space', 'Enter', 'Backspace', 'W', 'I', 'Ctrl+Z Ctrl+Y', 'Ctrl+S'];
const SPACING = 4;
const VERTEX_PX = 14; // how near a click picks a vertex or handle
const CLOSE_PX = 14; // how near the first vertex a click closes the shape
const HANDLE_PX = 10; // a selection handle's side on screen (a pointer you can use for fine work)
const HANDLE_PX_TOUCH = 32; // the same on a touch screen (E113)
const WAND_MAX_COVER = 0.6; // a wand mask over this share of the photo is taken for the background
const CUT_REACH_PX = 28; // how near the border a clip stroke may end and still be taken to it
const TAP_PX = 12; // how far from a thin line still counts as a tap on it
const SLOP_PX = 6; // a pointer must travel this far before a gesture moves the step
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 24;
const round = (v, k) => Math.round(v * k) / k;

// what the editor needs to draw an upload: where it is and how big
// the share of the busy ring the server's work takes; the rest is loading the new image
const SERVER_SHARE = 0.8;
const photoInfo = p => ({ href: `/files/uploads/${p.display}`, width: p.width, height: p.height, padding: p.padding, pos: p.pos ?? undefined, palette: Array.isArray(p.palette) ? p.palette.filter(c => /^#[0-9a-f]{6}$/i.test(c?.hex)).slice(0, 8) : [] });
const isPayload = p => p && /^[0-9a-f]{64}$/.test(p.hash) && typeof p.display === 'string' && p.width > 0 && p.height > 0;

// the keyboard cursor of the shape tool (E73): a cross, Space places a corner there
const KeyCursor = ({ at, scale }) => {
  const r = (HANDLE_PX * 1.6) / scale;

  return html`<g class="wb-editor-keycursor" aria-hidden="true">
    <line class="wb-editor-outline" x1=${at[0] - r} y1=${at[1]} x2=${at[0] + r} y2=${at[1]} />
    <line class="wb-editor-outline" x1=${at[0]} y1=${at[1] - r} x2=${at[0]} y2=${at[1] + r} />
  </g>`;
};

// the shape the clip tool would use, chosen with PageDown / PageUp
// the stroke being drawn with the clip tool
const ClipLine = ({ points }) => html`<polyline class="wb-editor-outline" stroke-dasharray="6 4" points=${points.map(p => p.join(',')).join(' ')} />`;

// a ring where the server is working (magic wand, background removal): the arc
// follows the tool's percent, which is written in the middle; a ring that spins
// while there is none
const Busy = ({ at, scale }) => {
  const r = 24 / scale;
  const known = Number.isFinite(at.percent);

  return html`<g class="wb-busy" transform=${`translate(${at.x} ${at.y})`} pointer-events="none">
    <circle class="wb-busy-track" r=${r} />
    <circle class=${'wb-busy-arc' + (known ? '' : ' wb-busy-spin')} r=${r} pathLength="100" stroke-dasharray=${known ? `${Math.max(2, at.percent)} 100` : '25 100'} transform="rotate(-90)" />
    ${known && html`<text class="wb-busy-text" font-size=${13 / scale} text-anchor="middle" dominant-baseline="central">${Math.round(at.percent)}%</text>`}
    ${at.label && html`<text class="wb-busy-label" y=${r + 16 / scale} font-size=${12 / scale} text-anchor="middle">${at.label}</text>`}
  </g>`;
};

// the wand's selection (docs/WAND.md A3): the chosen candidate tinted, its outline in black and white
// with the dashes running (still when the user asked for less motion), the taps as + (add) and
// - (exclude) markers. The area is clipped to the photo's visible window (`corners`): the model
// sees the whole image, and what lies beyond the crop must not be drawn over the neighbours.
// Sizes are in screen pixels
const stillMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const WandSelection = ({ path, live, taps, corners, scale }) => {
  const d = 6 / scale;
  const k = 5 / scale;

  return html`<g class="wb-wand" pointer-events="none">
    ${corners && html`<clipPath id="wb-wand-window"><polygon points=${corners.map(p => p.join(',')).join(' ')} /></clipPath>`}
    ${path && html`<g clip-path=${corners ? 'url(#wb-wand-window)' : undefined}><path class="wb-wand-area" d=${path} fill-rule="evenodd" />
    <path class="wb-wand-edge" d=${path} stroke-width=${1.5 / scale} />
    <path class="wb-wand-ants" d=${path} stroke-width=${1.5 / scale} stroke-dasharray=${`${d} ${d}`}>${!stillMotion() && html`<animate attributeName="stroke-dashoffset" from="0" to=${-2 * d} dur="0.8s" repeatCount="indefinite" />`}</path></g>`}
    ${live && html`<g clip-path=${corners ? 'url(#wb-wand-window)' : undefined}><path class="wb-wand-edge" d=${live} stroke-width=${1.5 / scale} /><path class="wb-wand-ants" d=${live} stroke-width=${1.5 / scale} stroke-dasharray=${`${d} ${d}`} /></g>`}
    ${(taps ?? []).map(({ at, label }, i) => label >= 2 ? html`<g key=${i} class=${'wb-wand-anchor' + (label === 3 ? ' wb-wand-first' : '')} transform=${`translate(${at[0]} ${at[1]})`}><circle r=${(label === 3 ? 7 : 4) / scale} stroke-width=${2 / scale} /></g>` : html`<g key=${i} class=${'wb-wand-tap ' + (label ? 'wb-wand-add' : 'wb-wand-sub')} transform=${`translate(${at[0]} ${at[1]})`}><circle r=${9 / scale} stroke-width=${2 / scale} /><path d=${label ? `M${-k} 0H${k}M0 ${-k}V${k}` : `M${-k} 0H${k}`} stroke-width=${2 / scale} /></g>`)}
  </g>`;
};

// the clip tool on a clipped photo (E115, E116): the clipped-away part ghosted at
// a quarter strength with a thin outline of the whole photo, and a handle on
// every vertex of the clip outline
// clip outlines are coloured by nesting depth (how many other outlines contain
// them) round the hue wheel, so they differ from the blue selection box
// the outline a cut stroke would split (`lit`) is brighter
const depthColour = (polys, i, lit) => {
  const depth = polys.filter((other, j) => j !== i && contains(other, polys[i][0])).length;

  return `hsl(${(330 + depth * 70) % 360} ${lit ? 100 : 85}% ${lit ? 70 : 45}%)`;
};

const ClipGhost = ({ step, m, info, geo, scale, px, lit = -1 }) => {
  const side = px / scale;
  const corners = m ? [[0, 0], [1000, 0], [1000, 1000], [0, 1000]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]) : null;

  return html`<g class="wb-clip-ghost" pointer-events="none">
    ${info && m && renderPhoto({ ...step, m, clip: undefined, opacity: 0.25, blend: 'normal' }, info)}
    ${corners && html`<polygon class="wb-editor-outline" points=${corners.map(p => p.join(',')).join(' ')} />`}
    ${geo.polys.map((poly, i) => {
      const colour = depthColour(geo.polys, i, i === lit);

      return html`<polygon class="wb-editor-outline" style=${`stroke:${colour}`} points=${poly.map(p => p.join(',')).join(' ')} />${poly.map(([x, y]) => html`<rect class="wb-editor-handle" style=${`stroke:${colour}`} x=${x - side / 2} y=${y - side / 2} width=${side} height=${side} />`)}`;
    })}
  </g>`;
};

// the select tool on a clipped photo: the clipped-away part ghosted at a quarter
// strength, no handles (the clip tool has those)
const ClippedAway = ({ step, m, info }) => (info && m ? html`<g class="wb-clip-ghost" pointer-events="none">${renderPhoto({ ...step, m, clip: undefined, opacity: 0.25, blend: 'normal' }, info)}</g>` : null);

const Candidate = ({ outline }) => (outline ? html`<polygon class="wb-editor-outline wb-editor-candidate" points=${outline.map(p => p.join(',')).join(' ')} />` : null);

// focus a dialog's first button when it appears (a stable function: once)
const focusIt = el => el && el.focus();

// the vertices and bezier handles of the selected shape (E61)
const VertexEdit = ({ geo, sel, scale }) => {
  const side = HANDLE_PX / scale;

  return html`<g class="wb-editor-vertices">
    ${geo.flatMap(g => [g.hin && [g.p, g.hin], g.hout && [g.p, g.hout]].filter(Boolean)).map(([a, b]) => html`<line class="wb-editor-outline" x1=${a[0]} y1=${a[1]} x2=${b[0]} y2=${b[1]} /><circle class="wb-editor-handle" cx=${b[0]} cy=${b[1]} r=${side / 2} />`)}
    ${geo.map(g => html`<rect class=${'wb-editor-handle' + (sel.includes(g.i) ? ' wb-editor-handle-selected' : '')} x=${g.p[0] - side / 2} y=${g.p[1] - side / 2} width=${side} height=${side} />`)}
  </g>`;
};

// the grid of the room aid: one line per step (the room a hung work takes)
const AidGrid = ({ scale }) => {
  const lines = [];

  for(let at = 0; at <= 1000; at += STEP) lines.push(`M${at} 0V1000M0 ${at}H1000`);

  return html`<path class="wb-editor-aidgrid" d=${lines.join('')} fill="none" stroke="#ffffff" stroke-opacity="0.28" stroke-width=${1 / scale} pointer-events="none" />`;
};

// the shape being drawn: its path so far, its vertices and bezier handles
const ShapeDraft = ({ draft, color, width, scale }) => {
  const { path, handles, points } = preview(draft);
  const side = HANDLE_PX / scale;

  return html`<g class="wb-editor-shape-draft">
    ${path && html`<path d=${path} fill="none" stroke=${color} stroke-width=${width} stroke-linecap="round" />`}
    ${handles.map(([x, y, hx, hy]) => html`<line class="wb-editor-outline" x1=${x} y1=${y} x2=${hx} y2=${hy} /><circle class="wb-editor-handle" cx=${hx} cy=${hy} r=${side / 2} />`)}
    ${points.map(([x, y], i) => html`<rect class=${'wb-editor-handle' + (i === 0 ? ' wb-editor-handle-first' : '')} x=${x - side / 2} y=${y - side / 2} width=${side} height=${side} />`)}
  </g>`;
};

// the theme's own colours, the palette of a node without photos
const themeColours = () => {
  try {
    const style = getComputedStyle(document.documentElement);

    return ['accent', 'ink', 'select', 'danger'].map(name => style.getPropertyValue('--wb-' + name).trim()).filter(c => /^#[0-9a-f]{6}$/i.test(c));
  } catch {
    return [];
  }
};

// where the handles of an outline are, for a handle `px` wide on screen
const handleSet = (outline, scale, px) => ({ ...handlePoints(outline, { inset: px / 2 / scale, gap: (px * 1.8) / scale }), outline });

// the fields of a step that only hold a colour: the palette ignores their changes
const COLOUR_KEYS = new Set(['color', 'fill', 'stroke', 'bg', 'outline']);

// the steps of `ids` that move by themselves: a shape that clips a photo of the group moves with that
// photo (the move of the photo carries its clip), so it must not be moved twice
// is point p inside the convex quadrilateral q (any winding)?
const insideQuad = (p, q) => {
  const sides = q.map((a, i) => {
    const b = q[(i + 1) % q.length];

    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  });

  return sides.every(v => v >= 0) || sides.every(v => v <= 0);
};

const moversOf = (doc, ids) => {
  const clips = new Set(ids.map(id => findStep(doc, id)?.step).filter(s => s?.op === 'photo' && s.clip !== undefined).map(s => s.clip));

  return ids.filter(id => !clips.has(id));
};

// the outline and the handles of the selection, in the stage overlay: four corners
// that scale and, with `grips`, a round handle above the top edge that turns
const Selection = ({ outline, scale, px, grips }) => {
  const side = px / scale;
  const set = handleSet(outline, scale, px);
  const top = [(outline[0][0] + outline[1][0]) / 2, (outline[0][1] + outline[1][1]) / 2];

  return html`<g class="wb-editor-selection">
    <polygon class="wb-editor-outline" points=${outline.map(p => p.join(',')).join(' ')} />
    ${set.corners.map(([x, y]) => html`<rect class="wb-editor-handle" x=${x - side / 2} y=${y - side / 2} width=${side} height=${side} />`)}
    ${grips && html`<line class="wb-editor-outline" x1=${top[0]} y1=${top[1]} x2=${set.rotate[0]} y2=${set.rotate[1]} />`}
    ${grips && html`<circle class="wb-editor-handle wb-editor-rotate" cx=${set.rotate[0]} cy=${set.rotate[1]} r=${side / 2} />`}
  </g>`;
};

// the editor's state for a draft (docs/EDITOR.md S2.8b R2): what is in `ui`, the window's scroll and the scroll of the lists marked data-wb-scroll
function captureUi(ui = {}) {
  const lists = {};

  for(const el of document.querySelectorAll('[data-wb-scroll]')) lists[el.dataset.wbScroll] = el.dataset.wbScrollAxis === 'x' ? el.scrollLeft : el.scrollTop;

  return { ...ui, scrollY: window.scrollY, lists };
}

export const NodeEditor = ({ onClose, target = 'new', viewHref = null, quickBar = false }) => {
  const boot = useBoot();
  const { t, lang } = useI18n();
  const [hist, setHist] = useState(() => history.create({ doc: emptyNode(), kind: 'node' }));
  const [photos, setPhotos] = useState({});
  const [panelTab, setPanelTab] = useState('select'); // landscape: which panel section shows
  const [visibility, setVisibility] = useState('hidden'); // who else sees this node: every new node starts hidden, a visitor's first save makes them a guest (docs/GUESTS.md)
  const account = useAccount(); // the user, a guest after the first save
  const [owned, setOwned] = useState(false); // the node has an owner and it is the user: only then the visibility can be changed
  const [children, setChildren] = useState([]); // the nodes linked under this one (what a gallery hangs), as the server last said
  const [tool, setTool] = useState(DEFAULT_TOOL);
  // the member of each tool group used last: the face of its button (ToolSlot)
  const [groupLast, setGroupLast] = useState({});
  const [selected, setSelectedOne] = useState(null);
  const [multi, setMulti] = useState([]); // two or more steps selected together (rectangle, Shift)
  const [addMode, setAddMode] = useState(false); // a tap or rectangle adds to the selection (the way to Shift on a phone)
  const [frame, setFrame] = useState(null); // the box of a multiple selection, turned with it (null: fit to the steps)
  const setSelected = id => (setMulti([]), setFrame(null), setSelectedOne(id));
  const setGroup = ids => (setFrame(null), ids.length < 2 ? (setMulti([]), setSelectedOne(ids[0] ?? null)) : (setMulti(ids), setSelectedOne(null)));
  const [color, setColor] = useState('#1a1a1a');
  const [size, setSize] = useState(8);
  const [live, setLive] = useState('');
  const [over, setOver] = useState(false);
  const feed = useRef(null); // QuickAdd's way in for files (E155)
  const [found, setFound] = useState(() => {
    const storage = browserStorage();

    return storage ? loadDraft(storage, target) : null; // a stored draft of this target: restored at once when the editor is ready (docs/EDITOR.md S2.8b R4)
  });
  const [restored, setRestored] = useState(null); // { at } the draft was put back: a note with "Discard changes"
  const [keepFailed, setKeepFailed] = useState(false); // the device could not keep the local copy (R8)
  const resumeUi = useRef(null); // the editor state of the restored draft, applied when the page is ready
  const [scale, setScale] = useState(1);
  const [current, setCurrent] = useState(0); // the page being edited
  const [k, setK] = useState(null); // steps of the page shown while scrubbing; null: all
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0); // the fractional position while playing: a move part way through
  const [slide, setSlide] = useState(0); // the slide shown in `slides` mode
  const [nodeId, setNodeId] = useState(null); // the id once the node is on the server
  const [lockState, setLockState] = useState({ state: 'idle', info: null }); // the lock on an open node (E67)
  const [loading, setLoading] = useState(target !== NEW); // an existing node is read first (E66)
  const [loadError, setLoadError] = useState(null);
  const [conflict, setConflict] = useState(null); // { rev }: the node changed elsewhere (E65)
  const [busy, setBusy] = useState(false); // a save is on its way
  const [saveError, setSaveError] = useState(null);
  const [savedId, setSavedId] = useState(null);
  const quiet = useRef(false); // the next tool change was announced by its own message
  const [wallNotice, setWallNotice] = useState(null); // the wall layer refused a change: { key, params }
  const [announce, setAnnounce] = useState(''); // read out by screen readers
  const [cursor, setCursor] = useState(null); // the keyboard cursor of the shape tool
  const [candidate, setCandidate] = useState(null); // the shape the clip tool would use, chosen by key
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement)); // where the focus goes back to on close
  const [vsels, setVsels] = useState([]); // the selected vertices of the selected shape, the last one the main one
  const vsel = vsels.length ? vsels[vsels.length - 1] : null;
  const setVsel = i => setVsels(i === null ? [] : [i]);
  const [marquee, setMarquee] = useState(null); // the selection rectangle being dragged round vertices: [from, to]
  const [shape, setShape] = useState(emptyDraft); // the shape being drawn (shape tool)
  const [roomAid, setRoomAid] = useState(false); // gallery room aid (E136): quantised rooms, pen strokes between rooms become corridors
  const [aim, setAim] = useState('fill'); // which colour of a selected shape the palette sets
  const stroke = useRef(null);
  const tdrag = useRef(null); // a corner of a text box being dragged in the text tool: { id, base, m, index }
  // a newly opened editor (new node, or Edit on a saved one) is scrolled into view; again once a
  // saved node has loaded, as the editor grows then
  useEffect(() => {
    if(loading) return;
    if(latest.current?.found?.ui?.scrollY !== undefined || resumeUi.current?.scrollY !== undefined) return; // the restored draft brings its own scroll position (R5b)

    // an app start without a draft: scroll to where the user was, as the resume record says (R5b)
    if(pendingResume.scrollY !== undefined) {
      const y = pendingResume.scrollY;

      pendingResume.scrollY = undefined;
      scrollWhenReady(y, { scrollTo: top => window.scrollTo({ top, behavior: 'auto' }), height: () => document.documentElement.scrollHeight, view: () => window.innerHeight, done: () => window.dispatchEvent(new Event('wb:resumed')) });

      return;
    }

    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    document.getElementById('wb-editor')?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
  }, [loading]);
  const hdrag = useRef(null); // a selection handle being dragged: { kind, id, base, pivot | centre, down }
  const [wandMode, setWandMode] = useState('add'); // what a wand tap means: add the area, or exclude it
  const [wandSel, setWandSel] = useState(null); // the wand's selection: { id, taps, candidates, output, pick } (docs/WAND.md A3)
  const [wandFill, setWandFill] = useState(true); // take out and erase fill the hole, else it stays transparent (docs/WAND.md A5)
  const [clipMode, setClipMode] = useState('replace'); // what a new closed outline does to a clip: replace, add, subtract
  const cdrag = useRef(null); // a clip vertex being dragged: { id, polys, poly, vertex }
  const [typing, setTyping] = useState(null); // id of the text box being typed in
  const [busyAt, setBusyAt] = useState(null); // { x, y, percent } where the server is working, in stage units
  const [cutQuality, setCutQuality] = useState(() => readQuality());
  const [cutting, setCutting] = useState(null); // id of the photo whose background is being removed
  const [refining, setRefining] = useState([]); // ids of photos cut out at once whose exact cut is still being made (docs/WAND.md A7)
  const refineJobs = useRef(new Map()); // photo id -> { controller, job }
  const refineQueue = useRef(null);
  const cutRun = useRef(null);
  const wand = useRef(null); // the wand run: { id, photo, points, taps, region, candidates, output, pick, controller, applying }
  const [wireSel, setWireSel] = useState(null); // the magnetic lasso: { id, segments, live, anchors (stage), size, closed }
  const wireCache = useRef({ segments: null, key: '', d: null }); // the path of the finished segments, drawn again only when they or the photo change
  const wire = useRef(null); // its run: { id, photo, frame, work: { cost, w, h }, loading, anchors (pixels), stage, segments, aim }
  const wandKeys = useRef(null); // the wand's key actions for the key handler, current every render
  const clipStroke = useRef(null); // { points } while a clip-tool stroke is drawn
  const [clipLine, setClipLine] = useState(null);
  const [coarse] = useState(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const handlePx = coarse ? HANDLE_PX_TOUCH : HANDLE_PX;
  // the loupe (E124, editor/input/loupe.js): on by default on small screens, opt-in elsewhere; the choice is this browser's
  const [small, setSmall] = useState(() => typeof matchMedia === 'function' && matchMedia(SMALL).matches);
  const [loupePref, setLoupePref] = useState(readPref);

  useEffect(() => {
    if(typeof matchMedia !== 'function') return;

    const query = matchMedia(SMALL);
    const follow = () => setSmall(query.matches);

    query.addEventListener?.('change', follow);
    follow();

    return () => query.removeEventListener?.('change', follow);
  }, []);
  const [hint, setHint] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false); // a short note in place of the clip tool's help text
  const latestT = useRef(t); // the handlers registered once speak the current language
  const lockRef = useRef(null);
  const loadingRef = useRef(target !== NEW);
  const remote = useRef(null); // { id, rev } once the node is on the server
  const saving = useRef(false);
  const closeAfterSave = useRef(false); // Close pressed while a save runs (docs/EDITOR.md E64b)
  const lasso = useRef(null); // { from, add, base, moved, geo } while a selection rectangle is dragged round vertices
  const vdrag = useRef(null); // a vertex or handle of the selected shape being dragged
  const shaping = useRef(false); // a vertex of the shape being drawn is being pulled
  const inserted = useRef(null); // the last recorded move: { id, at }
  const gesture = useRef(null); // { g, id } while a move/scale/rotate gesture runs
  const lastTap = useRef({ time: 0, id: null, at: null });
  const saved = useRef(hist.present); // the last saved snapshot: what "dirty" is measured against
  const { doc: realDoc, kind } = hist.present;
  const mode = realDoc.mode;
  const slides = allPhotoSteps(realDoc).length;
  const slideNow = Math.min(slide, Math.max(0, slides - 1));
  const slideInfo = mode === 'slides' ? slideOf(realDoc, slideNow) : null; // slides: the photo is laid out, the drawings after it are edited
  const doc = slideInfo ? slideView(realDoc, slideInfo) : realDoc; // what the editor reads: the slide's drawings alone on page 0
  const page = slideInfo ? 0 : Math.min(current, doc.pages.length - 1); // undo can remove the page being shown
  const pageId = doc.pages[page].id;
  const auto = mode === 'grid' || (mode === 'slides' && !slideInfo); // the grid lays the photos out itself: nothing to edit
  const count = doc.pages[page].steps.length;
  const shown = clampK(k, count);
  const scrubbed = !auto && !slideInfo && shown < count; // scrubbed back: moves are recorded as transform steps
  const previewing = auto || scrubbed; // everything else is read-only there
  const located = selected ? findStep(doc, selected) : null;
  const selectedStep = !auto && located?.page === page && located.index < shown ? located.step : null; // not one of another page, nor one not shown yet
  const editStep = previewing ? null : selectedStep;
  const dirty = isDirty(hist.present, saved.current);
  // the steps of a multiple selection in draw order (those on this page and already shown)
  const groupAt = auto ? [] : multi.map(id => findStep(doc, id)).filter(f => f && f.page === page && f.index < shown).sort((a, b) => a.index - b.index);
  const group = groupAt.length >= 2 ? groupAt.map(f => f.step.id) : [];
  // its box: the one kept while the group is turned or scaled, else the extent of the steps' outlines
  const groupBox = (() => {
    if(!group.length) return null;
    if(frame) return frame;

    const outlines = groupAt.map(f => outlineOf(doc, f.step.id, { photos: hash => photos[hash], page, upTo: scrubbed ? shown : undefined, clipped: true })).filter(Boolean);
    const b = outlines.length ? extentOf(outlines) : null;

    return b && [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
  })();

  // always the current state for handlers registered once
  const latest = useRef();

  latestT.current = t;
  const tr = (key, params) => latestT.current(key, params);
  const readOnly = lockState.state === 'locked' || lockState.state === 'lost'; // someone else holds the node

  latest.current = { loupePref, small, aid: roomAid && kind === 'gallery', cursor, candidate, readOnly, tool, shape, vsel, vsels, editStep, snap: hist.present, doc, slideInfo, cutting, cutQuality, refining, page, pageId, count, k, shown, scrubbed, previewing, photos, selected: selectedStep?.id ?? null, scale, dirty, found, color, size, typing, dropFor: null, startDropper: null, group, groupBox, auto, addMode };

  const uiRef = useRef();

  uiRef.current = { page: current, tool, selected, multi, panelTab };

  // In slides mode a new drawing goes right after the slide's last drawing, and
  // a move in the stack stays between the photo and the next one: the slide a
  // drawing belongs to is the photo before it
  const onSlide = (command, info) => {
    if(!info) return command;

    if((command.type === 'addStep' || command.type === 'addText') && command.index === undefined) return { ...command, index: info.insertAt };

    if(command.type === 'moveStep') {
      const lo = info.at + 1;
      const hi = info.insertAt - 1;
      const real = latest.current.snap.doc.pages[info.page].steps;
      const now = real.findIndex(step => step.id === command.id);
      const to = command.to === 'front' ? hi : command.to === 'back' ? lo : command.to === 'up' ? Math.min(hi, now + 1) : command.to === 'down' ? Math.max(lo, now - 1) : command.to;

      return { ...command, to };
    }

    return command;
  };

  // every change of the node goes through here
  const dispatch = raw => {
    if(latest.current?.readOnly) return;

    // a photo whose background is being removed cannot be taken away or changed meanwhile
    if(blocked(latest.current?.snap.doc, latest.current?.cutting, raw) || refineBlocked(latest.current?.refining, raw)) return setAnnounce(tr('editor.announce.busy'));

    const command = onSlide(raw, latest.current?.slideInfo);

    // a wall that would get a corner sharper than 90 degrees is refused: say so
    const was = latest.current?.snap;
    const probe = was && apply(was, command);

    trackCommand(command, probe ? probe.snap !== was : undefined);

    if(probe && probe.snap === was) {
      const problem = wallRefusal(was, command);

      if(problem) {
        setWallNotice(problem);
        setAnnounce(tr(problem.key, problem.params));
      }
    } else if(wallNotice) setWallNotice(null);

    setHist(h => {
      const r = apply(h.present, command);

      return history.push(h, r.snap, r.key);
    });
  };
  // the scrubber (E56): dragging the slider stops playback; play starts at the
  // beginning unless the page is already part way
  const scrub = value => {
    setPlaying(false);
    setFrame(null); // the box of a multiple selection is fitted to where its steps are at this point
    setK(value >= latest.current.count ? null : value);
  };
  const togglePlay = () => {
    if(playing) return setPlaying(false);

    const from = clampK(k, count) >= count ? 0 : clampK(k, count);

    setK(from);
    setPos(from);

    setPlaying(true);
  };

  // playback: k follows the clock over the page's duration
  // what usage events say about the editor at the moment of a tap or gesture
  useEffect(() => {
    setContext(() => {
      const c = latest.current;
      const stage = document.querySelector('.wb-editor-stage');

      return { tool: c.tool, sel: c.editStep ? [c.editStep.op, c.editStep.id] : undefined, pg: c.page, pages: c.doc.pages.length, steps: c.doc.pages[c.page]?.steps.length, k: c.k, scale: Math.round(c.scale * 1000) / 1000, ro: c.readOnly || undefined, prev: c.previewing || undefined, stage: stage ? boxOfCached(stage) : undefined };
    });

    return () => setContext(null);
  }, []);

  // what the editor holds in pictures, for the usage `load` events: the photos of the document
  // and of the page shown, and their display images in megapixels (decoded, about 4 MB each)
  useEffect(() => {
    setHolding(() => {
      const { doc: d, page: pg, photos: known } = latest.current;
      const mp = steps => {
        const hashes = new Set(steps.filter(s => s.op === 'photo').map(s => s.photo));
        const sum = [...hashes].reduce((n, h) => n + (known[h]?.width ?? 0) * (known[h]?.height ?? 0), 0);

        return [hashes.size, Math.round(sum / 1e5) / 10];
      };
      const [photos, photoMP] = mp(d.pages.flatMap(p => p.steps));
      const [pagePhotos, pageMP] = mp(d.pages[pg]?.steps ?? []);

      return { photos, photoMP, pagePhotos, pageMP, pages: d.pages.length };
    });

    return () => setHolding(null);
  }, []);

  // a run belongs to the picture (and clip) its taps were made on: when the document says otherwise
  // (an undo took the photo away, a redo or undo swapped its image) the taps and the outline go
  useEffect(() => {
    const run = wand.current ?? wire.current;

    if(!run || run.applying) return;

    const at = findStep(hist.present.doc, run.id);

    if(runStale(run, at)) wandReset();
  }, [hist]);

  // leaving the wand (or the editor) kills a run that is still going
  useEffect(() => {
    if(tool === 'wand' || tool === 'lasso') return;

    wand.current?.controller?.abort();
    wand.current = null;
    wire.current = null;
    setWandSel(null);
    setWireSel(null);
  }, [tool]);
  useEffect(() => () => (wand.current?.controller?.abort(), cutRun.current?.abort()), []);

  useEffect(() => {
    if(!playing) return;

    const { doc, page } = latest.current;
    const n = doc.pages[page].steps.length;
    const seconds = durationOf(doc.pages[page], n);
    const from = clampK(latest.current.k, n) >= n ? 0 : clampK(latest.current.k, n);
    const started = performance.now() - (from / n) * seconds * 1000;
    let frame;

    const tick = now => {
      const at = positionAt((now - started) / 1000, n, seconds);

      if(at >= n) {
        setK(null);
        setPlaying(false);

        return;
      }

      setPos(at);
      setK(Math.floor(at));
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // the mode switch (E57): a change of mode ends scrubbing and playback
  const setMode = next => {
    setPlaying(false);
    setK(null);
    setSelected(null);
    dispatch({ type: 'setMode', mode: next });
  };

  // pages (E55): switching drops the selection, adding shows the new page, a
  // page with steps is only removed after a yes
  const switchPage = i => {
    setK(null);
    setPlaying(false);
    setCurrent(i);
    setSelected(null);
  };
  const addPage = () => {
    dispatch({ type: 'addPage' });
    switchPage(latest.current.doc.pages.length);
  };
  const removePage = id => {
    const victim = latest.current.doc.pages.find(p => p.id === id);

    if(victim?.steps.length && !window.confirm(t('editor.page.remove.confirm'))) return;

    const index = latest.current.doc.pages.indexOf(victim);

    dispatch({ type: 'removePage', id });
    switchPage(Math.min(index, latest.current.doc.pages.length - 2));
  };
  // does a pointer event get the loupe (client/editor/input/loupe.js); a handle or vertex being dragged counts in the select tool
  const loupeFor = event => loupeShows({ pref: latest.current.loupePref, small: latest.current.small, tool: latest.current.tool, fine: !!(hdrag.current || vdrag.current), pointerType: event.pointerType });
  // a selection in the making (wand taps, lasso anchors): the toolbar Undo takes its last tap back, as
  // Backspace does, instead of undoing the document under it (the photo itself, on a phone)
  const selecting = () => {
    const { tool: now } = latest.current;

    return (now === 'wand' && !!wand.current?.points?.length && !wand.current.applying) || (now === 'lasso' && !!wire.current?.anchors?.length && !wand.current);
  };
  const undo = () => latest.current.readOnly || (selecting() ? wandKeys.current?.undo() : (trackCommand({ type: 'undo' }), (inserted.current = null), setHist(history.undo)));
  const redo = () => latest.current.readOnly || (trackCommand({ type: 'redo' }), (inserted.current = null), setHist(history.redo));

  // A photo lands as a half-stage square in a diagonal cascade (E112): `index` is
  // the number of photos the page already has (a batch counts up, the document
  // is not re-read between its photos), `batch` how many arrive together. One
  // photo alone on an empty page covers the stage, as before.
  const addUpload = (payload, { index = photosOnPage(latest.current.doc.pages[latest.current.page]), batch = 1 } = {}) => {
    if(!isPayload(payload)) return;

    setK(null);
    setPlaying(false);
    setPhotos(old => ({ ...old, [payload.hash]: photoInfo(payload) }));
    dispatch({ type: 'addPhoto', hash: payload.hash, info: payload, role: payload.role, crop: payload.crop, page: latest.current.pageId, id: unique(allIds(latest.current.doc)), m: index === 0 && batch === 1 ? undefined : cascade(index) });
  };

  // "Add photos" (E141): a batch from the file picker lands in one step, in the order
  // chosen, in the cascade of E112 (a single photo on an empty page still covers the stage)
  const addMany = (payloads, { batch }) => {
    const valid = payloads.filter(isPayload);
    const { doc, pageId, page } = latest.current;

    if(!valid.length) return;

    const taken = new Set(allIds(doc));
    const start = photosOnPage(doc.pages[page]);
    const lone = start === 0 && valid.length === 1 && !batch;

    setK(null);
    setPlaying(false);
    setPhotos(old => ({ ...old, ...Object.fromEntries(valid.map(p => [p.hash, photoInfo(p)])) }));
    dispatch({
      type: 'addPhotos',
      batch,
      page: pageId,
      photos: valid.map((p, k) => {
        const id = unique(taken);

        taken.add(id);

        return { hash: p.hash, info: p, role: p.role, crop: p.crop, id, m: lone ? undefined : cascade(start + k) };
      }),
    });
  };

  const remove = id => {
    dispatch({ type: 'removeStep', id });
    setSelected(null);
  };

  // delete every step of a multiple selection: one undo step
  const removeGroup = () => {
    dispatch({ type: 'batch', commands: latest.current.group.map(id => ({ type: 'removeStep', id })) });
    setSelected(null);
  };

  // the steps a group transform changes, with their matrices now: a clipped photo carries its
  // clip, so while the document is at its end the clip is left out (the move of the photo moves it);
  // scrubbed back, each transform is recorded on its own, so the clip is a member too
  const membersOf = c => {
    const at = { page: c.page, upTo: c.scrubbed ? c.shown : undefined };
    const ids = c.scrubbed ? [...new Set(c.group.flatMap(id => [id, findStep(c.doc, id)?.step.clip].filter(x => x !== undefined)))] : moversOf(c.doc, c.group);

    return ids.flatMap(id => {
      const m = anyMatrixOf(c.doc, id, at);

      return m ? [[id, m]] : [];
    });
  };

  // new matrices for the members of a group: one batch at the end of a page, and scrubbed back
  // one recorded move per member, kept as one run (`inserted`) while the gesture goes on
  const commitMatrices = (pairs, key) => {
    const c = latest.current;

    if(!c.scrubbed) return dispatch({ type: 'batch', key, commands: pairs.map(([id, m]) => ({ type: 'setMatrix', id, m })) });

    const ids = pairs.map(([id]) => id).join('+');
    const again = inserted.current?.id === ids && inserted.current.at === c.shown - 1;

    dispatch({ type: 'recordMoves', items: pairs.map(([id, m]) => ({ id, m })), k: c.shown, again, key });

    if(!again && c.doc.pages[c.page].steps.length + pairs.length <= LIMITS.steps) {
      inserted.current = { id: ids, at: c.shown + pairs.length - 1 };
      c.shown += pairs.length; // the next event of the same gesture must see the new steps
      c.count += pairs.length;
      setK(c.shown);
    }
  };

  // one similarity for every step of a multiple selection (and its box): buttons, keys and handles
  const transformGroup = (sim, key) => {
    const c = latest.current;

    if(c.group.length < 2 || c.auto || !c.groupBox) return;

    commitMatrices(membersOf(c).map(([id, m]) => [id, multiply(sim, m)]), key);
    setFrame(c.groupBox.map(p => applyMatrix(sim, p)));
  };

  // the buttons of the multiple selection's bar: the same turn, scale or flip about the centre of its box
  const nudgeGroup = kind => {
    const box = latest.current.groupBox;
    const sim = box && nudge(kind, [(box[0][0] + box[2][0]) / 2, (box[0][1] + box[2][1]) / 2]);

    if(!sim) return;

    transformGroup(sim, null);
    setHist(history.seal);
  };

  // order of a multiple selection as a group
  const orderGroup = to => {
    const c = latest.current;
    const commands = orderCommands(c.doc, c.group, to);

    if(commands.length) dispatch({ type: 'batch', commands });
  };

  // align or distribute the steps of a multiple selection (their boxes, not their pixels)
  const alignGroup = kind => {
    const c = latest.current;
    if(c.auto) return;

    const at = { photos: hash => c.photos[hash], page: c.page, upTo: c.scrubbed ? c.shown : undefined, clipped: true };
    const items = moversOf(c.doc, c.group).flatMap(id => {
      const o = outlineOf(c.doc, id, at);

      return o ? [{ id, box: extentOf([o]) }] : [];
    });
    const shifts = new Map(alignShifts(items, kind).map(s => [s.id, s]));
    const pairs = membersOf(c).flatMap(([id, m]) => {
      // a clip follows the photo it clips
      const owner = c.group.find(g => g === id || findStep(c.doc, g)?.step.clip === id);
      const s = shifts.get(owner);

      return s && (s.dx || s.dy) ? [[id, multiply([1, 0, 0, 1, s.dx, s.dy], m)]] : [];
    });

    if(pairs.length) commitMatrices(pairs, null);

    setFrame(null);
    setHist(history.seal);
  };

  // a text change for every text box of a multiple selection, each laid out again
  const changeTextGroup = patch => {
    const c = latest.current;
    const commands = c.group.flatMap(id => {
      const step = findStep(c.doc, id)?.step;

      if(step?.op !== 'text') return [];

      const next = { ...step, ...patch };
      const { lines, h } = layout(next, measureFor(next.bold));

      return [{ type: 'updateText', id, patch: { ...patch, lines, h } }];
    });

    if(commands.length) dispatch({ type: 'batch', commands, key: `group-text:${Object.keys(patch)[0]}` });
  };

  // copy a multiple selection, or put its copy a little down and right, selected
  const duplicateGroup = () => {
    const c = latest.current;
    const payload = c.previewing ? null : copyPayload(c.doc, c.group);

    if(!payload || c.doc.pages[c.page].steps.length > LIMITS.steps - payload.items.length * 2) return;

    const taken = new Set(allIds(c.doc));
    const fresh = [];

    for(let i = 0; i < payload.items.length * 2; i++) {
      const id = unique(taken);

      taken.add(id);
      fresh.push(id);
    }

    const made = pasteSteps(c.doc, c.pageId, payload, { shift: 50, ids: fresh });

    dispatch({ type: 'pasteSteps', page: c.pageId, payload, shift: 50, ids: fresh });
    setGroup(made.ids);
    setHist(history.seal);
  };

  // the "add to node" button of an upload card queues the photo; an open editor
  // takes it at once, a freshly opened one when it mounts, and moves the focus in
  const addQueued = () => {
    const queued = takePending();

    const start = photosOnPage(latest.current.doc.pages[latest.current.page]);

    queued.forEach((payload, k) => addUpload(payload, { index: start + k, batch: queued.length }));

    if(queued.length) document.getElementById('wb-editor')?.focus();
  };

  // Open an existing node (E66): GET it, make it the saved state. Photos queued
  // meanwhile (an upload card's "add") wait until it is in.
  // Delete the saved node (E69), after a yes: the server removes its rows, the
  // photos nobody else uses and the thumbnail. Then the editor closes (on a node
  // page, which would show a node that is gone, the page goes to /new).
  const removeNode = async () => {
    if(!remote.current || saving.current || latest.current.readOnly || !window.confirm(t('editor.delete.confirm'))) return;

    saving.current = true;
    setBusy(true);
    setSaveError(null);

    const r = await deleteNode(remote.current.id);

    saving.current = false;
    setBusy(false);

    if(!r.ok) return setSaveError(r);

    saved.current = latest.current.snap; // nothing left to lose: no leave prompt
    editorStore.setDirty(false);

    const storage = browserStorage();

    if(storage) clearDraft(storage, target);

    window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: { hashes: [] } })); // the list of nodes changed

    if(/\/node\/\d+$/.test(location.pathname)) location.assign(`/${lang}/new`);
    else onClose();
  };

  // the lock: taken when an existing node opens (or a new one was saved),
  // renewed by the lock client, released on close and when the page goes
  const startLock = id => {
    if(lockRef.current) return;

    lockRef.current = createLock(id, {
      onChange: change => {
        setLockState(change);

        // a refused save because of the lock is answered by the lock banner
        if(change.state === 'held') setSaveError(e => (e?.code === 'locked' ? null : e));
      },
    });
    lockRef.current.start();
  };

  useEffect(() => {
    const release = () => lockRef.current?.stop();

    window.addEventListener('pagehide', release);

    return () => {
      window.removeEventListener('pagehide', release);
      release();
    };
  }, []);

  const load = async () => {
    loadingRef.current = true;
    setLoading(true);
    setLoadError(null);

    const r = await loadNode(target);

    if(!r.ok) {
      setLoadError(r);
      setLoading(false);

      return;
    }

    remote.current = { id: r.id, rev: r.rev };
    setNodeId(r.id);
    saved.current = r.snap;
    setHist(history.create(r.snap));
    setPhotos(old => ({ ...old, ...r.photos }));
    setChildren(r.children);
    setVisibility(r.visibility);
    setOwned(r.owned);
    loadingRef.current = false;
    setLoading(false);
    startLock(r.id);
    setTimeout(addQueued, 0);
  };

  useEffect(() => {
    const queued = () => loadingRef.current || addQueued();

    if(target !== NEW) load();
    else addQueued();

    window.addEventListener(ADD_EVENT, queued);

    return () => window.removeEventListener(ADD_EVENT, queued);
  }, []);

  // the selection through a matrix change: keys and the wheel
  const transformSelection = (id, sim) => {
    const { doc, page, scrubbed, shown } = latest.current;
    const m = matrixOf(doc, id, { page, upTo: scrubbed ? shown : undefined });

    if(m) commitMatrix(id, multiply(sim, m));
  };

  // a new matrix for a step: at the end of the page it is the step's matrix, scrubbed
  // back it is a move recorded at that point, and the scrubber follows it
  const commitMatrix = (id, m) => {
    const c = latest.current;

    if(!c.scrubbed) return dispatch({ type: 'setMatrix', id, m });

    // a move right after a recorded move of the same step only changes it; the
    // document may not have re-rendered yet, so the last insertion is remembered too
    const before = c.doc.pages[c.page].steps[c.shown - 1];
    const again = (before?.op === 'transform' && before.target === id) || (inserted.current?.id === id && inserted.current.at === c.shown - 1);

    dispatch({ type: 'recordMove', id, m, k: c.shown });

    if(!again && c.doc.pages[c.page].steps.length < LIMITS.steps) {
      inserted.current = { id, at: c.shown };
      c.shown += 1; // the next event of the same gesture must see the new step
      c.count += 1;
      setK(c.shown);
    }
  };

  // Save (E64): POST the first time, PUT after. On success the editor is clean,
  // its photos are the baked ones, and the upload list drops the uploads the
  // node used; a failure keeps everything and offers a retry.
  // E64b: the tile and the large render of a free node come from the browser (pixel for pixel);
  // a grid or slides node is drawn by the server, so nothing waits on drawing here.
  // The store hears of a running save, so Close and "Edit" of another node wait for it.
  const save = async () => {
    if(saving.current || latest.current.readOnly) return false;

    editorStore.setSaving(true);

    const ok = await saveNow();

    editorStore.setDirty(isDirty(latest.current.snap, saved.current));
    editorStore.setSaving(false);

    const closing = closeAfterSave.current;

    closeAfterSave.current = false;

    // a Close pressed meanwhile closes after a save that worked and left nothing unsaved
    if(closing && ok && !isDirty(latest.current.snap, saved.current)) onClose();

    return ok;
  };

  const saveNow = async () => {
    saving.current = true;
    setBusy(true);
    setSaveError(null);

    const { snap } = latest.current;
    const free = (snap.doc.mode ?? 'free') === 'free';
    const drawn = { photos: hash => latest.current.photos[hash], page: 0 };
    const thumb = free ? await documentThumb(snap.doc, drawn) : null;
    const r = await saveNode(snap, remote.current, undefined, { thumb });

    saving.current = false;

    if(!r.ok) {
      setBusy(false);

      if(r.code === 'locked') lockRef.current?.retake();
      if(r.code === 'conflict' && remote.current && Number.isInteger(r.rev)) setConflict({ rev: r.rev });

      setSaveError(r);

      return false;
    }

    setConflict(null);

    const first = !remote.current;

    remote.current = { id: r.id, rev: r.rev };
    saved.current = snap;
    if(free) documentLarge(snap.doc, drawn).then(large => saveLarge(r.id, large)); // after the save: nothing waits on it, the server draws its own when this fails
    setPhotos(old => Object.fromEntries([...Object.entries(old), ...Object.entries(r.photos).map(([hash, info]) => [hash, { ...old[hash], ...info }])]));
    setSavedId(r.id);
    setNodeId(r.id);
    setBusy(false);

    // a new node is its maker's and hidden (a visitor became a guest with this save): ask who owns it now
    if(first) {
      loadNode(r.id).then(m => m.ok && (setVisibility(m.visibility), setOwned(m.owned)));
      if(!boot.user) accountChanged();
    }

    // a save releases the lock on the server: take it back (a new node gets one now)
    if(first) startLock(r.id);
    else lockRef.current?.retake();

    const storage = browserStorage();

    if(storage) clearDraft(storage, target);

    window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: { hashes: snap.doc.pages.flatMap(page => page.steps.filter(step => step.op === 'photo').map(step => step.photo)) } }));

    return true;
  };

  // the node changed elsewhere (E65): keep mine saves over it on the newer
  // revision, take theirs replaces the editor with the stored node, cancel
  // leaves everything as it is
  const keepMine = () => {
    remote.current = { ...remote.current, rev: conflict.rev };
    setConflict(null);
    save();
  };
  const takeTheirs = async () => {
    const r = await loadNode(remote.current.id);

    if(!r.ok) return setSaveError(r);

    remote.current = { id: r.id, rev: r.rev };
    saved.current = r.snap;
    setHist(history.create(r.snap));
    setPhotos(old => Object.fromEntries([...Object.entries(old), ...Object.entries(r.photos)]));
    setChildren(r.children);
    setVisibility(r.visibility);
    setOwned(r.owned);
    setSelected(null);
    setK(null);
    setCurrent(0);
    setConflict(null);
    setSaveError(null);

    const storage = browserStorage();

    if(storage) clearDraft(storage, target);
  };

  // what a screen reader is told: the selection, the tool, the corner
  useEffect(() => {
    const { doc: d, page: pg, shown: upTo } = latest.current;
    const found = selected ? findStep(d, selected) : null;

    if(!found) return setAnnounce(tr('editor.announce.none'));

    const ids = selectableIds(d, { page: pg, upTo });

    setAnnounce(tr('editor.announce.selected', { kind: tr('editor.step.' + found.step.op), n: ids.indexOf(selected) + 1, total: ids.length }));
  }, [selected]);

  useEffect(() => {
    setCursor(null);
    setCandidate(null);
    if(quiet.current) return void (quiet.current = false);
    setAnnounce(tr('editor.announce.tool', { tool: tr('editor.tool.' + tool) }));
  }, [tool]);

  useEffect(() => {
    const parsed = vsel !== null && latest.current.editStep ? verticesOf(latest.current.editStep) : null;

    if(parsed) setAnnounce(tr('editor.announce.vertex', { n: vsel + 1, total: parsed.vertices.length }));
  }, [vsel]);

  // the focus goes back to where the editor was opened from
  useEffect(
    () => () => {
      const back = opener && opener !== document.body && document.contains(opener) ? opener : document.querySelector('main a:not(.wb-sr-only), main button, main input');

      back?.focus?.({ preventScroll: true });
    },
    [],
  );

  // a new selection starts without a selected vertex
  useEffect(() => setVsel(null), [selected]);

  // corner operations on the selected vertex of the selected shape
  const editVertex = op => {
    const { editStep, vsel } = latest.current;
    const parsed = editStep?.op === 'shape' && vsel !== null ? verticesOf(editStep) : null;

    if(!parsed) return;

    const vertices = op === 'delete' ? removeVertices(parsed.vertices, latest.current.vsels, editStep.closed) : op === 'break' ? breakVertex(parsed.vertices, vsel) : joinVertex(parsed.vertices, vsel);

    if(!vertices) return;

    dispatch({ type: 'setVertices', id: editStep.id, vertices });

    if(op === 'delete') setVsel(null);
  };

  // leaving the shape tool finishes an open shape that has two corners, else drops it
  useEffect(() => {
    setHint('');

    if(tool !== 'shape' && latest.current.shape.vertices.length) commitShape(latest.current.shape);

    // choosing unclip with a clipped photo already selected frees it at once
    const { editStep } = latest.current;

    if(tool === 'unclip' && editStep?.op === 'photo' && editStep.clip !== undefined) {
      dispatch({ type: 'unclip', id: editStep.id });
      setTool('select');
    }
  }, [tool]);

  // keys: a tool key selects a tool; ctrl+z, ctrl+shift+z / ctrl+y, Delete
  useEffect(() => {
    const on = e => {
      if(latest.current.readOnly || !inEditor(e.target)) return;

      const { tool: current, doc: d, page: pg, shown: upTo, selected: sel, editStep: step, vsel: vs, candidate: cand } = latest.current;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      const draftingNow = current === 'shape' && latest.current.shape.vertices.length;

      // W: the selected shape becomes a wall of the gallery, or stops being one
      if(plain && !inField(e.target) && !e.repeat && e.key.toLowerCase() === 'w' && current === 'select' && step?.op === 'shape') {
        e.preventDefault();
        dispatch({ type: 'setWall', id: step.id, wall: step.wall ? null : {} });

        return;
      }

      // I: the dropper for the colour the palette or the selection is setting
      if(plain && !e.shiftKey && !inField(e.target) && !e.repeat && e.key.toLowerCase() === 'i' && latest.current.dropFor) {
        e.preventDefault();
        latest.current.startDropper(latest.current.dropFor);

        return;
      }

      // PageDown / PageUp walk through the steps; in the clip tool, through the shapes that could mask
      if(plain && !inField(e.target) && (e.key === 'PageDown' || e.key === 'PageUp')) {
        e.preventDefault();

        const dir = e.key === 'PageDown' ? 1 : -1;

        if(current === 'clip' && step?.op === 'photo') {
          const next = cycleId(selectableIds(d, { page: pg, ops: ['shape'] }), cand, dir);

          setCandidate(next);
          setAnnounce(next ? tr('editor.announce.candidate') : '');
        } else if(e.shiftKey && current === 'select') {
          // Shift extends the selection by the next step, so several can be chosen without a pointer
          const held = latest.current.group.length ? latest.current.group : sel ? [sel] : [];
          const next = cycleId(selectableIds(d, { page: pg, upTo }), held.at(-1) ?? null, dir);

          if(next) setGroup(held.includes(next) ? held : [...held, next]);
        } else {
          setSelected(cycleId(selectableIds(d, { page: pg, upTo }), sel, dir));
        }

        return;
      }

      // \ walks through the corners of the selected shape
      if(plain && !inField(e.target) && e.key === '\\' && step?.op === 'shape') {
        const n = verticesOf(step)?.vertices.length ?? 0;

        if(n) {
          e.preventDefault();
          setVsel(vs === null ? (e.shiftKey ? n - 1 : 0) : (vs + (e.shiftKey ? -1 : 1) + n) % n);
        }

        return;
      }

      // arrows move the selected corner instead of the whole shape
      if(plain && !inField(e.target) && vs !== null && step?.op === 'shape' && /^Arrow/.test(e.key)) {
        const parsed = verticesOf(step);
        const m = matrixOf(d, step.id, { page: pg });
        const by = e.shiftKey ? 10 : 1;
        const [dx, dy] = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.key];

        if(parsed && m) {
          e.preventDefault();
          dispatch({ type: 'setVertices', id: step.id, vertices: dragMany(parsed.vertices, latest.current.vsels, m, [0, 0], [dx, dy]) });
        }

        return;
      }

      // shape tool: arrows move the cursor, Space places a corner there
      if(current === 'shape' && plain && !inField(e.target)) {
        const at = latest.current.cursor ?? CURSOR_START;
        const moved = moveCursor(at, e);

        if(moved) {
          e.preventDefault();
          setCursor(moved);

          return;
        }

        if(e.key === ' ' && e.target?.tagName !== 'BUTTON') {
          e.preventDefault();
          setCursor(at);
          shapeDown(at);
          shaping.current = false; // no pointer is down: nothing to pull
          setAnnounce(tr('editor.announce.placed', { n: latest.current.shape.vertices.length }));

          return;
        }
      }

      // clip tool: Enter masks the selected photo with the chosen shape
      if(current === 'clip' && e.key === 'Enter' && cand && step?.op === 'photo' && plain && e.target?.tagName !== 'BUTTON') {
        e.preventDefault();
        dispatch({ type: 'setClip', id: step.id, shape: cand });
        setCandidate(null);
        quiet.current = true;
        setTool('select');
        setAnnounce(tr('editor.announce.clipped'));

        return;
      }

      // Escape with the select tool already active lets go of the selection
      if(e.key === 'Escape' && current === 'select' && !draftingNow && !e.repeat && !inField(e.target)) {
        setSelected(null);
        setCandidate(null);

        return;
      }

      // the wand with a selection: Escape forgets it, Backspace takes the last tap back
      if(current === 'lasso' && wire.current && !e.ctrlKey && !e.metaKey && !e.altKey && !inField(e.target) && (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'Enter')) {
        e.preventDefault();

        return e.key === 'Escape' ? wandKeys.current?.reset() : e.key === 'Backspace' ? wandKeys.current?.undo() : wandKeys.current?.close();
      }

      if(current === 'wand' && wand.current && !e.ctrlKey && !e.metaKey && !e.altKey && !inField(e.target) && (e.key === 'Escape' || e.key === 'Backspace')) {
        e.preventDefault();

        return e.key === 'Escape' ? wandKeys.current?.reset() : wandKeys.current?.undo();
      }

      const next = toolForKey(e);

      if(next) return setTool(next);

      const drafting = latest.current.tool === 'shape' && latest.current.shape.vertices.length;

      if(drafting && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if(e.key === 'Enter') return e.preventDefault(), commitShape(latest.current.shape);
        if(e.key === 'Escape') return e.preventDefault(), setDraft(emptyDraft());
        if(e.key === 'Backspace') return e.preventDefault(), setDraft(undoVertex(latest.current.shape));
      }

      // Ctrl+A selects every step of the page
      if((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a' && !inField(e.target) && current === 'select' && !latest.current.auto) {
        e.preventDefault();

        return setGroup(selectableIds(d, { page: pg }));
      }

      const move = transformFor(e);
      const { selected: id, doc, page } = latest.current;

      if(move && latest.current.group.length && !latest.current.auto) {
        e.preventDefault();

        const b = latest.current.groupBox;
        const centre = b ? [(b[0][0] + b[2][0]) / 2, (b[0][1] + b[2][1]) / 2] : [500, 500];

        return transformGroup(multiply([1, 0, 0, 1, move.dx ?? 0, move.dy ?? 0], aboutPoint(move.scale ?? 1, move.rotate ?? 0, centre)), `group-key:${latest.current.group.join(',')}`);
      }

      if(move && id) {
        e.preventDefault();

        const centre = centreOf(doc, id, { photos: hash => latest.current.photos[hash], page }) ?? [500, 500];
        const turn = aboutPoint(move.scale ?? 1, move.rotate ?? 0, centre);

        return transformSelection(id, multiply([1, 0, 0, 1, move.dx ?? 0, move.dy ?? 0], turn));
      }

      const order = orderFor(e);

      if(order && latest.current.group.length && !latest.current.previewing) {
        e.preventDefault();

        return orderGroup(order);
      }

      if(order && latest.current.selected && !latest.current.previewing) {
        e.preventDefault();

        return latest.current.previewing || dispatch({ type: 'moveStep', id: latest.current.selected, to: order });
      }

      if((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();

        if(latest.current.dirty) save();

        return;
      }

      const action = shortcutFor(e);

      if(!action) return;

      e.preventDefault();

      if(action === 'undo') undo();
      else if(action === 'redo') redo();
      else if(latest.current.group.length && !latest.current.previewing) removeGroup();
      else if(latest.current.selected && !latest.current.previewing) {
        if(latest.current.vsel !== null && latest.current.editStep?.op === 'shape') editVertex('delete');
        else remove(latest.current.selected);
      }
    };

    window.addEventListener('keydown', on);

    return () => window.removeEventListener('keydown', on);
  }, []);

  // --- dirty tracking and the local draft (E43) ---

  useEffect(() => {
    editorStore.setDirty(dirty);
  }, [dirty]);

  // the upload list greys out the photos this node already uses
  // the colours of what is on the stage (E132), drawn small and counted once the document
  // has rested; only while something shows them (the palette, the properties)
  const [scenePal, setScenePal] = useState(null);
  const paletteKey = useRef(null); // what the palette was last drawn from, without the colours
  const [, setAlphaReady] = useState(0);

  // the transparent parts of the photos (clicks go through them, the selection box hugs the content)
  useEffect(() => {
    let live = true;

    Object.values(photos).forEach(info => info?.href && loadAlpha(info.href).then(map => map && live && setAlphaReady(n => n + 1)));

    return () => {
      live = false;
    };
  }, [photos]);
  const [propsOpen, setPropsOpen] = useState(false);
  const wantsPalette = propsOpen || editStep?.op === 'text' || tool === 'pen' || tool === 'shape' || editStep?.op === 'stroke' || editStep?.op === 'shape';
  const loaded = Object.keys(photos).length;
  const photoId = editStep?.op === 'photo' ? editStep.id : undefined;

  useEffect(() => {
    if(!wantsPalette) return;

    let live = true;
    const timer = setTimeout(() => {
      // Choosing a colour changes the picture, but the palette must not move under the hand that
      // picks from it: it is only drawn again when something other than a colour changed
      const key = [page, slideNow, photoId, loaded, mode].join('/') + JSON.stringify(realDoc, (name, value) => (COLOUR_KEYS.has(name) ? undefined : value));

      if(key === paletteKey.current) return;

      paletteKey.current = key;

      // a selected photo offers its own colours (its visible part), else the page's
      scenePalette(realDoc, { photos: hash => photos[hash] ?? null, page: mode === 'slides' ? slideNow : page }, photoId).then(p => live && setScenePal(p.length ? p : null));
    }, 500);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wantsPalette, realDoc, loaded, page, slideNow, photoId]);

  const usedKey = [...new Set(doc.pages.flatMap(p => p.steps.filter(s => s.op === 'photo').flatMap(s => [s.photo, s.orig].filter(Boolean))))].sort(); // a cutout's original counts as used

  useEffect(() => {
    editorStore.setUsed(usedKey);
  }, [usedKey.join()]);

  // The draft follows every change 250 ms after it and, synchronously, when the page is hidden, frozen or left (a phone call, a task
  // switch, an accidental close: docs/EDITOR.md S2.8b R1); the 3 s timer stays as a safety net. A clean editor has no draft. Nothing is
  // written while an old draft waits to be restored. The resume record says where the user is (R6).
  const flushRef = useRef(() => {});

  flushRef.current = () => {
    const storage = browserStorage();

    if(!storage) return;

    const { snap, photos, dirty, found } = latest.current;

    if(found) return;

    if(dirty) setKeepFailed(!saveDraft(storage, target, snap, photos, Date.now(), captureUi(uiRef.current)));
    else clearDraft(storage, target);

    if(viewHref === null) saveResume(storage, { url: location.pathname + location.search, kind: 'editor', target: String(target), scrollY: Math.round(window.scrollY) });
  };

  useEffect(() => {
    const storage = browserStorage();

    if(!storage) return;

    pruneDrafts(storage, Date.now(), target);

    const now = () => flushRef.current();
    const hidden = () => document.visibilityState === 'hidden' && now();
    const timer = setInterval(now, DRAFT_INTERVAL);

    window.addEventListener('pagehide', now);
    window.addEventListener('beforeunload', now);
    document.addEventListener('freeze', now);
    document.addEventListener('visibilitychange', hidden);

    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', now);
      window.removeEventListener('beforeunload', now);
      document.removeEventListener('freeze', now);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [target]);

  // after each change of the document or of the editor's state
  useEffect(() => {
    const timer = setTimeout(() => flushRef.current(), DRAFT_DEBOUNCE);

    return () => clearTimeout(timer);
  }, [hist.present, current, tool, selected, multi, panelTab, found]);

  // leaving the page with unsaved changes asks first
  useEffect(() => {
    if(!dirty) return;

    const on = e => {
      e.preventDefault();
      e.returnValue = '';
    };

    window.addEventListener('beforeunload', on);

    return () => window.removeEventListener('beforeunload', on);
  }, [dirty]);

  // Put a draft back: the document, the photos it uses and the editor's state (page, tool, selection, panel), and
  // scroll to where the user was (docs/EDITOR.md S2.8b R2, R4, R5b)
  const applyDraft = d => {
    const ui = d.ui ?? {};
    const doc = d.snap.doc;
    const exists = id => !!id && !!findStep(doc, id);

    setPhotos(old => ({ ...old, ...d.photos }));
    setHist(history.create(d.snap));
    setSelected(exists(ui.selected) ? ui.selected : null);

    const multiNow = (ui.multi ?? []).filter(exists);

    if(multiNow.length > 1) setMulti(multiNow);
    if(ui.tool && TOOLS.some(x => x.id === ui.tool)) setTool(ui.tool);
    if(ui.page !== undefined) setCurrent(Math.min(ui.page, doc.pages.length - 1));
    if(ui.panelTab) setPanelTab(ui.panelTab);

    resumeUi.current = ui;
    setFound(null);
    setRestored({ at: d.savedAt });
  };

  const restore = () => applyDraft(found);

  // the draft is put back without a question, as soon as the editor is ready and may be written to
  useEffect(() => {
    if(found && !loading && !readOnly) applyDraft(found);
  }, [found, loading, readOnly]);

  // the scroll: the window and the editor's own lists, kept trying while the page grows (R5b), not once the user moves
  useEffect(() => {
    if(!restored) return;

    const ui = resumeUi.current ?? {};
    let moved = false;
    const mark = () => (moved = true);
    const events = ['wheel', 'touchstart', 'keydown'];

    for(const name of events) window.addEventListener(name, mark, { once: true, passive: true });

    const lists = () => {
      for(const [name, top] of Object.entries(ui.lists ?? {})) {
        const el = document.querySelector(`[data-wb-scroll="${name}"]`);

        if(el) el[el.dataset.wbScrollAxis === 'x' ? 'scrollLeft' : 'scrollTop'] = top;
      }

      window.dispatchEvent(new Event('wb:resumed'));
    };

    if(ui.scrollY === undefined) {
      document.getElementById('wb-editor')?.scrollIntoView({ behavior: 'auto', block: 'start' });
      lists();

      return () => events.forEach(name => window.removeEventListener(name, mark));
    }

    const stop = scrollWhenReady(ui.scrollY, { scrollTo: y => window.scrollTo({ top: y, behavior: 'auto' }), height: () => document.documentElement.scrollHeight, view: () => window.innerHeight, moved: () => moved, done: lists });

    return () => {
      stop();
      events.forEach(name => window.removeEventListener(name, mark));
    };
  }, [restored]);

  // back to the saved version: the deliberate way to throw the unsaved work away
  const discardChanges = () => {
    const storage = browserStorage();

    if(storage) clearDraft(storage, target);

    setHist(history.create(saved.current));
    setSelected(null);
    setRestored(null);
  };

  const discard = () => {
    const storage = browserStorage();

    if(storage) clearDraft(storage, target);

    setFound(null);
  };

  // closing a dirty editor asks; its draft stays so the work can be picked up again
  const close = () => {
    // a save is on its way: close when it has worked (E64b)
    if(saving.current) {
      closeAfterSave.current = true;

      return;
    }

    // a running server job is lost with the editor: ask even when nothing else is unsaved
    if((dirty || cutting !== null || busyAt !== null) && !window.confirm(t(dirty ? 'editor.close.confirm' : 'editor.close.job'))) return;

    const storage = browserStorage();

    if(storage) {
      if(!dirty) clearDraft(storage, target);

      clearResume(storage); // the user left on purpose: the next start is not a resume
    }

    onClose();
  };

  // what the stage takes (docs/EDITOR.md E155): an upload card, files from the desktop, or what a
  // paste would take (html with a step of ours, SVG source, words)
  const accepts = e => (e.dataTransfer?.types ?? []).some(type => type === UPLOAD_MIME || type === 'Files' || type === 'text/html' || type === 'text/plain');

  const drop = e => {
    setOver(false);

    if(!accepts(e)) return;

    e.preventDefault(); // also when ignored: the browser must not open a dropped file

    const data = e.dataTransfer;

    if(data.types.includes(UPLOAD_MIME)) {
      try {
        addUpload(JSON.parse(data.getData(UPLOAD_MIME)));
      } catch {}

      return;
    }

    if(latest.current.readOnly || latest.current.previewing || latest.current.slideInfo) return;

    pasteData(fromEvent(data));
  };

  // --- pointer: select with the select tool, draw with the pen ---

  const down = (e, units) => {
    if(tool === 'select') return selectDown(e, units);
    if(tool === 'shape') return cornerDown(e, units) || shapeDown(units);
    if(tool === 'wand') return wandDown(e, units);
    if(tool === 'lasso') return wireGuard(() => wireDown(e, units));
    if(tool === 'cutout') return cutoutDown(units);
    if(tool === 'text') return textDown(units);
    if(tool === 'clip' || tool === 'unclip') return maskDown(units);

    stroke.current = { filter: oneEuroPoint(1.5, 0.01), samples: [] };
    move(e, units);
  };

  // select tool: a tap selects, a drag moves the step, two fingers pinch it,
  // Alt-drag turns and scales it about its centre, a double tap puts a photo back to covering the stage
  const selectDown = (e, units) => {
    const { doc, photos, scale } = latest.current;

    // another finger joins the gesture that is running
    if(gesture.current) return gesture.current.g.down(e.pointerId, units);

    // the handles of a multiple selection: a corner scales about the opposite corner, the round one turns about the centre
    if(!latest.current.auto && latest.current.group.length && latest.current.groupBox) {
      const box = latest.current.groupBox;
      const set = handleSet(box, scale, handlePx);
      const grip = hitHandle(set, units, (handlePx / 2 + (coarse ? 6 : 3)) / scale);

      if(grip) {
        const bases = membersOf(latest.current);

        hdrag.current = grip.kind === 'rotate' ? { group: true, kind: 'rotate', bases, box, centre: set.centre, down: units } : { group: true, kind: 'scale', bases, box, pivot: set.outline[(grip.index + 2) % 4], down: units };

        return;
      }
    }

    // a handle of the selection comes before anything under it: a corner scales
    // about the opposite corner, the round one turns about the centre (E113)
    if(!previewing && editStep) {
      const set = (() => {
        const o = outlineOf(doc, editStep.id, { photos: hash => photos[hash], page, upTo: scrubbed ? shown : undefined, clipped: true });

        return o && handleSet(o, scale, handlePx);
      })();
      const grip = set && hitHandle(set, units, (handlePx / 2 + (coarse ? 6 : 3)) / scale);
      const base = grip && matrixOf(doc, editStep.id, { page, upTo: scrubbed ? shown : undefined });

      if(grip && base) {
        hdrag.current = grip.kind === 'rotate' ? { kind: 'rotate', id: editStep.id, base, centre: set.centre, down: units } : { kind: 'scale', id: editStep.id, base, pivot: set.outline[(grip.index + 2) % 4], down: units };

        return;
      }
    }

    // a vertex or handle of the selected shape comes before anything under it
    const parsed = !previewing && editStep?.op === 'shape' ? verticesOf(editStep) : null;

    if(parsed) {
      const m = matrixOf(doc, editStep.id, { page });
      const hit = m && hitVertex(geometry(parsed, m), units, VERTEX_PX / scale);

      if(hit) return pickVertex(e, hit, parsed, m, units, editStep);

      // a double tap on an edge of the selected shape adds a corner there
      const edge = m && onEdge(parsed, m, units);
      const tap = lastTap.current;

      if(edge && tap.id === 'edge:' + editStep.id && e.timeStamp - tap.time < DOUBLE_TAP_MS && Math.hypot(units[0] - tap.at[0], units[1] - tap.at[1]) < DOUBLE_TAP_PX / scale) {
        lastTap.current = { time: 0, id: null, at: null };
        addCorner(editStep, parsed, edge);

        return;
      }

      if(edge) lastTap.current = { time: e.timeStamp, id: 'edge:' + editStep.id, at: units };
    }

    const id = hitTest(doc, units, { photos: hash => photos[hash], tolerance: TAP_PX / scale, page, upTo: scrubbed ? shown : undefined });
    const shapeM = parsed && matrixOf(doc, editStep.id, { page });

    // a drag on the empty stage, or with Shift, selects the corners of the selected shape inside a rectangle
    if(shapeM && (e.shiftKey || !id)) {
      lasso.current = { from: units, add: e.shiftKey, base: latest.current.vsels, moved: false, geo: geometry(parsed, shapeM) };

      return;
    }

    // Shift toggles a step in the selection; a press on the empty stage (or Shift on it) starts a
    // rectangle round steps; a press on one of several selected steps carries them all
    if(!auto) {
      const held = latest.current.group;
      const base = held.length ? held : latest.current.selected ? [latest.current.selected] : [];
      const box = latest.current.groupBox;
      const more = e.shiftKey || latest.current.addMode; // Shift, or the select-several button
      const inBox = !id && !more && held.length > 0 && box && insideQuad(units, box); // empty stage inside the box of the group

      if(id && more) return setGroup(base.includes(id) ? base.filter(b => b !== id) : [...base, id]);

      if(!id && !inBox) {
        lasso.current = { objects: true, from: units, add: more, base, moved: false };

        return;
      }

      if(inBox || held.includes(id)) {
        const at = { photos: hash => photos[hash], page, upTo: scrubbed ? shown : undefined };
        const m = inBox ? [1, 0, 0, 1, 0, 0] : matrixOf(doc, id, at);

        if(!m) return;

        const g = createGesture(m, { slop: SLOP_PX / scale });

        g.down(e.pointerId, units, { alt: e.altKey, centre: inBox ? [(box[0][0] + box[2][0]) / 2, (box[0][1] + box[2][1]) / 2] : centreOf(doc, id, at) });
        gesture.current = { g, id: id ?? held[0], base: m, box, group: membersOf(latest.current) };

        return;
      }
    }

    setSelected(id);

    if(!id) return;

    const step = findStep(doc, id).step;
    const tap = lastTap.current;

    if(!previewing && step.op === 'photo' && tap.id === id && e.timeStamp - tap.time < DOUBLE_TAP_MS && Math.hypot(units[0] - tap.at[0], units[1] - tap.at[1]) < DOUBLE_TAP_PX / scale) {
      lastTap.current = { time: 0, id: null, at: null };

      dispatch({ type: 'setMatrix', id, m: [1, 0, 0, 1, 0, 0] }); // back to covering the stage

      return;
    }

    lastTap.current = { time: e.timeStamp, id, at: units };

    const m = matrixOf(doc, id, { page, upTo: scrubbed ? shown : undefined });

    if(!m) return;

    const g = createGesture(m, { slop: SLOP_PX / scale });

    g.down(e.pointerId, units, { alt: e.altKey, centre: centreOf(doc, id, { photos: hash => photos[hash], page, upTo: scrubbed ? shown : undefined }) });
    gesture.current = { g, id };
  };

  // shape tool: a press adds a vertex (or closes the shape on the first one),
  // dragging pulls its handle
  const setDraft = next => {
    latest.current.shape = next;
    setShape(next);
  };
  // --- text boxes (E91, E93) ---

  const measureFor = bold => (text, font, size) => measureText(text, font, size, bold);

  // a tap with the text tool: end the box being typed in; else edit the box under the tap, else make a new one there
  // a corner of the selected text box, in the text tool: dragging it changes the box (its width,
  // the text wraps again), not the text. Claimed before the stage takes the focus, so typing goes on.
  const claimCorner = (e, units) => {
    const { doc, photos, scale, page: at, editStep: current, previewing: preview, tool: now } = latest.current;

    if(now !== 'text' || preview || current?.op !== 'text') return false;

    const o = outlineOf(doc, current.id, { photos: hash => photos[hash], page: at });
    const set = o && handleSet(o, scale, handlePx);
    const grip = set && hitHandle(set, units, (handlePx / 2 + (coarse ? 6 : 3)) / scale);
    const m = matrixOf(doc, current.id, { page: at });

    if(grip?.kind !== 'corner' || !m || !invert(m)) return false;

    tdrag.current = { id: current.id, base: current, m, index: grip.index };

    return true;
  };

  // the typing field lies over the box and its corner handles: a press on one reaches here
  const gripFromField = e => {
    const svg = document.querySelector('.wb-editor-stage svg.wb-editor-overlay');
    const units = svg && eventUnits(svg, e);

    if(units && claimCorner(e, units)) {
      e.preventDefault();
      svg.setPointerCapture?.(e.pointerId);
    }
  };

  const textDown = units => {
    const { doc, photos, scale, pageId, color: ink, page: at } = latest.current;

    if(latest.current.typing) return finishText();

    const hit = hitTest(doc, units, { photos: hash => photos[hash], tolerance: TAP_PX / scale, page: at, ops: ['text'] });

    if(hit) {
      setSelected(hit);
      setTyping(hit);

      return;
    }

    const id = unique(new Set(allIds(doc)));
    const size = 64;
    const w = 600;
    const x = Math.min(Math.max(0, units[0] - w / 2), 1000 - w);
    const y = Math.min(Math.max(0, units[1]), 1000 - size * 1.2);

    dispatch({ type: 'addText', id, page: pageId, text: '', lines: [''], m: [1, 0, 0, 1, x, y], w, h: boxHeight(1, size), font: 'sans', size, color: ink, align: 'start' });
    setSelected(id);
    setTyping(id);
  };

  // the box being typed in is done: an empty one is discarded
  const finishText = () => {
    const { typing: id, doc } = latest.current;

    if(!id) return;

    latest.current.typing = null;
    setTyping(null);

    const step = findStep(doc, id)?.step;

    if(!step || step.text.trim() === '') {
      if(step) remove(id);

      return;
    }

    setTool('select');
  };

  // new text for the box being typed in: re-wrapped and re-measured
  const changeText = (patch, key) => {
    const { doc, typing: id, editStep: current } = latest.current;
    const step = findStep(doc, id ?? current?.id)?.step;

    if(step?.op !== 'text') return;

    const next = { ...step, ...patch };
    const { lines, h } = layout(next, measureFor(next.bold));

    dispatch({ type: 'updateText', id: step.id, patch: { ...patch, lines, h }, keyed: key ?? Object.keys(patch)[0] });
  };

  // magic wand (docs/WAND.md A3): taps build a selection and nothing in the document changes until an
  // action applies it. A tap sends all taps so far as a select step (about a second); the three
  // candidate masks come back as outlines and are drawn over the photo, the taps marked + and -.
  const wandDown = (e, units) => {
    const { doc, photos, scale, editStep: step, page: at } = latest.current;

    if(wand.current?.applying) return;

    const id = step?.op === 'photo' ? step.id : hitTest(doc, units, { photos: hash => photos[hash], tolerance: TAP_PX / scale, page: at, ops: ['photo'] });
    const photo = id && findStep(doc, id).step;

    if(!photo) return;

    setSelected(id);

    if(latest.current.refining.includes(id)) return setAnnounce(tr('editor.announce.refining')); // its exact cut is still being made

    const corners = outlineOf(doc, id, { photos: hash => photos[hash], page: at });
    // the photo is drawn as a square window into its image; the server works on the whole image
    const info = photos[photo.photo];
    const frame = info && { width: info.width, height: info.height, crop: photo.crop };
    const uv = corners && imagePoint(corners, units, frame);

    if(!uv) return;

    // a photo clipped before the wand (by hand, or a background removal): the wand works inside the clip
    const manual = () => {
      const geo = clipPolygonsOf(latest.current.doc, id);

      return geo && regionOf(corners, geo.polys, frame);
    };
    // the image the photo shows now, not its original: a second action builds on the first (an
    // Erase on a filled hole must not bring back what Take out took)
    const run = wand.current?.id === id ? wand.current : { id, photo: photo.photo, clip: photo.clip, points: [], taps: [], region: manual() };
    // excluding needs something to exclude from: until a tap added something, every tap adds
    const label = (e?.altKey || wandMode === 'sub') && run.points.some(p => p[2] === 1) ? 0 : 1;

    run.points = [...run.points, [uv[0], uv[1], label]];
    run.taps = [...run.taps, { at: units, label }];
    wand.current = run;
    setWandSel(s => ({ ...(s?.id === id ? s : { id, candidates: [], output: null, pick: null }), taps: run.taps }));
    wandSelect(run);
  };
  // the select step for the run's taps; a newer tap aborts it
  const wandSelect = run => {
    run.controller?.abort();
    run.controller = new AbortController();

    const { signal } = run.controller;
    const at = run.taps.at(-1).at;

    setBusyAt({ x: at[0], y: at[1] });

    fetch('/api/segment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ photo: run.photo, points: run.points, region: run.region ?? undefined }), signal })
      .then(res =>
        res.ok
          ? readLines(res.body, event => {
              if(event.event === 'progress') return setBusyAt(b => b && { ...b, percent: event.percent });
              if(event.event !== 'result') return;
              // a failed select leaves nothing selected, so no action works on an older outline
              if(!event.ok) {
                run.candidates = [];
                run.pick = null;
                setWandSel(s => s?.id === run.id && { ...s, candidates: [], pick: null });

                return setAnnounce(tr('editor.announce.wandFailed'));
              }

              run.candidates = event.candidates ?? [];
              run.output = event.output;
              run.pick = defaultPick(run.candidates, WAND_MAX_COVER);
              setWandSel({ id: run.id, taps: run.taps, candidates: run.candidates, output: run.output, pick: run.pick });
              setAnnounce(tr(run.pick === null ? 'editor.announce.wandNothing' : 'editor.announce.wand'));
            })
          : setAnnounce(tr('editor.announce.wandFailed')),
      )
      .catch(() => {})
      .finally(() => run.controller?.signal === signal && setBusyAt(null));
  };
  // Cut out, instantly (docs/WAND.md A7 W1): the picked outline becomes the photo's clip now, as one undo step, and the exact cut is
  // made in the background. -> true when it was done this way, false when there was no outline to clip with (the old, waiting way)
  const instantCut = run => {
    const { id } = run;
    const { doc, photos: info, page: here } = latest.current;
    const step = findStep(doc, id)?.step;
    const pinfo = step && info[step.photo];
    const m = step && matrixOf(doc, id, { page: here });

    if(!step || !pinfo || !m) return false;

    let polygon = null;

    if(run.polygon) polygon = outlinesToStage(run.polygon, pinfo, step.crop, m);
    else {
      const corners = outlineOf(doc, id, { photos: hash => info[hash], page: here });
      const candidate = (run.candidates ?? []).find(c => c.index === run.pick);

      polygon = corners && candidate && resultPolygon({ event: 'result', ok: true, output: run.output, outlines: [{ polygons: candidate.polygons }] }, corners, step.crop);
    }

    const several = Array.isArray(polygon?.[0]?.[0]);

    if(!polygon || (several ? polygon.length < 1 : polygon.length < 3)) return false;

    const clip = unique(new Set(allIds(doc)));
    const body = run.polygon ? { photo: run.photo, polygon: run.polygon, action: 'cut', fill: wandFill } : { photo: run.photo, points: run.points, region: run.region ?? undefined, pick: run.pick, action: 'cut', fill: wandFill };

    dispatch({ type: 'clipPolygon', id, polygon, shape: clip, style: { color: latest.current.color, width: 1 }, wand: true });
    setHist(history.seal);
    setSelected(id);
    setTool('select');
    track('wand-apply', { action: 'cut', instant: true, tool: latest.current.tool, taps: run.points.length, fill: wandFill });
    setAnnounce(tr('editor.announce.cutOutNow'));
    wandReset();
    refineAdd({ id, photo: run.photo, clip, body });

    return true;
  };
  // the exact cuts are made two at a time, in the order they were asked for
  const refineAdd = job => {
    refineQueue.current ??= createQueue(job => refineRunRef.current(job), { onChange: () => setRefining([...refineJobs.current.keys(), ...queued.current.map(j => j.id)]) });
    queued.current.push(job);
    refineQueue.current.add(job);
  };
  const queued = useRef([]);
  const refineEnd = id => {
    refineJobs.current.delete(id);
    queued.current = queued.current.filter(j => j.id !== id);
    setRefining([...refineJobs.current.keys(), ...queued.current.map(j => j.id)]);
  };
  // one job: ask the server for the exact cut, then put it in the place of the photo (W3)
  const refineRun = async job => {
    if(!queued.current.includes(job)) return; // dropped while it waited

    queued.current = queued.current.filter(j => j !== job);

    const controller = new AbortController();
    const { signal } = controller;
    const got = {};
    let failed = false;

    refineJobs.current.set(job.id, { controller, job });
    setRefining([...refineJobs.current.keys(), ...queued.current.map(j => j.id)]);

    try {
      const res = await fetch('/api/segment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(job.body), signal });

      if(res.ok) await readLines(res.body, event => (event.event === 'derived' ? (got[event.role] = event.record) : event.event === 'failed' || (event.event === 'result' && !event.ok) ? (failed = true) : null));
      else failed = true;

      if(signal.aborted) return;
      if(failed || !got.cut) return setAnnounce(tr('editor.announce.refineFailed'));

      const info = await arrived(got.cut, true);

      // undone, replaced or clipped again meanwhile: the result no longer fits
      if(signal.aborted || !canRebase(latest.current.doc, job)) return;

      setPhotos(old => ({ ...old, [got.cut.hash]: info }));

      // the piece keeps whatever the user did with it meanwhile (replacePhoto leaves the matrix, opacity and order alone); the
      // temporary clip goes, the exact cut has its own soft edge
      dispatch({ type: 'replacePhoto', id: job.id, hash: got.cut.hash, wand: true, refine: true });
      dispatch({ type: 'unclip', id: job.id, wand: true, refine: true });
      fadeIn(job.id);
      await fitBox(job.id, got.cut, info, { wand: true, refine: true }).catch(() => {});
      setHist(history.seal);
      setAnnounce(tr('editor.announce.refined'));
    } catch {
      if(!signal.aborted) setAnnounce(tr('editor.announce.refineFailed'));
    } finally {
      refineEnd(job.id);
    }
  };
  const refineRunRef = useRef();

  refineRunRef.current = (...args) => refineRun(...args);
  // apply the selection (docs/WAND.md A5), the chosen candidate at full size. Cut out: the photo becomes
  // the cut. Take out: a copy right above it holds the cut and the photo itself gets the hole filled.
  // Erase: the photo gets the hole filled. Without `fill` the hole stays transparent. One undo step;
  // the photo is guarded like a background removal (E128) while it runs
  const wandApply = action => {
    const run = wand.current;

    if(!run || run.applying || !(run.polygon || Number.isInteger(run.pick)) || findStep(latest.current.doc, run.id)?.step.photo !== run.photo) return;
    if(latest.current.refining.includes(run.id)) return setAnnounce(tr('editor.announce.refining'));

    // Cut out is shown at once and made exact in the background (docs/WAND.md A7)
    if(action === 'cut' && instantCut(run)) return;

    const { id } = run;

    run.controller?.abort();
    run.controller = new AbortController();
    run.applying = action;

    const { signal } = run.controller;
    const at = run.taps.at(-1)?.at ?? [500, 500];
    const got = {};
    const need = { cut: ['cut'], take: ['cut', 'rest'], erase: ['rest'] }[action];
    let failed = false;

    setCutting(id);
    setBusyAt({ x: at[0], y: at[1], label: tr('editor.busy.' + action) });

    fetch('/api/segment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(run.polygon ? { photo: run.photo, polygon: run.polygon, action, fill: wandFill } : { photo: run.photo, points: run.points, region: run.region ?? undefined, pick: run.pick, action, fill: wandFill }), signal })
      .then(res =>
        res.ok
          ? readLines(res.body, event => {
              if(event.event === 'progress') setBusyAt(b => b && { ...b, percent: event.percent * SERVER_SHARE });
              else if(event.event === 'derived') got[event.role] = event.record;
              else if(event.event === 'failed' || (event.event === 'result' && !event.ok)) failed = true;
            })
          : (failed = true),
      )
      .then(() => {
        if(signal.aborted) return;
        if(failed || need.some(role => !got[role])) return setAnnounce(tr(action === 'cut' ? 'editor.announce.wandFailed' : 'editor.announce.takeOutFailed'));

        return Promise.all(need.map(role => arrived(got[role], true))).then(infos => {
          const { doc: now } = latest.current;
          const info = Object.fromEntries(need.map((role, i) => [role, infos[i]]));

          if(signal.aborted || !findStep(now, id)) return;
          if(action === 'take' && now.pages[findStep(now, id).page].steps.length > LIMITS.steps - 2) return setAnnounce(tr('editor.announce.takeOutFailed'));

          setPhotos(old => ({ ...old, ...Object.fromEntries(need.map(role => [got[role].hash, info[role]])) }));

          // the box fit arrives later but belongs to the same undo step: seal only after it
          let fitted = null;

          if(action === 'take') {
            const taken = new Set(allIds(now));
            const copy = unique(taken);

            taken.add(copy);
            dispatch({ type: 'duplicatePhoto', id, ids: [copy, unique(taken)], offset: 0, wand: true, group: id });
            dispatch({ type: 'replacePhoto', id: copy, hash: got.cut.hash, wand: true, group: id });
            dispatch({ type: 'replacePhoto', id, hash: got.rest.hash, wand: true, group: id });
            fitted = fitBox(copy, got.cut, info.cut, { wand: true, group: id });
            setSelected(copy);
            // the taken-out subject is meant to be moved: the select tool, with it in hand
            setTool('select');
            fadeIn(copy);
          } else {
            dispatch({ type: 'replacePhoto', id, hash: got[need[0]].hash, wand: true, group: id });

            if(action === 'cut') fitted = fitBox(id, got.cut, info.cut, { wand: true, group: id });

            fadeIn(id);

            // the cut subject is meant to be moved (a selection box on it invites that, and a tap with
            // the wand still active would start a new run): the select tool. After an erase the photo
            // is what it was and the next thing to erase is the likely one: the wand stays
            if(action === 'cut') (setSelected(id), setTool('select'));
          }

          // which tool the user goes to next is in the events that follow; this says what was applied
          track('wand-apply', { action, tool: latest.current.tool, taps: run.points.length, fill: wandFill });

          Promise.resolve(fitted)
            .catch(() => {})
            .then(() => setHist(history.seal));
          setAnnounce(tr({ cut: 'editor.announce.cutOut', take: wandFill ? 'editor.announce.takenOut' : 'editor.announce.takenOutHole', erase: wandFill ? 'editor.announce.erased' : 'editor.announce.erasedHole' }[action]));
          wandReset();
        });
      })
      .catch(() => {})
      .finally(() => {
        if(wand.current === run) run.applying = null;

        setCutting(c => (c === id ? null : c));

        if(run.controller?.signal === signal) setBusyAt(null);
      });
  };
  // a new image for photo step `id`: its visible part becomes the selection box
  const fitBox = (id, record, info, flags) => {
    const crop = findStep(latest.current.doc, id)?.step.crop;

    return visibleBox(info, crop).then(box => {
      if(box && findStep(latest.current.doc, id)?.step.photo === record.hash) dispatch({ type: 'setBox', id, box, ...flags });
    });
  };
  // the sharp image replaced the quick one: let it fade in, so the swap is noticed
  const fadeIn = id =>
    requestAnimationFrame(() => {
      const el = document.querySelector(`.wb-editor-stage [data-step="${id}"]`);

      if(el) (el.classList.remove('wb-fresh'), void el.getBoundingClientRect(), el.classList.add('wb-fresh'), el.addEventListener('animationend', () => el.classList.remove('wb-fresh'), { once: true }));
    });
  // the image of a derived upload: the quick one is shown as it is, the final one is loaded
  // first with the ring following the bytes, so the swap is instant
  const arrived = async (record, final) => {
    const info = photoInfo(record);

    if(!final) return info;

    try {
      return { ...info, href: await fetchImage(info.href, f => setBusyAt(b => b && { ...b, percent: 100 * (SERVER_SHARE + (1 - SERVER_SHARE) * f) })) };
    } catch {
      return info;
    }
  };
  // remove the background (E127): the server streams the cut twice, quick then sharp;
  // each is a new image for the same photo step, one undo step in all
  // stop the running removal; what arrived so far stays (it is on the undo stack)
  const cancelJob = () => {
    for(const { controller } of refineJobs.current.values()) controller.abort();

    queued.current = [];
    refineQueue.current?.drop(() => true);
    cutRun.current?.abort();
    cutRun.current = null;
    wand.current?.controller?.abort();
    setCutting(null);
    setBusyAt(null);
    setAnnounce(tr('editor.announce.jobCancelled'));
  };

  // a tool of a group becomes the face of its button
  useEffect(() => {
    const slot = slotOf(tool);

    if(slot?.members.length > 1) setGroupLast(last => (last[slot.id] === tool ? last : { ...last, [slot.id]: tool }));
  }, [tool]);

  // the photo being worked on is gone (undone away): nothing to wait for
  useEffect(() => {
    if(cutting !== null && !findStep(hist.present.doc, cutting)) cancelJob();

    // a photo deleted while its exact cut is made: the job goes with it
    for(const [id, { controller }] of refineJobs.current) if(!findStep(hist.present.doc, id)) controller.abort();
  }, [cutting, hist]);

  // the piece whose exact cut is being made pulses a little (static/css/layout.css .wb-refining)
  useEffect(() => {
    for(const el of document.querySelectorAll('.wb-editor-stage .wb-refining')) if(!refining.includes(el.dataset.step)) el.classList.remove('wb-refining');
    for(const id of refining) document.querySelector(`.wb-editor-stage [data-step="${id}"]`)?.classList.add('wb-refining');
  });

  // the subjects the server found become the photo's clip: one photo, one outline each
  const clipToSubjects = (id, event, info) =>
    // once the editor has drawn the new picture
    setTimeout(() => {
      const { doc: now, page: here } = latest.current;
      const at = findStep(now, id);
      const m = at && matrixOf(now, id, { page: here });
      const polygon = at?.step.photo === event.record.hash && outlinesToStage(event.outlines, info, at.step.crop, m);

      if(polygon) dispatch({ type: 'clipPolygon', id, polygon, shape: unique(new Set(allIds(now))), style: { color: latest.current.color, width: 1 }, cutout: true });
    }, 60);
  const removeBackground = async given => {
    const { editStep, readOnly } = latest.current;
    // a photo tapped with the background tool, else the selected one (the context bar's button)
    const step = typeof given === 'string' ? findStep(latest.current.doc, given)?.step : editStep;

    if(readOnly || step?.op !== 'photo') return;

    const id = step.id;

    cutRun.current?.abort();
    cutRun.current = new AbortController();

    const { signal } = cutRun.current;

    setCutting(id);

    const { doc, photos: info, page: here } = latest.current;
    const corners = outlineOf(doc, id, { photos: hash => info[hash], page: here });

    if(corners) setBusyAt({ x: corners.reduce((sum, c) => sum + c[0], 0) / 4, y: corners.reduce((sum, c) => sum + c[1], 0) / 4 });

    const loading = [];
    let made = false;

    try {
      const res = await fetch('/api/cutout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ photo: step.photo, quality: serverQuality(latest.current.cutQuality) }), signal });

      if(!res.ok) throw new Error('cutout');

      await readLines(res.body, event => {
        if(event.event === 'progress') setBusyAt(b => b && { ...b, percent: event.percent * SERVER_SHARE });
        else if(event.event === 'derived') {
          made = true;
          loading.push(
            arrived(event.record, event.phase !== 'preview').then(info => {
              if(signal.aborted) return;

              setPhotos(old => ({ ...old, [event.record.hash]: info }));
              dispatch({ type: 'replacePhoto', id, hash: event.record.hash, cutout: true });
              fitBox(id, event.record, info, { cutout: true });
              clipToSubjects(id, event, info);

              if(event.phase === 'preview') setBusyAt(b => b && { ...b, label: tr('editor.busy.refining') });
              else fadeIn(id);
            }),
          );
        } else if(event.event === 'error') setAnnounce(tr('editor.announce.cutoutFailed'));
      });
      await Promise.all(loading);

      // the subjects are there to be moved or split: the select tool with the photo in hand (the
      // background tool would just remove another background)
      if(made && !signal.aborted && latest.current.tool === 'cutout') (setSelected(id), setTool('select'));

      track('wand-apply', { action: 'cutout', tool: latest.current.tool, ok: made });
    } catch {
      if(!signal.aborted) setAnnounce(tr('editor.announce.cutoutFailed'));
    } finally {
      if(cutRun.current?.signal === signal) (setCutting(null), setBusyAt(null));
    }
  };
  // the background tool (in the wand's group): a tap on a photo removes its background
  const cutoutDown = units => {
    const { doc, photos, scale, readOnly, page: at } = latest.current;
    const id = !readOnly && hitTest(doc, units, { photos: hash => photos[hash], tolerance: TAP_PX / scale, page: at, ops: ['photo'] });

    if(!id) return;

    setSelected(id);
    removeBackground(id);
  };
  // take the last tap back (and select again), or forget the selection when it was the only tap
  const wandUndoTap = () => {
    const run = wand.current;

    if(!run?.points.length || run.applying) return;

    run.points = run.points.slice(0, -1);
    run.taps = run.taps.slice(0, -1);

    if(!run.points.length) return wandReset();

    setWandSel(s => s && { ...s, taps: run.taps });
    wandSelect(run);
  };
  // forget the selection; the document is not touched
  // a new selection starts adding again (docs/WAND.md A2)
  const wandReset = () => {
    wand.current?.controller?.abort();
    wand.current = null;
    wire.current = null;
    setWandSel(null);
    setWireSel(null);
    setWandMode('add');
    setBusyAt(null);
  };
  // smaller / larger: the next candidate by the share of the photo it covers, at once (all three
  // came with the select step)
  const wandOrder = run => (run?.candidates ?? []).filter(c => c.polygons?.length).sort((a, b) => a.coverage - b.coverage).map(c => c.index);
  const wandStep = delta => {
    const run = wand.current;
    const order = wandOrder(run);
    const next = order[order.indexOf(run?.pick) + delta];

    if(!run || run.applying || next === undefined) return;

    run.pick = next;
    setWandSel(s => s && { ...s, pick: next });
  };

  // --- magnetic lasso (docs/WAND.md 0): clicks set anchors, the path between two of them follows the
  // edges of the photo. Closing it makes the same kind of selection as the wand, applied by the
  // same Cut out / Take out / Erase (a `polygon` in place of `points`)
  const WIRE_SNAP = 6; // px of the working copy: a click snaps to the strongest edge this close
  const WIRE_CLOSE_PX = 12; // screen px: a click this close to the first anchor closes the outline

  // the working copy of the photo the lasso follows: its edge cost
  const wireWork = async href => {
    const img = new Image();

    img.src = href;
    await img.decode();

    const { w, h } = workSize(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');

    canvas.width = w;
    canvas.height = h;

    const g = canvas.getContext('2d', { willReadFrequently: true });

    g.drawImage(img, 0, 0, w, h);

    return { cost: edgeCost(g.getImageData(0, 0, w, h).data, w, h), w, h, source: 'local' };
  };
  // The server's edge map (CLAHE, edge-aware smoothing, Sobel and Canny through opencv-imgproc) replaces
  // the plain Sobel as soon as it arrives; the lasso is usable at once with the local one and keeps it
  // when the server has no tool or is slow. The new cost is used from the next anchor on.
  const wireEdges = run => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 25000);

    fetch(`/api/edges/${run.photo}?size=${LASSO_SIZE}`, { signal: stop.signal })
      .then(res => (res.ok ? res.blob() : Promise.reject(new Error('edges ' + res.status))))
      .then(async blob => {
        const url = URL.createObjectURL(blob);

        try {
          const img = new Image();

          img.src = url;
          await img.decode();

          // drawn at the size of the local copy, so both cost maps share one grid
          const { w, h } = run.work;
          const canvas = document.createElement('canvas');

          canvas.width = w;
          canvas.height = h;

          const g = canvas.getContext('2d', { willReadFrequently: true });

          g.drawImage(img, 0, 0, w, h);

          if(wire.current !== run) return;

          const { data } = g.getImageData(0, 0, w, h);

          // a map without edges (the tool failed, or wrote zeros) would leave the lasso with straight lines
          if(!edgeMapUsable(data, w, h)) return;

          run.work = { ...run.work, cost: costFromEdgeMap(data, w, h), source: 'opencv' };
          setWireSel(s => (s && s.id === run.id ? { ...s, source: 'opencv' } : s));

          if(run.anchors.length && !wand.current) wireSeed(run);
        } finally {
          URL.revokeObjectURL(url);
        }
      })
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  };
  const wireShow = (run, live = null, closed = false) => setWireSel({ id: run.id, segments: run.segments, live, anchors: run.stage, size: run.work && { w: run.work.w, h: run.work.h }, source: run.work?.source ?? 'local', closed });
  // the pixel of the working copy under the stage point, snapped to an edge; null outside the photo
  const wirePixel = (run, units) => {
    const { doc, photos, page: at } = latest.current;
    const corners = outlineOf(doc, run.id, { photos: hash => photos[hash], page: at });
    const uv = corners && clampedImagePoint(corners, units, run.frame);

    return uv && run.work && uv.every(Number.isFinite) ? snap(run.work.cost, run.work.w, run.work.h, [uv[0] * run.work.w - 0.5, uv[1] * run.work.h - 0.5], WIRE_SNAP) : null;
  };
  // The shortest-path tree of the last anchor grows a few milliseconds per frame (Intelligent
  // Scissors, lasso.js createWire): the line to the pointer is a look-up in it, so the pointer may go
  // as far as it likes and no move or click ever waits for a search
  const WIRE_SLICE_MS = 6;
  const WIRE_MAX_ANCHORS = 250; // an outline with more points than that is closed by hand
  const WIRE_LOAD_MS = 15000; // the photo and its cost map must be ready by then

  // Nothing in the lasso may leave the editor in a bad state: whatever goes wrong inside a handler,
  // the lasso starts over and says so; the document, the selection of the editor and the undo stack
  // are not touched (the lasso changes none of them until an action is applied)
  const wireGuard = fn => {
    try {
      return fn();
    } catch {
      wireReset();
      setAnnounce(tr('editor.announce.wandFailed'));
    }
  };
  const wireSeed = run => {
    cancelAnimationFrame(run.grow);
    run.tree = createWire(run.work.cost, run.work.w, run.work.h, run.anchors.at(-1));

    const tick = () => {
      run.grow = 0;

      if(wire.current !== run || run.tree.finished) return;

      try {
        run.tree.step(WIRE_SLICE_MS);
      } catch {
        return wireReset();
      }

      run.grow = requestAnimationFrame(tick);
    };

    run.grow = requestAnimationFrame(tick);
  };
  const wireDown = (e, units) => {
    const { doc, photos, scale, editStep: step, page: at } = latest.current;

    if(wand.current) return; // a closed outline: Clear first

    const id = wire.current?.id ?? (step?.op === 'photo' ? step.id : hitTest(doc, units, { photos: hash => photos[hash], tolerance: TAP_PX / scale, page: at, ops: ['photo'] }));
    const photo = id && findStep(doc, id).step;
    const info = photo && photos[photo.photo];

    if(!photo || !info?.href) return;

    setSelected(id);

    const run = wire.current ?? { id, photo: photo.photo, frame: { width: info.width, height: info.height, crop: photo.crop }, work: null, anchors: [], stage: [], segments: [], aim: null };

    if(!wire.current) {
      wire.current = run;
      run.loading = Promise.race([wireWork(info.href), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), WIRE_LOAD_MS))]).then(work => ((run.work = work), wireEdges(run), work)).catch(() => {
        if(wire.current === run) wireReset();
        setAnnounce(tr('editor.announce.wandFailed'));
      });
    }

    run.loading.then(() => {
      if(wire.current !== run || !run.work) return;

      try {

      const first = run.stage[0];

      if(run.anchors.length >= 3 && Math.hypot(units[0] - first[0], units[1] - first[1]) < WIRE_CLOSE_PX / latest.current.scale) return wireClose();

      if(run.anchors.length >= WIRE_MAX_ANCHORS) return setAnnounce(tr('editor.announce.lassoMax'));

      const p = wirePixel(run, units);

      if(!p) return;

      const last = run.anchors.at(-1);

      if(last && last[0] === p[0] && last[1] === p[1]) return;
      // the part the tree has not reached yet is finished now (at most 150 ms), the rest is a look-up
      if(last) {
        run.tree.finishTo(p, 150);
        run.segments = [...run.segments, run.tree.pathTo(p)];
      }

      run.anchors = [...run.anchors, p];
      run.stage = [...run.stage, units];
      run.aim = null;
      wireSeed(run);
      wireShow(run);
      } catch {
        // whatever went wrong, the lasso starts over; the editor and the work are not touched
        wireReset();
        setAnnounce(tr('editor.announce.wandFailed'));
      }
    });
  };
  // the live line follows the pointer: at most once per frame (the stage reports every coalesced
  // position), a look-up in the tree of the last anchor
  const wireMove = units => {
    const run = wire.current;

    if(!run?.work || !run.anchors.length || wand.current) return;

    run.pointer = units;

    if(run.raf) return;

    run.raf = requestAnimationFrame(() => {
      run.raf = 0;

      if(wire.current !== run || wand.current) return;

      try {
        const p = wirePixel(run, run.pointer);

        if(!p || (run.aim && run.aim[0] === p[0] && run.aim[1] === p[1])) return;

        run.aim = p;
        wireShow(run, run.tree.pathTo(p));
      } catch {
        wireReset();
      }
    });
  };
  // close the outline back to the first anchor and make it the selection
  const wireClose = () => {
    const run = wire.current;

    if(!run?.work || run.anchors.length < 3 || wand.current) return;

    run.tree.finishTo(run.anchors[0], 150);

    const segments = [...run.segments, run.tree.pathTo(run.anchors[0])];
    const polygon = outlineOfSegments(segments, run.work.w, run.work.h);

    if(polygon.length < 3) return setAnnounce(tr('editor.announce.wandNothing'));

    run.segments = segments;
    wand.current = { id: run.id, photo: run.photo, points: [], taps: [], region: null, polygon: [polygon], pick: 0, candidates: [], applying: null };
    wireShow(run, null, true);
    setAnnounce(tr('editor.announce.lasso'));
  };
  // take the last anchor back; the last one forgets the outline
  const wireUndo = () => {
    const run = wire.current;

    if(!run || wand.current) return;
    if(run.anchors.length <= 1) return wandReset();

    run.anchors = run.anchors.slice(0, -1);
    run.stage = run.stage.slice(0, -1);
    run.segments = run.segments.slice(0, -1);
    run.aim = null;
    wireSeed(run);
    wireShow(run);
  };

  wandKeys.current = tool === 'lasso' ? { reset: wandReset, undo: () => wireGuard(wireUndo), close: () => wireGuard(wireClose) } : { reset: wandReset, undo: wandUndoTap };

  // A selection belongs to one photo with one image. When the step is gone (undone, deleted) or shows
  // another image now (an undo of an earlier cut, a replaced photo), the outline would be applied to the
  // wrong picture: it is dropped at once, whichever of the wand or the lasso made it
  useEffect(() => {
    const run = wire.current ?? wand.current;

    if(!run || run.applying) return;

    const found = findStep(doc, run.id);

    if(!found || found.step.photo !== run.photo) {
      wandReset();
      setAnnounce(tr('editor.announce.selectionDropped'));
    }
  }, [doc]);

  // clip tool: with a photo selected, tapping a shape makes it that photo's clip;
  // tapping a photo selects it. Unclip tool: tapping a clipped photo frees it.
  const maskDown = units => {
    // with a photo selected the clip tool draws: a tap acts as before, a closing
    // outline clips, a stroke across the photo cuts it in two (see clipUp)
    if(tool === 'clip' && editStep?.op === 'photo') {
      if(grabClipVertex(units)) return;

      clipStroke.current = { points: [units] };
      setHint('');
      setClipLine([units]);

      return;
    }

    maskTap(units);
  };
  // clip tool, clipped photo: a vertex of the outline is dragged; a tap on an edge adds one (E116)
  const grabClipVertex = units => {
    const { doc, scale, editStep: step } = latest.current;
    const geo = clipPolygonsOf(doc, step.id);

    if(!geo) return false;

    const near = nearestVertex(geo.polys, units, (handlePx * 0.9) / scale);

    if(near) {
      cdrag.current = { id: step.id, polys: geo.polys, poly: near.poly, vertex: near.vertex };

      return true;
    }

    const added = insertOnEdge(geo.polys, units, (handlePx * 0.6) / scale);

    if(!added) return false;

    cdrag.current = { id: step.id, polys: added.polys, poly: added.poly, vertex: added.vertex };
    dispatch({ type: 'setClipPolygons', id: step.id, polygons: added.polys });

    return true;
  };
  // one photo per outline of a clip with several (E122)
  const splitOutlines = () => {
    const { doc, editStep: step } = latest.current;
    const n = outlineCount(doc, step.id);
    const taken = new Set(allIds(doc));
    const ids = Array.from({ length: (n - 1) * 2 }, () => {
      const id = unique(taken);

      taken.add(id);

      return id;
    });

    dispatch({ type: 'splitClip', id: step.id, ids });
  };
  const maskTap = units => {
    const { doc, photos, scale } = latest.current;
    const opts = { photos: hash => photos[hash], tolerance: TAP_PX / scale, page };

    if(tool === 'clip' && editStep?.op === 'photo') {
      const shape = hitTest(doc, units, { ...opts, ops: ['shape'] });

      if(shape) {
        dispatch({ type: 'setClip', id: editStep.id, shape });
        setTool('select');

        return;
      }
    }

    const id = hitTest(doc, units, { ...opts, ops: ['photo'] });

    setSelected(id);

    if(tool === 'unclip' && id && findStep(doc, id).step.clip !== undefined) {
      dispatch({ type: 'unclip', id });
      setTool('select');
    }
  };
  // after a cut, each piece's selection box hugs the content inside its clip (once, here)
  const fitCutBoxes = (step, ids, pieces) => {
    const info = latest.current.photos[step.photo];

    if(!info?.href) return;

    // the cut is in the document once the editor has drawn it
    loadAlpha(info.href).then(map => setTimeout(() => {
      const now = latest.current.doc;
      const [first, second] = [step.id, ids[2]];

      [first, second].forEach((photo, i) => {
        const m = matrixOf(now, photo, { page });
        const back = m && invert(m);

        if(!back || findStep(now, photo)?.step.photo !== step.photo) return;

        const polys = (Array.isArray(pieces[i][0][0]) ? pieces[i] : [pieces[i]]).map(poly => poly.map(q => applyMatrix(back, q)));
        const box = contentBox(map, info, findStep(now, photo).step.crop, polys);

        if(box) dispatch({ type: 'setBox', id: photo, box });
      });
    }, 60));
  };
  // the outlines of the visible pixels of the selected photo while the clip tool is on (docs/EDITOR.md S2.3, cut along the opaque outline)
  const opaque = useRef({ key: '', polys: null });

  useEffect(() => {
    const step = editStep;

    if(tool !== 'clip' || step?.op !== 'photo' || !photos[step.photo]) return;

    const key = `${step.photo}:${JSON.stringify(step.crop ?? null)}`;

    if(opaque.current.key === key) return;

    opaque.current = { key, polys: null };
    visibleOutlines(photoInfo(photos[step.photo]), step.crop).then(polys => {
      if(opaque.current.key === key) opaque.current = { key, polys };
    });
  }, [tool, editStep?.id, editStep?.photo, JSON.stringify(editStep?.crop ?? null)]);
  const clipUp = () => {
    const s = clipStroke.current;
    const { doc, photos, scale, color, size, editStep: step } = latest.current;

    clipStroke.current = null;
    setClipLine(null);

    if(!s || step?.op !== 'photo') return;

    // adding or subtracting an outline is judged against the whole photo, not the part still clipped
    const reference = clipMode !== 'replace' && clipPolygonsOf(doc, step.id) ? outlineOf(doc, step.id, { photos: hash => photos[hash], page }) : photoPolygon(doc, step.id, { photos: hash => photos[hash] });
    const opts = { tap: TAP_PX / scale, reach: CUT_REACH_PX / scale, close: (CLOSE_PX * 2) / scale };
    let found = clipFromStroke(s.points, reference, opts);

    // a clip of several outlines (cut-out, wand): the stroke splits the outline it crosses
    const outlines = clipPolygonsOf(doc, step.id);

    if((found.kind === 'none' || found.kind === 'cut') && outlines?.polys.length > 1) {
      const pieces = cutOutlines(outlines.polys, s.points, opts.reach);

      if(pieces) found = { kind: 'cut', pieces };
    }
    // a cut-out photo is cut where the stroke crosses its visible part, not its bounding box
    else if((found.kind === 'none' || found.kind === 'cut') && !outlines && opaque.current.polys && opaque.current.key === `${step.photo}:${JSON.stringify(step.crop ?? null)}`) {
      const m = matrixOf(doc, step.id, { page });
      const stage = m && opaque.current.polys.map(poly => poly.map(q => applyMatrix(m, q)));
      const pieces = stage && cutOutlines(stage, s.points, opts.reach);

      found = pieces ? { kind: 'cut', pieces } : { kind: 'none' };
    }
    const style = { color, width: Math.max(1, size / 3) };
    const taken = new Set(allIds(doc));
    const fresh = () => {
      const id = unique(taken);

      taken.add(id);

      return id;
    };

    if(found.kind === 'tap') return maskTap(s.points[0]);

    if(found.kind === 'closed') dispatch({ type: 'clipOutline', id: step.id, polygon: found.polygon, mode: clipMode, shape: fresh(), style });
    else if(found.kind === 'cut') {
      const ids = [fresh(), fresh(), fresh()];

      dispatch({ type: 'cutPhoto', id: step.id, pieces: found.pieces, ids, style });
      fitCutBoxes(step, ids, found.pieces);
    }
    else {
      setHint(tr('editor.clip.none'));
      setAnnounce(tr('editor.clip.none'));

      return;
    }

    quiet.current = true;
    setTool('select');
    setAnnounce(tr(found.kind === 'cut' ? 'editor.announce.cut' : 'editor.announce.clipped'));
  };
  // A press on a vertex or handle of the selected shape: it is dragged, with the others
  // selected too when it is one of them; Shift adds it to the selection or takes it out
  const pickVertex = (e, hit, parsed, m, units, step) => {
    const { vsels: now } = latest.current;
    let set = [hit.index];

    if(hit.kind === 'vertex') {
      if(e.shiftKey) set = now.includes(hit.index) ? now.filter(i => i !== hit.index) : [...now, hit.index];
      else if(now.includes(hit.index)) set = [...now.filter(i => i !== hit.index), hit.index];

      setVsels(set);

      if(!set.includes(hit.index)) return; // taken out of the selection: no drag
    }
    else setVsel(hit.index);

    vdrag.current = { hit, base: parsed.vertices, from: units, m, id: step.id, set: hit.kind === 'vertex' ? set : [hit.index] };
  };
  // the point of the selected shape's outline under the pointer: { seg, t } or null
  const onEdge = (parsed, m, units) => {
    const inv = invert(m);
    const local = inv && applyMatrix(inv, units);
    const near = local && nearestOnPath(parsed.vertices, parsed.closed, { x: local[0], y: local[1] });

    if(!near) return null;

    const [x, y] = applyMatrix(m, [near.x, near.y]);

    return Math.hypot(x - units[0], y - units[1]) <= VERTEX_PX / latest.current.scale ? near : null;
  };
  const addCorner = (step, parsed, edge) => {
    dispatch({ type: 'setVertices', id: step.id, vertices: insertVertex(parsed.vertices, edge.seg, edge.t, parsed.closed) });
    setHist(history.seal);
    setVsel(edge.seg + 1);
  };
  // shape tool, no room under way: a corner of the selected shape is dragged (and with
  // Alt an edge gets a corner) instead of starting a new room. -> true when it took the press
  const cornerDown = (e, units) => {
    const { editStep, doc, page, scale, shape } = latest.current;
    const parsed = !previewing && !shape.vertices.length && editStep?.op === 'shape' ? verticesOf(editStep) : null;
    const m = parsed && matrixOf(doc, editStep.id, { page });
    const hit = m && hitVertex(geometry(parsed, m), units, VERTEX_PX / scale);

    if(hit) {
      pickVertex(e, hit, parsed, m, units, editStep);

      return true;
    }

    const edge = m && e.altKey && onEdge(parsed, m, units);

    if(!edge) return false;

    addCorner(editStep, parsed, edge);

    return true;
  };
  // a trapezoid cut-out in the bottom edge of the selected room (or in the edge after the selected corner)
  const makeAlcove = () => {
    const { editStep, doc, page, vsel } = latest.current;
    const parsed = editStep?.op === 'shape' && editStep.closed ? verticesOf(editStep) : null;
    const m = parsed && matrixOf(doc, editStep.id, { page });

    if(!m) return;

    const made = alcove(parsed.vertices, { seg: vsel ?? undefined, step: STEP / Math.hypot(m[0], m[1]) });

    if(!made) {
      setHint(tr('editor.alcove.none'));
      setAnnounce(tr('editor.alcove.none'));

      return;
    }

    dispatch({ type: 'setVertices', id: editStep.id, vertices: made.vertices });
    setHist(history.seal);
    setVsel(made.at);
  };
  const shapeDown = units => {
    const { shape, scale, doc, aid } = latest.current;
    const near = CLOSE_PX / scale;
    const [first] = shape.vertices;

    if(aid) {
      if(shape.vertices.length >= 3 && Math.hypot(units[0] - first.x, units[1] - first.y) <= near) {
        if(canClose(shape.vertices)) return commitShape({ ...shape, closed: true });

        setHint(tr('editor.roomaid.acute'));
        setAnnounce(tr('editor.roomaid.acute'));

        return;
      }

      units = snapVertex(shape.vertices, units);
    }

    const { draft, closed } = press(shape, units, { near });

    if(closed) return commitShape(draft);

    shaping.current = !aid; // the room aid draws straight lines: no handle is pulled
    setDraft(draft);
  };
  const commitShape = draft => {
    const { doc, pageId, color, size, aid } = latest.current;
    const made = shapeStep(draft, unique(allIds(doc)), { color, width: Math.max(1, size / 3) });
    const step = made && aid ? wallOf(made) : made;

    shaping.current = false;
    setDraft(emptyDraft());

    if(step) dispatch({ type: 'addStep', page: pageId, step });
  };

  const move = (e, [x, y]) => {
    if(tool === 'lasso') return wireGuard(() => wireMove([x, y]));

    if(tdrag.current) {
      const d = tdrag.current;
      const local = applyMatrix(invert(d.m), [x, y]);
      const right = d.index === 1 || d.index === 2;
      const bottom = d.index === 2 || d.index === 3;
      const w = Math.min(TEXT_LIMITS.width[1], Math.max(TEXT_LIMITS.width[0], right ? local[0] : d.base.w - local[0]));
      // a fixed-height box follows the corner on both axes, an automatic one only in width
      const h = d.base.fixed ? Math.min(20000, Math.max(Math.max(20, d.base.size), bottom ? local[1] : d.base.h - local[1])) : d.base.h;
      const next = layout({ ...d.base, w, h }, measureFor(d.base.bold));
      const shift = [1, 0, 0, 1, right ? 0 : d.base.w - w, d.base.fixed && !bottom ? d.base.h - next.h : 0];

      return dispatch({ type: 'resizeText', id: d.id, patch: { w, lines: next.lines, h: next.h }, ...(shift[4] || shift[5] ? { m: multiply(d.m, shift) } : {}) });
    }

    if(hdrag.current) {
      const d = hdrag.current;

      if(d.group) {
        const sim = d.kind === 'rotate' ? rotateDrag([1, 0, 0, 1, 0, 0], d.centre, d.down, [x, y]) : scaleDrag([1, 0, 0, 1, 0, 0], d.pivot, d.down, [x, y]);

        commitMatrices(d.bases.map(([id, m]) => [id, multiply(sim, m)]), 'group-handle');
        setFrame(d.box.map(p => applyMatrix(sim, p)));

        return;
      }

      return commitMatrix(d.id, d.kind === 'rotate' ? rotateDrag(d.base, d.centre, d.down, [x, y]) : scaleDrag(d.base, d.pivot, d.down, [x, y]));
    }

    if(cdrag.current) {
      const d = cdrag.current;

      d.polys = d.polys.map((poly, i) => (i === d.poly ? poly.map((q, j) => (j === d.vertex ? [x, y] : q)) : poly));

      return dispatch({ type: 'setClipPolygons', id: d.id, polygons: d.polys });
    }

    if(lasso.current) {
      const l = lasso.current;

      if(Math.hypot(x - l.from[0], y - l.from[1]) > TAP_PX / latest.current.scale) l.moved = true;

      if(l.moved && l.objects) {
        const c = latest.current;
        const [x0, x1] = [Math.min(l.from[0], x), Math.max(l.from[0], x)];
        const [y0, y1] = [Math.min(l.from[1], y), Math.max(l.from[1], y)];
        const inside = selectableIds(c.doc, { page: c.page }).filter(id => {
          const o = outlineOf(c.doc, id, { photos: hash => c.photos[hash], page: c.page, clipped: true });

          return o && o.every(([px, py]) => px >= x0 && px <= x1 && py >= y0 && py <= y1);
        });

        setGroup(l.add ? [...l.base, ...inside.filter(i => !l.base.includes(i))] : inside);
        setMarquee([l.from, [x, y], 'objects']);
      } else if(l.moved) {
        const inside = insideRect(l.geo, [l.from, [x, y]]);

        setVsels(l.add ? [...l.base, ...inside.filter(i => !l.base.includes(i))] : inside);
        setMarquee([l.from, [x, y]]);
      }

      return;
    }

    if(vdrag.current) {
      const d = vdrag.current;
      let to = [x, y];

      // in the room aid a corner stays on the grid
      if(latest.current.aid && latest.current.tool === 'shape' && d.hit.kind === 'vertex') {
        const v = d.base[d.hit.index];
        const at = applyMatrix(d.m, [v.x, v.y]);
        const grid = [at[0] + x - d.from[0], at[1] + y - d.from[1]].map(c => Math.round(c / STEP) * STEP);

        to = [d.from[0] + grid[0] - at[0], d.from[1] + grid[1] - at[1]];
      }

      return dispatch({ type: 'setVertices', id: d.id, vertices: d.set.length > 1 && d.hit.kind === 'vertex' ? dragMany(d.base, d.set, d.m, d.from, to) : dragVertices(d.base, d.hit, d.m, d.from, to, { alt: e.altKey }) });
    }

    if(shaping.current) return setDraft(pull(latest.current.shape, [x, y], { alt: e.altKey }));

    if(clipStroke.current) {
      clipStroke.current.points.push([x, y]);

      return setClipLine(clipStroke.current.points.slice());
    }

    if(gesture.current) {
      const m = gesture.current.g.move(e.pointerId, [x, y]);

      if(m && gesture.current.group) {
        const back = invert(gesture.current.base);
        const delta = back && multiply(m, back);

        if(delta) {
          setFrame(gesture.current.box?.map(p => applyMatrix(delta, p)) ?? null);
          commitMatrices(gesture.current.group.map(([id, base]) => [id, multiply(delta, base)]), 'group-move');
        }
      } else if(m) commitMatrix(gesture.current.id, m);

      return;
    }

    const s = stroke.current;

    if(!s) return;

    const [fx, fy] = s.filter(x, y, e.timeStamp / 1000);

    s.samples.push([fx, fy, e.pointerType === 'mouse' ? 0 : e.pressure, e.timeStamp / 1000]);
    setLive(strokePath(s.samples, latest.current.size, SPACING));
  };

  const up = e => {
    if(tdrag.current) {
      tdrag.current = null;
      setHist(history.seal);

      return;
    }

    if(hdrag.current) {
      hdrag.current = null;
      setHist(history.seal);

      return;
    }

    if(cdrag.current) {
      cdrag.current = null;
      setHist(history.seal);

      return;
    }

    if(vdrag.current) {
      setHist(history.seal);
      vdrag.current = null;

      return;
    }

    if(lasso.current) {
      const l = lasso.current;

      lasso.current = null;
      setMarquee(null);

      if(!l.moved && !l.add) setSelected(null); // a plain tap on the empty stage

      return;
    }

    if(shaping.current) {
      shaping.current = false;

      return;
    }

    if(clipStroke.current) return clipUp();

    if(gesture.current) {
      // the last pointer up ends the gesture: it is one undo step
      if(gesture.current.g.up(e.pointerId) === 0) {
        if(gesture.current.g.moved) setHist(history.seal);

        inserted.current = null;

        gesture.current = null;
      }

      return;
    }

    const s = stroke.current;

    stroke.current = null;
    setLive('');

    if(!s || !s.samples.length) return;

    // few enough points for the limit: widen the spacing until they fit
    let spacing = SPACING;
    let points = resample(s.samples, spacing);

    while(points.length > LIMITS.points) points = resample(s.samples, (spacing *= 1.5));

    // gallery room aid: a stroke from one room into another is a corridor
    if(latest.current.aid) {
      const { doc, pageId, color, page } = latest.current;
      const corridor = corridorOf(s.samples.map(p => [p[0], p[1]]), roomsOf(doc.pages[page]?.steps ?? []));

      if(corridor) {
        dispatch({ type: 'addStep', page: pageId, step: corridorStep(corridor, unique(allIds(doc)), color) });
        setAnnounce(tr('editor.announce.corridor'));

        return;
      }
    }

    const widths = strokeWidths(points, latest.current.size);
    const pts = points.map((p, i) => [round(p[0], 10), round(p[1], 10), round(widths[i], 100)]);
    const { doc, color } = latest.current;

    dispatch({ type: 'addStep', page: latest.current.pageId, step: { op: 'stroke', id: unique(allIds(doc)), pts, color, smooth: true } });
  };

  // the buttons of the context bar: larger, smaller, turn left or right about the
  // centre of the selection, one undo step each (E113)
  const nudgeSelection = kind => {
    const c = latest.current;
    const id = c.selected;

    if(!id || c.previewing) return;

    const sim = nudge(kind, centreOf(c.doc, id, { photos: hash => c.photos[hash], page: c.page }) ?? [500, 500]);

    if(!sim) return;

    transformSelection(id, sim);
    setHist(history.seal);
  };

  // save the page on show as a picture (E125): the same drawing the viewer makes
  const exportAs = async format => {
    if(exporting) return;

    setExporting(true);
    setExportFailed(false);

    try {
      await exportImage(realDoc, { photos: hash => photos[hash] ?? null, page: mode === 'slides' ? slideNow : page }, { format, background: typeof doc.bg === 'string' ? doc.bg : '#ffffff', title: doc.title });
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  };

  // duplicate the selected photo: the copy lands one cascade step down and right,
  // selected, with a clip of its own (E126)
  const duplicateSelection = () => {
    const c = latest.current;
    const id = c.selected;

    if(!id || c.previewing || c.editStep?.op !== 'photo' || c.doc.pages[c.page].steps.length > LIMITS.steps - 2) return;

    const taken = new Set(allIds(c.doc));
    const copy = unique(taken);

    taken.add(copy);
    dispatch({ type: 'duplicatePhoto', id, ids: [copy, unique(taken)] });

    setSelected(copy);
    setHist(history.seal);
  };

  // --- dropper (E133): the next tap on the stage gives its colour to `apply` ---
  const [dropping, setDropping] = useState(false);
  const dropper = useRef(null); // { apply, canvas }

  const startDropper = async apply => {
    const { doc: d, photos: p, page: at, readOnly } = latest.current;

    if(readOnly) return;

    dropper.current = { apply, canvas: null };
    setDropping(true);
    setAnnounce(tr('editor.announce.dropper'));

    const mine = dropper.current;

    try {
      mine.canvas = await sceneCanvas(d, { photos: hash => p[hash] ?? null, page: at }, 1024, /^#[0-9a-f]{6}$/i.test(d.bg ?? '') ? d.bg : '#ffffff');
    } catch {
      if(dropper.current === mine) stopDropper();
    }
  };

  const stopDropper = () => {
    dropper.current = null;
    setDropping(false);
  };

  useEffect(() => {
    if(!dropping) return;

    const down = e => {
      const mine = dropper.current;
      const svg = document.querySelector('.wb-editor-stage svg.wb-editor-overlay');

      if(!mine || !svg?.contains(e.target)) return stopDropper();

      e.preventDefault();
      e.stopPropagation();

      if(!mine.canvas) return;

      const r = svg.getBoundingClientRect();
      const size = mine.canvas.width;
      const x = Math.max(1, Math.min(size - 2, Math.round(((e.clientX - r.left) / r.width) * size)));
      const y = Math.max(1, Math.min(size - 2, Math.round(((e.clientY - r.top) / r.height) * size)));
      const px = mine.canvas.getContext('2d').getImageData(x - 1, y - 1, 3, 3).data;
      const mean = c => Math.round([0, 1, 2, 3, 4, 5, 6, 7, 8].reduce((sum, i) => sum + px[i * 4 + c], 0) / 9);

      mine.apply('#' + [0, 1, 2].map(c => mean(c).toString(16).padStart(2, '0')).join(''));
      stopDropper();
    };
    const key = e => e.key === 'Escape' && (e.stopPropagation(), stopDropper());

    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);

    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [dropping]);

  // --- clipboard (E131) ---
  const pasted = useRef(0); // pastes since the last copy: each lands a little further on

  // copy (or cut) the selected step: its picture, its words and itself
  const copySelected = async cut => {
    const c = latest.current;
    const ids = c.group.length ? c.group : c.selected ? [c.selected] : [];
    const id = ids[0];
    const payload = id && !c.previewing ? copyPayload(c.doc, ids.length > 1 ? ids : id) : null;

    if(!payload) return false;

    pasted.current = 0;

    try {
      const png = ids.length > 1 ? null : await stepImage(c.doc, id, { photos: hash => c.photos[hash], page: c.page }).catch(() => null);

      await writeClipboard({ png, svg: svgFor(payload), html: htmlFor(payload), text: plainFor(payload) });
    } catch {
      setAnnounce(tr('editor.announce.clipboardDenied'));

      return false;
    }

    setAnnounce(tr(cut ? 'editor.announce.cutDone' : 'editor.announce.copied'));

    if(cut && !c.readOnly) (ids.length > 1 ? removeGroup() : remove(id));

    return true;
  };

  // paste what `data` ({ html, text, files }) holds: a step of ours, an image, or words
  const pasteData = async data => {
    const c = latest.current;
    const what = classify(data);

    if(c.readOnly || c.previewing || c.slideInfo) return; // a paste lands at the end of a page: not on a slide
    const { pictures, svgs } = sortFiles(data.files ?? []);

    // files from the desktop (dropped, or copied in the file explorer; some report no type) go like "Add photos"
    if(pictures.length + svgs.length > 0 && feed.current && (!what || what.kind === 'image')) {
      setAnnounce(tr('editor.announce.pasting'));

      try {
        const drawn = await Promise.all(svgs.map(async file => new File([await rasteriseSvg(file)], file.name.replace(/\.svg$/i, '') + '.png', { type: 'image/png' })));

        feed.current([...pictures, ...drawn]);
        setAnnounce(tr('editor.announce.pasted'));
      } catch {
        setAnnounce(tr('editor.announce.pasteFailed'));
      }

      return;
    }

    if(!what) return setAnnounce(tr('editor.announce.pasteNothing'));

    const n = ++pasted.current;

    if(what.kind === 'steps') {
      const items = what.payload.items.filter(item => item.step?.op !== 'photo' || c.photos[item.step.photo]);
      const taken = new Set(allIds(c.doc));

      if(!items.length) return setAnnounce(tr('editor.announce.pasteNothing'));

      const fresh = [];

      for(let i = 0; i < items.length * 2; i++) {
        const id = unique(taken);

        taken.add(id);
        fresh.push(id);
      }

      const payload = { ...what.payload, items };

      dispatch({ type: 'pasteSteps', page: c.pageId, payload, shift: 50 * n, ids: fresh });
      setGroup(pasteSteps(c.doc, c.pageId, payload, { shift: 50 * n, ids: fresh }).ids);
      setHist(history.seal);

      return setAnnounce(tr('editor.announce.pasted'));
    }

    if(what.kind === 'image' || what.kind === 'svg') {
      setAnnounce(tr('editor.announce.pasting'));

      try {
        // an SVG becomes a raster first: the server takes pictures, not markup
        const asSvg = what.kind === 'svg' || what.file.type === 'image/svg+xml';
        const file = asSvg ? new File([await rasteriseSvg(what.kind === 'svg' ? what.source : what.file)], 'pasted.png', { type: 'image/png' }) : new File([what.file], what.file.name || 'pasted.png', { type: what.file.type });
        const record = await sendFile(file, { onProgress: () => {} }).done;

        addUpload(uploadPayload(record));
        setAnnounce(tr('editor.announce.pasted'));
      } catch {
        setAnnounce(tr('editor.announce.pasteFailed'));
      }

      return;
    }

    const id = unique(new Set(allIds(c.doc)));
    const base = { text: what.text, font: 'sans', size: 48, w: 600, bold: false, padding: 0 };
    const { lines, h } = layout(base, measureFor(false));
    const step = 30 * (n % 8);

    dispatch({ type: 'addText', id, page: c.pageId, text: what.text, lines, m: [1, 0, 0, 1, 150 + step, 200 + step], w: base.w, h, font: base.font, size: base.size, color: c.color, align: 'start' });
    setSelected(id);
    setHist(history.seal);
    setAnnounce(tr('editor.announce.pasted'));
  };

  // publish or unpublish the saved node of the user's (their own call, not part of the document: no rev, no undo)
  const changeVisibility = async next => {
    if(!remote.current) return;
    if(next === 'public' && account?.guest) return openAccount(); // publishing takes an account (docs/GUESTS.md G3)

    try {
      const res = await fetch(`/api/nodes/${remote.current.id}/visibility`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visibility: next }) });

      if(res.ok) {
        setVisibility(next);
        setAnnounce(tr(next === 'public' ? 'editor.announce.published' : 'editor.announce.unpublished'));
        window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: { hashes: [] } }));
      }
    } catch {}
  };

  // the paste button: ask the clipboard (the browser may ask the user once)
  const pasteClipboard = async () => {
    try {
      await pasteData(await readClipboard());
    } catch {
      setAnnounce(tr('editor.announce.clipboardDenied'));
    }
  };

  // Ctrl+C, X and V come as events; they are ours unless a field has the focus or text is selected
  useEffect(() => {
    const mine = e => !inField(e.target) && !window.getSelection?.()?.toString();
    const copy = e => {
      if(!mine(e) || (!latest.current.selected && !latest.current.group.length)) return;

      e.preventDefault();
      copySelected(e.type === 'cut');
    };
    const paste = e => {
      if(inField(e.target)) return;

      e.preventDefault();
      pasteData(fromEvent(e.clipboardData));
    };

    document.addEventListener('copy', copy);
    document.addEventListener('cut', copy);
    document.addEventListener('paste', paste);

    return () => {
      document.removeEventListener('copy', copy);
      document.removeEventListener('cut', copy);
      document.removeEventListener('paste', paste);
    };
  }, []);

  // the wheel zooms the selection about the pointer, with Shift it turns it
  const wheel = (e, units) => {
    const { selected: id } = latest.current;

    if(tool !== 'select' || !id) return;

    e.preventDefault();

    const amount = Math.max(-100, Math.min(100, e.deltaY));

    transformSelection(id, e.shiftKey ? aboutPoint(1, amount * 0.002, units) : aboutPoint(Math.exp(-amount * 0.0015), 0, units));
  };

  // --- the frame ---

  const inert = (key, label) => html`<button type="button" class=${'wb-editor-button wb-editor-' + key} disabled title=${t('editor.' + key)} aria-label=${t('editor.' + key)}>${label}</button>`;

  const action = key => {
    if(key === 'page') return html`<button type="button" class="wb-editor-button wb-editor-add-page" onClick=${addPage} title=${t('editor.page.add')} aria-label=${t('editor.page.add')}><span class="wb-editor-tool-icon" aria-hidden="true"></span></button>`;

    if(key === 'undo' || key === 'redo') {
      const can = key === 'undo' ? history.canUndo(hist) || selecting() : history.canRedo(hist);

      return html`<button type="button" class=${'wb-editor-button wb-editor-' + key} disabled=${!can} onClick=${key === 'undo' ? undo : redo} title=${t('editor.' + key)} aria-label=${t('editor.' + key)}><span class="wb-editor-tool-icon" aria-hidden="true"></span></button>`;
    }

    if(key === 'delete') return html`<button type="button" class="wb-editor-button wb-editor-delete" disabled=${nodeId === null || busy || readOnly} onClick=${removeNode} title=${t('editor.delete')} aria-label=${t('editor.delete')}><span class="wb-editor-tool-icon" aria-hidden="true"></span></button>`;

    if(key === 'save') return html`<button type="button" class="wb-editor-button wb-editor-save" disabled=${busy || !dirty} onClick=${save} title=${t('editor.save')} aria-label=${busy ? t('editor.saving') : t('editor.save')}><span class="wb-editor-tool-icon" aria-hidden="true"></span></button>`;

    return inert(key, t('editor.short.' + key));
  };

  // every tool can be picked; the key is in the label and in aria-keyshortcuts. A slide has no
  // photo to clip or cut
  const toolOff = id => !!slideInfo && ['clip', 'unclip', 'wand', 'lasso', 'cutout'].includes(id);

  const empty = !slideInfo && doc.pages[page].steps.length === 0 && !live;
  const outline = selectedStep && outlineOf(doc, selectedStep.id, { photos: hash => photos[hash], page, upTo: scrubbed ? shown : undefined, clipped: true });
  const title = doc.title ?? '';
  const strip = auto || slideInfo ? [] : photoSteps(doc, page);
  const parsedShape = editStep?.op === 'shape' && (tool === 'select' || (tool === 'shape' && !shape.vertices.length)) ? verticesOf(editStep) : null;
  const clipGeo = tool === 'clip' && !previewing && editStep?.op === 'photo' ? clipPolygonsOf(doc, editStep.id) : null; // the clip outlines to ghost and edit
  // the wand's selection as a stage path (follows the photo if it moves), its place among the candidates
  const wandStepOf = wandSel && findStep(doc, wandSel.id);
  const wandCorners = tool === 'wand' && wandStepOf && outlineOf(doc, wandSel.id, { photos: hash => photos[hash], page });
  const wandPath = wandCorners && Number.isInteger(wandSel.pick) ? selectionPath(wandSel.candidates.find(c => c.index === wandSel.pick), wandSel.output, wandCorners, wandStepOf.step.crop) : null;
  const wireStep = wireSel && findStep(doc, wireSel.id);
  const wireCorners = tool === 'lasso' && wireStep && outlineOf(doc, wireSel.id, { photos: hash => photos[hash], page });
  // the finished segments are one long path: build it once per change, not on every pointer move
  const wireKey = wireCorners && wireSel.size ? `${wireCorners.join()}|${wireStep.step.crop}|${wireSel.closed}|${wireSel.size.w}` : '';

  if(wireKey && (wireCache.current.segments !== wireSel.segments || wireCache.current.key !== wireKey)) wireCache.current = { segments: wireSel.segments, key: wireKey, d: lassoPath(wireSel.segments, null, wireSel.size, wireCorners, wireStep.step.crop, wireSel.closed) };

  const wirePath = wireKey ? wireCache.current.d : null;
  const wireLive = wireKey && wireSel.live ? lassoPath([], wireSel.live, wireSel.size, wireCorners, wireStep.step.crop) : null;
  const wireAnchors = wireSel && !wireSel.closed ? wireSel.anchors.map((at, i) => ({ at, label: i === 0 && wireSel.anchors.length >= 3 ? 3 : 2 })) : [];
  const wandRank = wandSel ? wandOrder(wandSel) : [];
  const wandAt = wandSel ? wandRank.indexOf(wandSel.pick) : -1;
  const vertexGeo = parsedShape && matrixOf(doc, editStep.id, { page }) ? geometry(parsedShape, matrixOf(doc, editStep.id, { page })) : null;
  const vertexInfo = vertexGeo && vsel !== null && vertexGeo[vsel] ? { index: vsel, broken: vertexGeo[vsel].broken, canDelete: !!removeVertices(parsedShape.vertices, vsels, editStep.closed) } : null;

  // the palette (E54): shown while the pen or a stroke / shape is selected
  const paletteTargets = tool === 'pen' || tool === 'shape' ? ['pen'] : editStep?.op === 'stroke' ? ['stroke'] : editStep?.op === 'shape' ? ['fill', 'outline'] : null;
  const paletteTarget = paletteTargets && (paletteTargets.includes(aim) ? aim : paletteTargets[0]);
  const reference = editStep?.op === 'photo' ? editStep : strip[strip.length - 1];
  const pal = (paletteTargets || propsOpen || editStep?.op === 'text') && swatches(scenePal ?? photos[reference?.photo]?.palette ?? [], themeColours());
  const usedNow = pal ? usedColours(doc).filter(hex => !pal.all.includes(hex)) : [];
  const paletteCurrent = paletteTarget === 'pen' ? color : paletteTarget === 'stroke' ? editStep.color : paletteTarget === 'fill' ? editStep.fill : paletteTarget === 'outline' ? editStep.stroke : null;
  const pick = hex => {
    if(paletteTarget === 'pen') setColor(hex);
    else dispatch({ type: 'setColor', id: editStep.id, color: hex, ...(paletteTarget === 'fill' ? { field: 'fill' } : paletteTarget === 'outline' ? { field: 'stroke' } : {}) });
  };

  // the colour the dropper key sets: the palette's target, else the colour of a selected text box
  latest.current.startDropper = startDropper;
  latest.current.dropFor = paletteTarget ? pick : editStep?.op === 'text' ? hex => dispatch({ type: 'setColor', id: editStep.id, field: 'color', color: hex }) : null;

  if(loading || loadError)
    return html`<section id="wb-editor" class="wb-editor" tabindex="-1" aria-label=${t('editor.label')}>
      ${loading
        ? html`<p class="wb-editor-context" role="status">${t('editor.loading')}</p>`
        : html`<p class="wb-editor-banner wb-editor-banner-error" role="alert">
            <span>${t(loadError.code === 'not_found' ? 'editor.save.error.not_found' : 'editor.load.error')}</span>
            <button type="button" class="wb-editor-chip" onClick=${load}>${t('editor.save.retry')}</button>
            <button type="button" class="wb-editor-chip" onClick=${onClose}>${t('editor.close')}</button>
          </p>`}
    </section>`;

  return html`
    <section id="wb-editor" class=${'wb-editor' + (dropping ? ' wb-editor-dropping' : '')} data-tab=${panelTab === 'gallery' && kind !== 'gallery' ? 'select' : panelTab} tabindex="-1" aria-label=${t('editor.label')}>
      <div class="wb-sr-only" role="status" aria-live="polite" aria-atomic="true">${announce}</div>
      <p id="wb-editor-keys-hint" class="wb-sr-only">${t('editor.keys.hint')}</p>
      <div class="wb-editor-head">
        <label class="wb-editor-title" inert=${readOnly}>
          <span class="wb-sr-only">${t('editor.title.label')}</span>
          <input type="text" maxlength=${LIMITS.title} autocomplete="off" value=${title} placeholder=${t('editor.title.placeholder')} onInput=${e => dispatch({ type: 'setTitle', title: e.target.value })} />
        </label>
        <span class="wb-editor-head-fields" inert=${readOnly}><${Properties} t=${t} kind=${kind} bg=${doc.bg} pal=${pal} used=${usedNow} dropper=${startDropper} onOpen=${setPropsOpen} dispatch=${dispatch} visibility=${visibility} canPublish=${owned && !!nodeId} onVisibility=${changeVisibility} /></span>
        <${Popover} label=${t('editor.export')} class="wb-editor-export" align="right">
          <button type="button" class="wb-editor-chip" disabled=${exporting} onClick=${() => exportAs('png')}>${t('editor.export.png')}</button>
          <button type="button" class="wb-editor-chip" disabled=${exporting} onClick=${() => exportAs('jpg')}>${t('editor.export.jpg')}</button>
          ${exporting && html`<p role="status">${t('editor.export.busy')}</p>`}
          ${exportFailed && html`<p role="alert">${t('editor.export.error')}</p>`}
        <//>
        <${Popover} label=${t('editor.keys')} class="wb-editor-keys" align="right">
          <dl class="wb-editor-keylist">${KEYS.map(k => html`<dt><kbd>${k}</kbd></dt><dd>${t('editor.keys.' + k)}</dd>`)}</dl>
        <//>
        <button type="button" class="wb-editor-chip wb-editor-loupe-toggle" aria-pressed=${loupeEnabled(loupePref, small) ? 'true' : 'false'} title=${t('editor.loupe.hint')} onClick=${() => { const next = toggled(loupePref, small); writePref(next); setLoupePref(next); }}>${t('editor.loupe')}</button>
        <button type="button" class="wb-editor-close" onClick=${close}>${t('editor.close')}</button>
      </div>
      <div class="wb-editor-banners">
      ${found &&
      html`<p class="wb-editor-banner" role="status">
        <span>${t('editor.draft.found', { time: new Date(found.savedAt).toLocaleString(lang) })}</span>
        <button type="button" class="wb-editor-chip" onClick=${restore}>${t('editor.draft.restore')}</button>
        <button type="button" class="wb-editor-chip" onClick=${discard}>${t('editor.draft.discard')}</button>
      </p>`}
      ${restored &&
      html`<p class="wb-editor-banner" role="status">
        <span>${t('editor.draft.restored', { time: new Date(restored.at).toLocaleString(lang) })}</span>
        <button type="button" class="wb-editor-chip" onClick=${discardChanges}>${t('editor.draft.discardChanges')}</button>
        <button type="button" class="wb-editor-chip" aria-label=${t('editor.draft.ok')} onClick=${() => setRestored(null)}>${t('editor.draft.ok')}</button>
      </p>`}
      ${keepFailed &&
      html`<p class="wb-editor-banner wb-editor-banner-error" role="alert"><span>${t('editor.draft.failed')}</span></p>`}
      ${readOnly &&
      html`<p class="wb-editor-banner wb-editor-banner-error" role="alert">
        <span>${lockState.state === 'lost'
          ? t(lockState.info?.gone ? 'editor.lock.gone' : 'editor.lock.lost')
          : t('editor.lock.locked', { holder: lockState.info?.holder ?? '?', time: lockState.info?.expires_at ? new Date(lockState.info.expires_at).toLocaleTimeString(lang) : '?' })}</span>
        ${!lockState.info?.gone && html`<button type="button" class="wb-editor-chip" onClick=${() => lockRef.current?.breakLock()}>${t('editor.lock.break')}</button>
        <button type="button" class="wb-editor-chip" onClick=${() => lockRef.current?.retake()}>${t('editor.lock.retry')}</button>`}
      </p>`}
      ${conflict &&
      html`<div class="wb-editor-banner wb-editor-banner-error wb-editor-dialog" role="alertdialog" aria-labelledby="wb-conflict-title" aria-describedby="wb-conflict-text">
        <strong id="wb-conflict-title">${t('editor.conflict.title')}</strong>
        <span id="wb-conflict-text">${t('editor.conflict.text')}</span>
        <button type="button" ref=${focusIt} class="wb-editor-chip" disabled=${busy} onClick=${keepMine}>${t('editor.conflict.mine')}</button>
        <button type="button" class="wb-editor-chip" disabled=${busy} onClick=${takeTheirs}>${t('editor.conflict.theirs')}</button>
        <button type="button" class="wb-editor-chip" onClick=${() => (setConflict(null), setSaveError(null))}>${t('editor.conflict.cancel')}</button>
      </div>`}
      ${saveError && !conflict && !(readOnly && saveError.code === 'locked') &&
      html`<p class="wb-editor-banner wb-editor-banner-error" role="alert">
        <span>${t(errorKey(saveError.code), { max: '1 MB' })}</span>
        <button type="button" class="wb-editor-chip" disabled=${busy} onClick=${save}>${t('editor.save.retry')}</button>
        <button type="button" class="wb-editor-chip" onClick=${() => setSaveError(null)}>${t('editor.save.dismiss')}</button>
      </p>`}
      ${savedId !== null && !dirty && !saveError && html`<p class="wb-editor-banner" role="status"><span>${t('editor.saved')} ${account?.guest ? t('guest.saved', { date: keptUntil(account, lang) }) : t('editor.saved.kept', { count: usedKey.length })}</span> ${account?.guest && html`<button type="button" class="wb-editor-chip" onClick=${openAccount}>${t('guest.keep')}</button>`} <a href=${viewHref ?? `/${lang}/node/${savedId}`}>${viewHref ? t('site.view') : t('editor.saved.view', { id: savedId })}</a></p>`}
      ${wallNotice && html`<p class="wb-editor-banner wb-editor-banner-error" role="alert"><span>${t(wallNotice.key, wallNotice.params)}</span> <button type="button" class="wb-editor-chip" onClick=${() => setWallNotice(null)}>${t('editor.save.dismiss')}</button></p>`}
      </div>
      <div class="wb-editor-tabs" role="tablist" aria-label=${t('editor.panel')}>${['select', 'photos', 'sequence', ...(kind === 'gallery' ? ['gallery'] : [])].map(id => html`<button type="button" role="tab" class="wb-editor-chip" aria-selected=${panelTab === id ? 'true' : 'false'} onClick=${() => setPanelTab(id)}>${t('editor.tab.' + id)}</button>`)}</div>
      <div class="wb-editor-frame" inert=${readOnly}>
      <div class="wb-editor-work">
      ${quickBar && html`<div class="wb-editor-addbar"><${QuickAdd} t=${t} limit=${photoLimit(mode)} have=${usedKey.length} disabled=${readOnly} onAdd=${addMany} onPaste=${pasteClipboard} feed=${feed} />${empty && html`<span class="wb-editor-hint">${t('editor.addbar.hint')}</span>`}</div>`}
      <div class="wb-editor-body">
        <div class="wb-editor-tools" role="toolbar" aria-label=${t('editor.tools')}>${SLOTS.map(slot => html`<${ToolSlot} key=${slot.id} t=${t} slot=${slot} tool=${tool} last=${groupLast[slot.id]} disabled=${toolOff} onPick=${setTool} />`)}</div>
        <${Stage}
          label=${title || t('editor.stage')}
          tabindex="0"
          aria-describedby="wb-editor-keys-hint"
          class=${'wb-editor-cursor-' + tool + (over ? ' wb-editor-stage-over' : '')}
          content=${renderNode(realDoc, { photos: hash => photos[hash] ?? null, page: mode === 'slides' ? slideNow : page, upTo: auto ? undefined : playing ? pos : previewing ? shown : undefined })}
          overlay=${({ scale }) => html`${roomAid && kind === 'gallery' && (tool === 'shape' || tool === 'pen') && html`<${AidGrid} scale=${scale} />`}${live && html`<path d=${live} fill=${color} />`}${tool === 'shape' && cursor && html`<${KeyCursor} at=${cursor} scale=${scale} />`}${clipLine && html`<${ClipLine} points=${clipLine} />`}${tool === 'lasso' && wireSel && html`<${WandSelection} path=${wirePath} live=${wireLive} taps=${wireAnchors} corners=${wireCorners && outlineOf(doc, wireSel.id, { photos: hash => photos[hash], page, clipped: true })} scale=${scale} />`}${tool === 'wand' && wandSel && html`<${WandSelection} path=${wandPath} taps=${wandSel.taps} corners=${wandCorners && outlineOf(doc, wandSel.id, { photos: hash => photos[hash], page, clipped: true })} scale=${scale} />`}${busyAt && html`<${Busy} at=${busyAt} scale=${scale} />`}${tool === 'clip' && clipGeo && html`<${ClipGhost} step=${editStep} m=${matrixOf(doc, editStep.id, { page })} info=${photos[editStep.photo]} geo=${clipGeo} lit=${clipLine ? (crossedOutline(clipGeo.polys, clipLine, CUT_REACH_PX / scale)?.i ?? -1) : -1} scale=${scale} px=${handlePx} />`}${tool === 'select' && !previewing && editStep?.op === 'photo' && editStep.clip !== undefined && html`<${ClippedAway} step=${editStep} m=${matrixOf(doc, editStep.id, { page })} info=${photos[editStep.photo]} />`}${tool === 'clip' && candidate && html`<${Candidate} outline=${outlineOf(doc, candidate, { photos: hash => photos[hash], page, clipped: true })} />`}${vertexGeo && html`<${VertexEdit} geo=${vertexGeo} sel=${vsels} scale=${scale} />`}${group.length > 0 && groupBox && html`<${Selection} outline=${groupBox} scale=${scale} px=${handlePx} grips=${true} />`}${group.length > 0 && groupAt.map(f => { const o = outlineOf(doc, f.step.id, { photos: hash => photos[hash], page, upTo: scrubbed ? shown : undefined, clipped: true }); return o && html`<polygon key=${f.step.id} class="wb-editor-outline" points=${o.map(p => p.join(',')).join(' ')} />`; })}${marquee && marquee[2] && html`<rect class="wb-editor-marquee" x=${Math.min(marquee[0][0], marquee[1][0])} y=${Math.min(marquee[0][1], marquee[1][1])} width=${Math.abs(marquee[1][0] - marquee[0][0])} height=${Math.abs(marquee[1][1] - marquee[0][1])} stroke-dasharray=${`${5 / scale} ${4 / scale}`} />`}${marquee && !marquee[2] && html`<g fill="none" stroke-width=${1 / scale} shape-rendering="crispEdges" pointer-events="none">${['#ffffff', '#000000'].map((stroke, k) => html`<rect x=${Math.min(marquee[0][0], marquee[1][0])} y=${Math.min(marquee[0][1], marquee[1][1])} width=${Math.abs(marquee[1][0] - marquee[0][0])} height=${Math.abs(marquee[1][1] - marquee[0][1])} stroke=${stroke} stroke-dasharray=${k ? `${2 / scale} ${2 / scale}` : undefined} />`)}</g>`}${shape.vertices.length > 0 && html`<${ShapeDraft} draft=${shape} color=${color} width=${Math.max(1, size / 3)} scale=${scale} />`}${outline && html`<${Selection} outline=${outline} scale=${scale} px=${handlePx} grips=${tool === 'select' && !previewing} />`}`}
          loupe=${loupeFor}
          interactive=${!auto && (tool === 'select' || ((tool === 'pen' || tool === 'shape' || tool === 'clip' || tool === 'unclip' || tool === 'wand' || tool === 'lasso' || tool === 'cutout' || tool === 'text') && !previewing))}
          onPointer=${{ down, move, up, cancel: up, wheel, claim: claimCorner }}
          onSize=${({ width }) => setScale(width > 0 ? width / 1000 : 1)}
          onDragEnter=${e => accepts(e) && (e.preventDefault(), setOver(true))}
          onDragOver=${e => accepts(e) && (e.preventDefault(), (e.dataTransfer.dropEffect = 'copy'))}
          onDragLeave=${() => setOver(false)}
          onDrop=${drop}
        >
          ${empty && !typing && html`<span class="wb-editor-stage-hint">${t('editor.stage.hint')}</span>`}
          ${typing && findStep(doc, typing)?.step.op === 'text' && html`<${TextEdit} step=${findStep(doc, typing).step} m=${matrixOf(doc, typing, { page }) ?? findStep(doc, typing).step.m} scale=${scale} label=${t('editor.text.edit')} onText=${value => changeText({ text: value }, 'text')} onDone=${finishText} onGrip=${gripFromField} />`}
        <//>
        <div class="wb-editor-actions" role="toolbar" aria-label=${t('editor.actions')}>${ACTIONS.map(action)}</div>
      </div>
      <div class="wb-editor-side">
      <div class="wb-editor-sec" data-sec="select">
      ${tool === 'select' && !auto && html`<div class="wb-editor-context"><button type="button" class="wb-editor-chip" aria-pressed=${addMode ? 'true' : 'false'} title=${t('editor.multi.add.hint')} onClick=${() => setAddMode(on => !on)}>${t('editor.multi.add')}</button></div>`}
      ${(tool === 'clip' || tool === 'unclip' || tool === 'wand' || tool === 'lasso' || tool === 'cutout' || tool === 'text') && html`<p class="wb-editor-context" role="status">${tool === 'clip' && hint ? hint : tool === 'wand' && wandSel?.taps?.length ? (wandAt < 0 ? t('editor.wand.nothing') : t('editor.wand.status', { taps: wandSel.taps.length, index: wandAt + 1, count: wandRank.length })) : t('editor.context.' + tool)}</p>`}
      ${tool === 'clip' && clipGeo && html`<div class="wb-editor-context" role="group" aria-label=${t('editor.clip.mode')}>${['replace', 'add', 'subtract'].map(mode => html`<button type="button" class="wb-editor-chip" aria-pressed=${clipMode === mode ? 'true' : 'false'} onClick=${() => setClipMode(mode)}>${t('editor.clip.' + mode)}</button>`)}${outlineCount(doc, editStep.id) > 1 && html` <button type="button" class="wb-editor-chip" onClick=${splitOutlines}>${t('editor.clip.split')}</button>`}</div>`}
      ${tool === 'lasso' && html`<div class="wb-editor-context" role="group" aria-label=${t('editor.lasso.group')}>${busyAt && html`<button type="button" class="wb-editor-chip" onClick=${cancelJob}>${t('editor.job.cancel')}</button> `}${wireSel && !wireSel.closed && html`<button type="button" class="wb-editor-chip" disabled=${wireSel.anchors.length < 3} title=${t('editor.lasso.closeHint')} onClick=${wireClose}>${t('editor.lasso.close')}</button> <button type="button" class="wb-editor-chip" onClick=${wireUndo}>${t('editor.lasso.undo')}</button> `}${wireSel && html`<button type="button" class="wb-editor-chip" disabled=${!!cutting} onClick=${wandReset}>${t('editor.wand.reset')}</button> <span class="wb-wire-source" title=${t('editor.lasso.edgesHint')}>${t(wireSel.source === 'opencv' ? 'editor.lasso.edgesOpencv' : 'editor.lasso.edgesLocal')}</span>`}${wireSel?.closed && html`<span class="wb-wand-actions"><button type="button" class="wb-editor-chip" disabled=${!!busyAt} title=${t('editor.wand.cutHint')} onClick=${() => wandApply('cut')}>${t('editor.wand.cut')}</button> <button type="button" class="wb-editor-chip" disabled=${!!busyAt} title=${t('editor.wand.takeOutHint')} onClick=${() => wandApply('take')}>${t('editor.wand.takeOut')}</button> <button type="button" class="wb-editor-chip" disabled=${!!busyAt} title=${t('editor.wand.eraseHint')} onClick=${() => wandApply('erase')}>${t('editor.wand.erase')}</button> <button type="button" class="wb-editor-chip" aria-pressed=${wandFill ? 'true' : 'false'} disabled=${!!busyAt} title=${t('editor.wand.fillHint')} onClick=${() => setWandFill(f => !f)}>${t('editor.wand.fill')}</button></span>`}</div>`}
      ${tool === 'wand' && html`<div class="wb-editor-context" role="group" aria-label=${t('editor.wand.group')}>${busyAt && html`<button type="button" class="wb-editor-chip" onClick=${cancelJob}>${t('editor.job.cancel')}</button> `}<button type="button" class="wb-editor-chip" aria-pressed=${wandMode === 'add' ? 'true' : 'false'} title=${t('editor.wand.addHint')} onClick=${() => setWandMode('add')}>${t('editor.wand.add')}</button> <button type="button" class="wb-editor-chip" aria-pressed=${wandMode === 'sub' ? 'true' : 'false'} title=${t('editor.wand.subtractHint')} onClick=${() => setWandMode('sub')}>${t('editor.wand.subtract')}</button>${wandSel && html` <button type="button" class="wb-editor-chip" disabled=${wandAt <= 0} onClick=${() => wandStep(-1)}>${t('editor.nudge.smaller')}</button> <button type="button" class="wb-editor-chip" disabled=${wandAt < 0 || wandAt >= wandRank.length - 1} onClick=${() => wandStep(1)}>${t('editor.nudge.larger')}</button> <button type="button" class="wb-editor-chip" disabled=${!wandSel.taps?.length || !!cutting} onClick=${wandUndoTap}>${t('editor.wand.undoTap')}</button> <button type="button" class="wb-editor-chip" disabled=${!!cutting} onClick=${wandReset}>${t('editor.wand.reset')}</button>`}${wandSel && wandAt >= 0 && html`<span class="wb-wand-actions"><button type="button" class="wb-editor-chip" disabled=${!!busyAt} title=${t('editor.wand.cutHint')} onClick=${() => wandApply('cut')}>${t('editor.wand.cut')}</button> <button type="button" class="wb-editor-chip" disabled=${!!busyAt} title=${t('editor.wand.takeOutHint')} onClick=${() => wandApply('take')}>${t('editor.wand.takeOut')}</button> <button type="button" class="wb-editor-chip" disabled=${!!busyAt} title=${t('editor.wand.eraseHint')} onClick=${() => wandApply('erase')}>${t('editor.wand.erase')}</button> <button type="button" class="wb-editor-chip" aria-pressed=${wandFill ? 'true' : 'false'} disabled=${!!busyAt} title=${t('editor.wand.fillHint')} onClick=${() => setWandFill(f => !f)}>${t('editor.wand.fill')}</button></span>`}</div>`}
      ${tool === 'shape'
        ? html`<div class="wb-editor-pen-options">
            <label>${t('editor.pen.size')} <input type="range" min="2" max="40" value=${size} onInput=${e => setSize(Number(e.target.value))} /></label>
            <button type="button" class="wb-editor-chip" disabled=${shape.vertices.length < 2} onClick=${() => commitShape(shape)}>${t('editor.shape.finish')}</button>
            <button type="button" class="wb-editor-chip" disabled=${!shape.vertices.length} onClick=${() => setDraft(emptyDraft())}>${t('editor.shape.cancel')}</button>
            ${kind === 'gallery' && html`<button type="button" class="wb-editor-chip" aria-pressed=${roomAid ? 'true' : 'false'} onClick=${() => setRoomAid(on => !on)}>${t('editor.roomaid')}</button>`}
            ${kind === 'gallery' && editStep?.op === 'shape' && editStep.closed && !shape.vertices.length && html`<button type="button" class="wb-editor-chip" title=${t('editor.alcove.hint')} onClick=${makeAlcove}>${t('editor.alcove')}</button>`}
            <span class="wb-editor-hint">${roomAid && kind === 'gallery' ? hint || t('editor.roomaid.hint') : t('editor.shape.hint')}</span>
          </div>`
        : tool === 'pen'
        ? html`<div class="wb-editor-pen-options">
            <label>${t('editor.pen.size')} <input type="range" min="2" max="40" value=${size} onInput=${e => setSize(Number(e.target.value))} /></label>
            ${kind === 'gallery' && html`<button type="button" class="wb-editor-chip" aria-pressed=${roomAid ? 'true' : 'false'} onClick=${() => setRoomAid(on => !on)}>${t('editor.roomaid')}</button>`}
            ${roomAid && kind === 'gallery' && html`<span class="wb-editor-hint">${t('editor.roomaid.pen')}</span>`}
          </div>`
        : group.length
        ? html`<${MultiBar} t=${t} kind=${kind} limited=${scrubbed} steps=${groupAt.map(f => f.step)} onNudge=${nudgeGroup} onOrder=${orderGroup} onAlign=${alignGroup} onText=${changeTextGroup} onDuplicate=${duplicateGroup} onCopy=${() => copySelected(false)} onCut=${() => copySelected(true)} onPaste=${pasteClipboard} onDelete=${removeGroup} onDropper=${startDropper} pal=${pal} used=${usedNow} dispatch=${dispatch} />`
        : html`<${ContextBar} t=${t} kind=${kind} step=${editStep} vertex=${vertexInfo} onVertex=${editVertex} onAlcove=${makeAlcove} clipped=${editStep?.clip !== undefined} photo=${editStep && photos[editStep.photo]} onNudge=${nudgeSelection} onDuplicate=${duplicateSelection} onCopy=${() => copySelected(false)} onCut=${() => copySelected(true)} onPaste=${pasteClipboard} onDropper=${startDropper} pal=${pal} used=${usedNow} onCutout=${removeBackground} cutQuality=${cutQuality} onCutQuality=${quality => { setCutQuality(quality); writeQuality(quality); }} onCancelJob=${cancelJob} cutting=${cutting !== null} onText=${patch => changeText(patch)} onEditText=${() => editStep?.op === 'text' && setTyping(editStep.id)} dispatch=${command => (command.type === 'removeStep' ? remove(command.id) : dispatch(command))} />`}
      <${PlaceChip} t=${t} doc=${doc} photos=${photos} nodeId=${nodeId} />
      ${paletteTargets && html`<${Palette} t=${t} pal=${pal} used=${usedNow} dropper=${startDropper} target=${paletteTarget} targets=${paletteTargets} onTarget=${setAim} current=${paletteCurrent} onPick=${pick} />`}
      </div>
      <div class="wb-editor-sec" data-sec="photos">
        <${QuickAdd} t=${t} limit=${photoLimit(mode)} have=${usedKey.length} disabled=${readOnly} onAdd=${addMany} feed=${feed} />
        <${Filmstrip} t=${t} steps=${strip} photos=${photos} selected=${editStep?.id ?? null} onSelect=${setSelected} onMove=${(id, to) => dispatch({ type: 'movePhoto', id, to })} onRole=${(id, role) => dispatch({ type: 'setRole', id, role })} onRemove=${remove} kind=${kind} />
      </div>
      <div class="wb-editor-sec" data-sec="sequence">
      <${ModeSwitch} t=${t} mode=${mode} freeOk=${countPhotos(doc) <= LIMITS.photos} onMode=${setMode} layout=${doc.layout} onLayout=${changes => dispatch({ type: 'setLayout', changes })} />
      ${auto
        ? html`<p class="wb-editor-context" role="status">${t('editor.mode.auto')}</p>`
        : html`<${Scrubber} t=${t} count=${count} k=${shown} playing=${playing} onScrub=${scrub} onPlay=${togglePlay} />
            ${previewing && !playing && html`<p class="wb-editor-context" role="status">${t('editor.scrub.preview')}</p>`}`}
      ${mode === 'slides'
        ? html`<${SlideStrip} t=${t} doc=${realDoc} photos=${photos} count=${slides} current=${Math.min(slide, Math.max(0, slides - 1))} onSelect=${setSlide} />`
        : mode === 'free' && html`<${PageStrip} t=${t} doc=${doc} photos=${photos} current=${page} onSelect=${switchPage} onAdd=${addPage} onMove=${(id, to) => dispatch({ type: 'movePage', id, to })} onRemove=${removePage} />`}
      </div>
      ${kind === 'gallery' && html`<div class="wb-editor-sec" data-sec="gallery"><${GalleryPane} doc=${doc} children=${children} photos=${photos} readOnly=${readOnly} onScene=${patch => dispatch({ type: 'setScene', patch })} /></div>`}
      </div>
      </div>
      </div>
    </section>
  `;
};
