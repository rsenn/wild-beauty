import { describe, expect, test } from 'bun:test';


describe('the subjects of a result (outlines as fractions)', () => {
  test('outlines are divided by the output size; bad ones and results without any give {}', async () => {
    const { subjects } = await import('../server/api/cutout.js');
    const event = { output: { width: 200, height: 100 }, outlines: [{ polygon: [[0, 0], [100, 0], [100, 50]] }, { polygon: [[1, 1]] }, { polygon: 'x' }] };

    expect(subjects(event)).toEqual({ outlines: [[[0, 0], [0.5, 0], [0.5, 0.5]]] });
    expect(subjects({ output: { width: 200, height: 100 } })).toEqual({});
    expect(subjects({})).toEqual({});
  });

  test('every object of the tool\'s polygons list becomes an outline, holes are left out', async () => {
    const { subjects } = await import('../server/api/cutout.js');
    const tri = (x, y) => [[x, y], [x + 50, y], [x + 50, y + 25]];
    const event = { output: { width: 200, height: 100 }, outlines: [{ polygon: tri(0, 0), polygons: [{ polygon: tri(0, 0), hole: false }, { polygon: tri(100, 50), hole: false }, { polygon: tri(10, 5), hole: true }] }] };

    expect(subjects(event)).toEqual({ outlines: [[[0, 0], [0.25, 0], [0.25, 0.25]], [[0.5, 0.5], [0.75, 0.5], [0.75, 0.75]]] });
  });
});

describe('the quality of a cutout', () => {
  const base = { file: '/p/a.jpg', out: '/o' };

  test('fast, normal and accurate become --quality; no value or a bad one is normal', async () => {
    const { cutoutArgs } = await import('../server/api/cutout.js');
    const at = (args) => args.indexOf('--quality');

    for(const quality of ['fast', 'normal', 'accurate']) {
      const args = cutoutArgs({ ...base, quality });

      expect(args[at(args) + 1]).toBe(quality);
    }

    // no value or a bad one is normal (RMBG-1.4), never passed through
    for(const quality of [undefined, 'best', '--evil', ['fast'], null]) {
      const args = cutoutArgs({ ...base, quality });

      expect(args.filter((a) => a == '--quality').length).toBe(1);
      expect(args[at(args) + 1]).toBe('normal');
    }
  });
});

describe('the image tool', () => {
  test('WB_IMGPROC wins; else cutout uses ort-imgproc when installed, everything else opencv-imgproc', async () => {
    const { cutoutTool, imgprocTool, imgprocEnv } = await import('../server/config.js');
    const before = process.env.WB_IMGPROC;

    try {
      process.env.WB_IMGPROC = '/x/tool';
      expect(imgprocTool()).toBe('/x/tool');
      expect(cutoutTool()).toBe('/x/tool');

      delete process.env.WB_IMGPROC;
      expect(imgprocTool()).toBe('opencv-imgproc');
      expect(cutoutTool()).toBe(Bun.which('ort-imgproc') ? 'ort-imgproc' : 'opencv-imgproc');
    } finally {
      if(before === undefined) delete process.env.WB_IMGPROC;
      else process.env.WB_IMGPROC = before;
    }

    expect(imgprocEnv().LANG).toBe('C');
  });
});
