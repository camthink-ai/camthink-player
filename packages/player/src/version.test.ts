import { describe, expect, it } from 'vitest';
import packageJson from '../package.json';
import { VERSION } from './index';

describe('library version', () => {
  it('exports the package version from the public entry point', () => {
    expect(VERSION).toBe(packageJson.version);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
  });
});
