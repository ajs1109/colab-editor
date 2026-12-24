import { expect, it } from 'vitest';
import { listNames } from './names';

const people = (...names: string[]) => names.map((name) => ({ id: name, name, avatar: null }));

it('lists names, the reader first', () => {
  expect(listNames([])).toBe('');
  expect(listNames(people('ada'))).toBe('ada');
  expect(listNames(people('ada', 'bob'), 'bob')).toBe('you and ada');
  expect(listNames(people('ada', 'bob', 'eve'))).toBe('ada, bob and eve');
  expect(listNames(people('ada', 'bob', 'eve', 'me'), 'me')).toBe('you, ada and 2 others');
  expect(listNames([{ id: 'x', name: null, avatar: null }])).toBe('someone');
});
