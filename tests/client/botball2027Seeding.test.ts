import { describe, expect, it } from 'vitest';
import {
  buildRepeatableGroupDerivedScoreEntries,
  buildRepeatableGroupScoreEntry,
  calculateFormulaValues,
  calculateRepeatableGroupDerivedRows,
  normalizeRepeatableGroupRows,
  shouldAutoAppendRepeatableGroupRow,
} from '../../src/client/components/scoresheetUtils';
import { getRepeatableGroupLiveDerivedColumns } from '../../src/client/components/scoresheet/ScoresheetFieldParts';
import { validateScoresheetFields } from '../../src/shared/scoresheetSchema';
import fields from '../../templates/botball-2027-seeding-scoring-fields.json';

const sides = { a: 'left', b: 'right' } as const;
const fieldById = new Map(fields.map((field) => [field.id, field]));
const calculate = (data: Record<string, unknown> = {}) =>
  calculateFormulaValues(fields, data).calculated;
const sideFields = (side: string, data: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(data).map(([id, value]) => [`side_${side}_${id}`, value]),
  );

// Scoring input, points per object (or pull), and full-table entry limit.
const items = [
  ['midway_poms', 1, 50],
  ['midway_small_ducks', 10, 10],
  ['midway_pickleballs', 10, 6],
  ['midway_darts', 10, 6],
  ['midway_rings', 10, 8],
  ['midway_botguy', 100, 1],
  ['midway_lucky_ducks', 50, 2],
  ['ring_pull_pulled_past_mark', 50, 1],
  ['skeeball_pickleballs_in_hole', 150, 6],
  ['dart_throw_darts_on_board', 200, 6],
  ['ring_a_bottle_rings_on_necks', 200, 8],
  ['ring_a_bottle_rings_next_to_bottle', 50, 8],
  ['prize_pond_unsorted_poms', 2, 50],
  ['prize_pond_sorted_poms_no_duck', 10, 50],
  ['prize_pond_sorted_poms_matching_duck', 20, 50],
  ['prize_pond_matching_small_ducks', 50, 10],
] as const;

// One positive result in each game area. Midway is not a game.
const games = [
  { input: { ring_pull_pulled_past_mark: 1 }, points: 50 },
  { input: { skeeball_pickleballs_in_hole: 1 }, points: 150 },
  { input: { dart_throw_darts_on_board: 1 }, points: 200 },
  { input: { ring_a_bottle_rings_next_to_bottle: 1 }, points: 50 },
  { input: { prize_pond_unsorted_poms: 1 }, points: 2 },
  { input: { cup_stack_rows: [{ state: 200, cups: 2 }] }, points: 400 },
];

describe('2027 Botball draft seeding template', () => {
  it('has valid fields, ordered formula dependencies, and one grand total', () => {
    expect(validateScoresheetFields(fields)).toEqual({ ok: true, errors: [] });
    expect(fieldById.size).toBe(fields.length);
    expect(fields.filter((field) => field.id.endsWith('_points'))).toEqual([]);
    expect(fields.filter((field) => field.isGrandTotal)).toMatchObject([
      { id: 'grand_total', type: 'calculated' },
    ]);

    const seen = new Set(
      fields.filter((f) => f.type !== 'calculated').map((f) => f.id),
    );
    for (const field of fields) {
      if (field.derived?.outputs.subtotal)
        seen.add(field.derived.outputs.subtotal);
    }
    for (const field of fields) {
      if (field.type !== 'calculated') continue;
      for (const dependency of field.formula?.match(/[a-z_][a-z0-9_]*/g) ??
        []) {
        expect(seen.has(dependency), `${field.id} needs ${dependency}`).toBe(
          true,
        );
      }
      seen.add(field.id);
    }
  });

  it('accepts the full table inventory on either side without changing point values', () => {
    for (const [side, column] of Object.entries(sides)) {
      for (const [item, rate, max] of items) {
        const id = `side_${side}_${item}`;
        expect(fieldById.get(id)).toMatchObject({
          type: 'number',
          column,
          min: 0,
          max,
          step: 1,
          suffix: `× ${rate}`,
        });
        const score = calculate({ [id]: String(max) });
        expect(score.grand_total, id).toBe(max * rate);
      }
    }
  });

  it('reproduces the Example Run area totals, multipliers, and final score', () => {
    const score = calculate({
      ...sideFields('a', {
        midway_poms: 6,
        midway_small_ducks: 1,
        midway_botguy: 1,
        ring_pull_pulled_past_mark: 1,
        skeeball_pickleballs_in_hole: 2,
        dart_throw_darts_on_board: 1,
        ring_a_bottle_rings_on_necks: 1,
        ring_a_bottle_rings_next_to_bottle: 1,
        prize_pond_sorted_poms_matching_duck: 5,
        prize_pond_matching_small_ducks: 1,
        cup_stack_rows: [{ state: '200', cups: '2' }],
      }),
      ...sideFields('b', {
        midway_poms: 9,
        midway_darts: 1,
        midway_lucky_ducks: 1,
        ring_pull_pulled_past_mark: 1,
        skeeball_pickleballs_in_hole: 1,
        prize_pond_unsorted_poms: 3,
        prize_pond_sorted_poms_no_duck: 5,
      }),
    });
    expect(score).toMatchObject({
      ...sideFields('a', {
        midway_subtotal: 116,
        ring_pull_subtotal: 50,
        skeeball_subtotal: 300,
        dart_throw_subtotal: 200,
        ring_a_bottle_subtotal: 250,
        prize_pond_subtotal: 150,
        cup_stack_subtotal: 400,
        subtotal: 1466,
        multiplier: 6,
        total: 8796,
      }),
      ...sideFields('b', {
        midway_subtotal: 69,
        ring_pull_subtotal: 50,
        skeeball_subtotal: 150,
        dart_throw_subtotal: 0,
        ring_a_bottle_subtotal: 0,
        prize_pond_subtotal: 56,
        cup_stack_subtotal: 0,
        subtotal: 325,
        multiplier: 3,
        total: 975,
      }),
      grand_total: 9771,
    });
  });

  it('counts each positive game once and applies the multiplier to Midway too', () => {
    const patternCount = 1 << games.length;
    for (let mask = 0; mask < patternCount; mask++) {
      const board = (pattern: number) => {
        const played = games.filter((_, i) => pattern & (1 << i));
        const input = Object.assign(
          { midway_poms: 7 },
          ...played.map((g) => g.input),
        );
        const subtotal = played.reduce((sum, g) => sum + g.points, 7);
        const multiplier = Math.max(1, played.length);
        return {
          input,
          played: played.length,
          multiplier,
          total: subtotal * multiplier,
        };
      };
      const a = board(mask);
      const b = board(patternCount - 1 - mask);
      expect(
        calculate({ ...sideFields('a', a.input), ...sideFields('b', b.input) }),
      ).toMatchObject({
        side_a_games_played: a.played,
        side_a_multiplier: a.multiplier,
        side_a_total: a.total,
        side_b_games_played: b.played,
        side_b_multiplier: b.multiplier,
        side_b_total: b.total,
        grand_total: a.total + b.total,
      });
    }
  });

  it('accepts only complete, valid stack rows on either side', () => {
    const states = [200, 300, 600];
    const cupCounts = [2, 3, 4, 5, 6];
    for (const [side, column] of Object.entries(sides)) {
      const groupId = `side_${side}_cup_stack_rows`;
      const group = fieldById.get(groupId);
      const subtotal = `side_${side}_cup_stack_subtotal`;
      expect(group).toMatchObject({ type: 'repeatableGroup', column });
      expect(group?.fields?.map(({ id, type }) => [id, type])).toEqual([
        ['state', 'dropdown'],
        ['cups', 'dropdown'],
      ]);
      expect(
        group?.fields?.map((field) =>
          field.options.map((option) => option.value),
        ),
      ).toEqual([states, cupCounts]);

      expect(
        calculate({
          [groupId]: [
            { cups: 6 },
            { state: 200 },
            { state: 100, cups: 2 },
            { state: 200, cups: 7 },
            { state: 200, cups: 2.5 },
          ],
        })[subtotal],
      ).toBe(0);
      for (const state of states) {
        for (const cups of cupCounts) {
          expect(calculate({ [groupId]: [{ state, cups }] })[subtotal]).toBe(
            state * cups,
          );
        }
      }
    }
    expect(calculate().grand_total).toBe(0);
  });

  it('starts with one blank stack and auto-appends up to three stacks per side', () => {
    const field = fieldById.get('side_a_cup_stack_rows');
    expect(field).toMatchObject({
      minRows: 1,
      maxRows: 3,
      autoAppendBlankRow: true,
    });
    const [blank] = normalizeRepeatableGroupRows(undefined, field);
    const stack = { state: 200, cups: 2 };
    expect(blank).toEqual({ state: '', cups: '' });
    expect(shouldAutoAppendRepeatableGroupRow([blank], field)).toBe(false);
    expect(shouldAutoAppendRepeatableGroupRow([stack], field)).toBe(true);
    expect(shouldAutoAppendRepeatableGroupRow([stack, blank], field)).toBe(
      false,
    );
    expect(shouldAutoAppendRepeatableGroupRow([stack, stack], field)).toBe(
      true,
    );
    expect(
      shouldAutoAppendRepeatableGroupRow([stack, stack, stack], field),
    ).toBe(false);
  });

  it('sums mixed stack states as one game per side, and preserves row scores on save', () => {
    const id = 'side_a_cup_stack_rows';
    const field = fieldById.get(id);
    const first = { state: '200', cups: '2' };
    const second = { state: '300', cups: '2' };
    const rows = [first, { state: '', cups: '' }, second];
    const { calculated, derivedByFieldId } = calculateFormulaValues(fields, {
      [id]: rows,
      side_a_midway_poms: 7,
      side_a_ring_pull_pulled_past_mark: 1,
      side_b_cup_stack_rows: [{ state: '600', cups: '2' }],
    });
    expect(calculated).toMatchObject({
      side_a_cup_stack_subtotal: 1000,
      side_a_games_played: 2,
      side_a_total: 2114,
      side_b_cup_stack_subtotal: 1200,
      side_b_games_played: 1,
      side_b_total: 1200,
      grand_total: 3314,
    });
    expect(getRepeatableGroupLiveDerivedColumns(field)).toEqual([
      { key: 'subtotal', label: 'Subtotal' },
    ]);
    expect(calculateRepeatableGroupDerivedRows(field, rows)).toEqual([
      { subtotal: 400 },
      { subtotal: null },
      { subtotal: 600 },
    ]);
    const entry = buildRepeatableGroupScoreEntry(
      field,
      undefined,
      rows,
      derivedByFieldId[id],
    );
    expect(entry).toMatchObject({
      type: 'repeatableGroup',
      value: [first, second],
      derived: { subtotal: 1000, rows: [{ subtotal: 400 }, { subtotal: 600 }] },
    });
    expect(
      buildRepeatableGroupDerivedScoreEntries(fields, derivedByFieldId),
    ).toMatchObject({
      side_a_cup_stack_points: { value: 1000 },
      side_b_cup_stack_points: { value: 1200 },
    });
  });
});
