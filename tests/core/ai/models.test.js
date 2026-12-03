import { describe, expect, it } from 'vitest';
import { modelChain, modelList } from '../../../src/core/ai/models.js';

const models = { strong: ['flash-2', 'flash-1'], lite: ['lite-2', 'lite-1'] };

describe('modelChain', () => {
  it('routes by action in automatic mode, then falls back through every model', () => {
    expect(modelChain('explain', 'auto', models)).toEqual([
      'lite-2',
      'lite-1',
      'flash-2',
      'flash-1',
    ]);
    expect(modelChain('examples', 'auto', models)).toEqual([
      'lite-2',
      'lite-1',
      'flash-2',
      'flash-1',
    ]);
    expect(modelChain('kanji', 'auto', models)).toEqual(['flash-2', 'flash-1', 'lite-2', 'lite-1']);
    expect(modelChain('ask', 'auto', models)).toEqual(['flash-2', 'flash-1', 'lite-2', 'lite-1']);
  });

  it('follows a manual choice; lite stays on lite models', () => {
    expect(modelChain('explain', 'strong', models)).toEqual([
      'flash-2',
      'flash-1',
      'lite-2',
      'lite-1',
    ]);
    expect(modelChain('kanji', 'lite', models)).toEqual(['lite-2', 'lite-1']);
  });

  it('uses what is configured', () => {
    expect(modelChain('explain', 'auto', { strong: ['flash'], lite: [] })).toEqual(['flash']);
    expect(modelChain('kanji', 'lite', { strong: ['flash'], lite: [] })).toEqual(['flash']);
    expect(modelChain('kanji', 'auto', { strong: ['m'], lite: ['m'] })).toEqual(['m']);
  });

  it('reads comma-separated lists', () => {
    expect(modelList(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(modelList(undefined)).toEqual([]);
  });
});
