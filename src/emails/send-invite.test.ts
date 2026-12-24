import { render } from '@react-email/components';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inviteMessage, sendInviteEmail, siteOrigin } from './send-invite';

const send = vi.hoisted(() => vi.fn());
const Resend = vi.hoisted(() => vi.fn());
vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
    constructor(key: string) {
      Resend(key);
    }
  },
}));

const id = '00000000-0000-4000-8000-000000000001';
const invite = { to: 'new@example.com', projectId: id, inviter: 'adam', owner: 'olivia', project: 'site' };
const message = (names: Partial<typeof invite> = {}) => inviteMessage('https://colab.example', { ...invite, ...names });

beforeEach(() => {
  send.mockReset().mockResolvedValue({ data: { id: 'x' }, error: null });
  Resend.mockReset();
  vi.stubEnv('RESEND_API_KEY', 're_test');
  vi.stubEnv('INVITE_FROM_EMAIL', 'Colab <invites@colab.example>');
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://colab.example/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sendInviteEmail', () => {
  it('sends to the one address, with a link to the invitation', async () => {
    expect(await sendInviteEmail(invite)).toBe('sent');
    expect(send).toHaveBeenCalledExactlyOnceWith({
      from: 'Colab <invites@colab.example>',
      to: ['new@example.com'],
      subject: 'adam invited you to olivia/site',
      text: expect.stringContaining(`https://colab.example/invites/${id}`),
      react: expect.anything(),
    });
  });

  it.each(['RESEND_API_KEY', 'INVITE_FROM_EMAIL', 'NEXT_PUBLIC_SITE_URL'])('sends nothing without %s', async (name) => {
    vi.stubEnv(name, '');
    expect(await sendInviteEmail(invite)).toBe('not_configured');
    expect(Resend).not.toHaveBeenCalled(); // its constructor throws without a key
  });

  it('reports failures without throwing or logging the address', async () => {
    send.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'bad new@example.com' } });
    expect(await sendInviteEmail(invite)).toBe('failed');
    send.mockRejectedValue(new Error('new@example.com unreachable'));
    expect(await sendInviteEmail(invite)).toBe('failed');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('new@example.com');
  });

  it('gives up on a server that does not answer', async () => {
    vi.useFakeTimers();
    send.mockReturnValue(new Promise(() => {}));
    const result = sendInviteEmail(invite);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe('failed');
  });
});

it('only accepts a web address as the site address', () => {
  for (const [value, origin] of [
    ['https://colab.example/some/path', 'https://colab.example'], ['http://localhost:3000', 'http://localhost:3000'],
    ['javascript:alert(1)', null], ['colab.example', null], ['', null],
  ]) {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', value!);
    expect(siteOrigin()).toBe(origin);
  }
});

describe('names in the email', () => {
  it('leaves out names that do not follow the rules, such as those of old rows', async () => {
    for (const bad of ['a\r\nBcc: x@example.com', '<a href="https://evil.example">x</a>', 'Win a prize!', '']) {
      const { subject, text, react } = message({ inviter: bad, project: bad });
      expect(subject).toBe('Someone invited you to a project');
      const html = await render(react);
      for (const out of [text, html]) expect(out).not.toMatch(/evil|Bcc|prize/);
    }
  });

  it('gives mail apps nothing to turn into a link to elsewhere', async () => {
    const { text, react } = message({ project: 'www.evil.com' });
    expect(text).not.toContain('evil');
    const html = await render(react);
    const outsideLinks = html.replace(/<a\b[\s\S]*?<\/a>/g, '');
    expect(html).toContain('www.evil.com');
    expect(outsideLinks).not.toContain('evil');
    const targets = Array.from(html.matchAll(/href="([^"]*)"/g), (match) => match[1]);
    expect(new Set(targets)).toEqual(new Set([`https://colab.example/invites/${id}`]));
  });
});
