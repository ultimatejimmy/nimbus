import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mergeAnnotations, mergeProgress, mergeSessions } from '../src/sync/merge';

const FIXTURES = path.resolve(__dirname, '../../spec/fixtures');
const readJson = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf-8'));

describe('merge engine against spec/fixtures', () => {
  const expected = readJson('expected_merged.json');

  it('merges progress deterministically', () => {
    const a = readJson('device_a_progress.json');
    const b = readJson('device_b_progress.json');
    const merged = mergeProgress([a, b]);
    for (const [bookId, exp] of Object.entries<any>(expected.progress)) {
      expect(merged[bookId]).toBeDefined();
      expect(merged[bookId].device_id).toBe(exp.device_id);
      expect(merged[bookId].percent).toBe(exp.percent);
      expect(merged[bookId].updated_at).toBe(exp.updated_at);
    }
  });

  it('merges annotations with edits and tombstones', () => {
    const a = readJson('device_a_annotations.json');
    const b = readJson('device_b_annotations.json');
    const merged = mergeAnnotations([a, b]);
    const res = merged['a1b2c3d4'];
    expect(res).toBeDefined();
    expect(res.active.map((x) => x.id).sort()).toEqual(expected.annotations.a1b2c3d4.active_ids);
    expect(res.all.filter((x) => x.deleted).map((x) => x.id).sort()).toEqual(
      expected.annotations.a1b2c3d4.tombstone_ids,
    );
    const ann2 = res.active.find((x) => x.id === 'ann_002');
    expect(ann2?.note).toBe(expected.annotations.a1b2c3d4.ann_002_note);
    expect(ann2?.color).toBe(expected.annotations.a1b2c3d4.ann_002_color);
  });

  it('merges and deduplicates reading sessions', () => {
    const a = readJson('device_a_sessions.json');
    const b = readJson('device_b_sessions.json');
    const merged = mergeSessions([a, b]);
    expect(merged).toHaveLength(expected.sessions.length);
    expected.sessions.forEach((exp: any, idx: number) => {
      expect(merged[idx].device_id).toBe(exp.device_id);
      expect(merged[idx].book_id).toBe(exp.book_id);
      expect(merged[idx].start_time).toBe(exp.start_time);
      expect(merged[idx].duration_sec).toBe(exp.duration_sec);
    });
  });

  describe('page rows', () => {
    const shard = (device_id: string, sessions: any[]) => ({ version: 1, device_id, month: '2026-12', sessions });
    const session = (rows: [number, number, number, number][], extra = {}) => ({
      book_id: 'b',
      start_time: rows[0][1],
      duration_sec: rows.reduce((sum, r) => sum + r[2], 0),
      pages_read: rows.length,
      rows,
      ...extra,
    });
    const first: [number, number, number, number] = [10, 1000, 30, 100];
    const second: [number, number, number, number] = [11, 1030, 40, 100];
    const third: [number, number, number, number] = [12, 1070, 50, 100];

    it('counts rows copied to another device once', () => {
      const merged = mergeSessions([
        shard('kobo', [session([first, second])]),
        shard('kindle', [session([first, second])]),
      ]);
      expect(merged).toHaveLength(1);
      expect(merged[0].duration_sec).toBe(70);
      expect(merged[0].rows).toBeUndefined();
    });

    it('trims a session down to the rows no other session counted', () => {
      const merged = mergeSessions([
        shard('kobo', [session([first, second])]),
        shard('kindle', [session([second, third])]),
      ]);
      expect(merged.map((s) => [s.device_id, s.start_time, s.duration_sec, s.pages_read])).toEqual([
        ['kobo', 1000, 70, 2],
        ['kindle', 1070, 50, 1],
      ]);
      expect(merged[1].start_percent).toBe(0.12);
    });

    it('leaves sessions without rows and other books alone', () => {
      const merged = mergeSessions([
        shard('kobo', [session([first])]),
        shard('web', [{ book_id: 'b', start_time: 1000, duration_sec: 30 }]),
        shard('kindle', [session([first], { book_id: 'other' })]),
      ]);
      expect(merged.reduce((sum, s) => sum + s.duration_sec, 0)).toBe(90);
    });
  });

  it('ignores non-array sessions such as Lua empty object {}', () => {
    const merged = mergeSessions([
      { version: 1, device_id: 'Kobo', updated_at: '', sessions: {} as any },
    ]);
    expect(merged).toEqual([]);
  });
});
