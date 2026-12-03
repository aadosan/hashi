import { describe, expect, it } from 'vitest';
import { buildEnv, fullVersion } from '../../src/app/build-label.js';

describe('build label', () => {
  it('maps Netlify deploy contexts to environments', () => {
    expect(buildEnv('production')).toBe('production');
    expect(buildEnv('branch-deploy')).toBe('staging');
    expect(buildEnv('deploy-preview')).toBe('preview');
    expect(buildEnv('dev')).toBe('development');
  });

  it('puts the commit into SemVer build metadata', () => {
    expect(fullVersion('1.0.0', 'f4798d4')).toBe('1.0.0+f4798d4');
    expect(fullVersion('1.0.0', '')).toBe('1.0.0');
  });
});
