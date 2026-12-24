import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, errorMessage, sendJson } from './api';
import { projects, repoPath } from './projects';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);
afterEach(() => fetchMock.mockReset());

const answer = (status: number, body: unknown) => fetchMock.mockImplementation(async () => Response.json(body, { status }));

it('calls the repository API under the owner’s name', async () => {
  answer(200, { ok: true });
  await projects.setClosed('ada', 'a.b', true);
  await projects.delete('ada', 'a.b');
  expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url, init.body])).toEqual([
    ['PATCH', '/api/repo/ada/a.b', '{"closed":true}'],
    ['DELETE', '/api/repo/ada/a.b', '{"confirm":"a.b"}'],
  ]);
  expect(repoPath('a/b', 'c?d')).toBe('/a%2Fb/c%3Fd');
});

it('passes on messages meant for the user, and no others', async () => {
  const failure = () => sendJson('PATCH', '/x', {}).then(() => { throw new Error('succeeded'); }, (error: ApiError) => error);
  answer(409, { error: 'Taken' });
  expect(await failure()).toMatchObject({ message: 'Taken', status: 409 });
  answer(500, { error: 'relation "users" …' });
  expect((await failure()).message).toMatch(/went wrong/);
  fetchMock.mockResolvedValue(new Response('<html>', { status: 404 }));
  expect((await failure()).message).toMatch(/went wrong/);
  fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
  expect((await failure()).message).toMatch(/connection/);
  expect(errorMessage(new ApiError('Taken', 409))).toBe('Taken');
  expect(errorMessage(new Error('internal detail'))).toMatch(/went wrong/);
});
