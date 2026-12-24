import { describe, expect, it } from 'vitest';
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_README_BYTES,
  validateDescription,
  validateProjectName,
  validateReadme,
} from './validation';

describe('validateProjectName', () => {
  it.each(['a', 'my-project', 'My_Project.v2', '-', 'a.', 'git', 'a.git.txt', 'x'.repeat(100)])(
    'accepts %s',
    (name) => expect(validateProjectName(name)).toBeNull()
  );

  it.each(['', ' ', 'my project', 'a/b', 'café', 'a\n', '.', '..', '.hidden', 'repo.git', 'x'.repeat(101)])(
    'rejects %j',
    (name) => expect(validateProjectName(name)).toEqual(expect.any(String))
  );
});

describe('validateDescription', () => {
  it('limits the length and rejects null characters', () => {
    expect(validateDescription('')).toBeNull();
    expect(validateDescription('x'.repeat(MAX_DESCRIPTION_LENGTH))).toBeNull();
    expect(validateDescription('x'.repeat(MAX_DESCRIPTION_LENGTH + 1))).not.toBeNull();
    expect(validateDescription('a\0b')).not.toBeNull();
  });
});

describe('validateReadme', () => {
  it('limits the size in bytes, not characters', () => {
    expect(validateReadme('x'.repeat(MAX_README_BYTES))).toBeNull();
    expect(validateReadme('x'.repeat(MAX_README_BYTES + 1))).not.toBeNull();
    expect(validateReadme('é'.repeat(MAX_README_BYTES / 2))).toBeNull();
    expect(validateReadme('é'.repeat(MAX_README_BYTES / 2 + 1))).not.toBeNull();
  });

  it('rejects null characters', () => {
    expect(validateReadme('a\0b')).not.toBeNull();
  });
});
