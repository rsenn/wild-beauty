// bun test: the remembered quality of a background removal (docs/EDITOR.md, server cutout, picker)
import { describe, expect, test } from 'bun:test';
import { readQuality, serverQuality, writeQuality } from '../client/editor/tools/cutout/quality.js';

const store = (data = {}) => ({ getItem: k => data[k] ?? null, setItem: (k, v) => (data[k] = String(v)), removeItem: k => delete data[k], data });

describe('the cutout quality picker', () => {
  test('good is the default; only fast is stored; anything else reads as good', () => {
    const s = store();

    expect(readQuality(s)).toBe('good');

    writeQuality('fast', s);
    expect(readQuality(s)).toBe('fast');
    expect(Object.values(s.data)).toEqual(['fast']);

    writeQuality('good', s);
    expect(readQuality(s)).toBe('good');
    expect(s.data).toEqual({});

    expect(readQuality(store({ 'wb-cutout-quality': 'accurate' }))).toBe('good');
  });

  test('a missing or throwing storage still works', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };

    expect(readQuality(null)).toBe('good');
    expect(readQuality(broken)).toBe('good');
    expect(() => writeQuality('fast', broken)).not.toThrow();
  });

  test('the server gets fast or normal', () => {
    expect(serverQuality('fast')).toBe('fast');
    expect(serverQuality('good')).toBe('normal');
    expect(serverQuality(undefined)).toBe('normal');
  });
});
