// The email for an invitation by address. The project's name and the usernames are the
// only text in it that users chose. A name can look like a web address ("evil.com" is a
// valid project name), which mail apps turn into a link; inside a link of ours they don't.
import * as React from 'react'; // for vitest and `email dev`, which compile JSX the old way
import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';

export interface InviteUserEmailProps {
  /** Null when a name can't be shown safely; see send-invite.ts. */
  inviter: string | null;
  project: string | null;
  inviteLink: string;
}

const text = { fontSize: '14px', lineHeight: '24px', color: '#18181b' };
const muted = { ...text, fontSize: '12px', lineHeight: '20px', color: '#71717a' };

export function InviteUserEmail({ inviter, project, inviteLink }: InviteUserEmailProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{`${inviter ?? 'Someone'} invited you to work together on Colab Editor`}</Preview>
      <Body style={{ backgroundColor: '#ffffff', fontFamily: 'Helvetica, Arial, sans-serif' }}>
        <Container
          style={{ border: '1px solid #e4e4e7', borderRadius: '8px', margin: '40px auto', maxWidth: '465px', padding: '24px' }}
        >
          <Heading as="h1" style={{ ...text, fontSize: '22px', lineHeight: '30px', margin: '0 0 16px' }}>
            You&apos;re invited to a project
          </Heading>
          <Text style={text}>
            <strong>{inviter ?? 'Someone'}</strong> invited you to{' '}
            {project ? (
              <Link href={inviteLink} style={{ color: '#18181b', fontWeight: 'bold', wordBreak: 'break-word' }}>
                {project}
              </Link>
            ) : (
              'a project'
            )}{' '}
            on Colab Editor.
          </Text>
          <Section style={{ margin: '24px 0' }}>
            <Button
              href={inviteLink}
              style={{ backgroundColor: '#15803d', borderRadius: '6px', color: '#ffffff', fontSize: '14px', fontWeight: 'bold', padding: '12px 20px' }}
            >
              View invitation
            </Button>
          </Section>
          <Text style={text}>
            Or open this address:{' '}
            <Link href={inviteLink} style={{ color: '#2563eb', wordBreak: 'break-all' }}>
              {inviteLink}
            </Link>
          </Text>
          <Hr style={{ borderColor: '#e4e4e7', margin: '24px 0' }} />
          <Text style={{ ...muted, margin: 0 }}>
            Sign in or sign up with the address this email was sent to. If you weren&apos;t expecting it, you can
            ignore it.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

InviteUserEmail.PreviewProps = {
  inviter: 'jane',
  project: 'jane/enigma',
  inviteLink: 'https://example.com/invites/00000000-0000-0000-0000-000000000000',
} satisfies InviteUserEmailProps;

export default InviteUserEmail;
