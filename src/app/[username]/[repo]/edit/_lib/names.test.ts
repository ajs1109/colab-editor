import { expect, it } from 'vitest';
import { listNames, pathFromEditUrl } from './names';

const people = (...names: string[]) => names.map((name) => ({ id: name, name, avatar: null }));

it('lists names, the reader first', () => {
  expect(listNames([])).toBe('');
  expect(listNames(people('ada'))).toBe('ada');
  expect(listNames(people('ada', 'bob'), 'bob')).toBe('you and ada');
  expect(listNames(people('ada', 'bob', 'eve'))).toBe('ada, bob and eve');
  expect(listNames(people('ada', 'bob', 'eve', 'me'), 'me')).toBe('you, ada and 2 others');
  expect(listNames([{ id: 'x', name: null, avatar: null }])).toBe('someone');
});

it('reads the open file from the address', () => {
  expect(pathFromEditUrl('/ada/notes/edit/src/a%20b/100%25.txt')).toBe('src/a b/100%.txt');
  expect(pathFromEditUrl('/ada/edit/edit/edit/%C3%A4%23.md')).toBe('edit/ä#.md');
  expect(pathFromEditUrl('/ada/notes/edit/50%/x')).toBe('50%/x');
});
