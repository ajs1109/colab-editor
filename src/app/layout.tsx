import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { cn } from '@/lib/utils';
import { AppProvider } from '../components/providers/AppProvider';
import { getVisitor } from '../components/providers/visitor';
import { SITE_NAME, siteUrl } from './site';

const fontSans = Inter({
  subsets: ['latin'],
  variable: '--font-sans',
});

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  applicationName: SITE_NAME,
  title: { default: `${SITE_NAME}: edit code together, live`, template: `%s · ${SITE_NAME}` },
  description:
    'Host your code and edit it together, live: shared cursors, drafts that survive a reload, commits with diffs, and public or private repositories.',
  // Without a title and description here, every page's own are used.
  openGraph: { type: 'website', siteName: SITE_NAME },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#09090b' },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const visitor = await getVisitor();

  return (
    // The theme's class is added before React starts.
    <html lang="en" suppressHydrationWarning>
      <body
        className={cn(
          'min-h-screen bg-background font-sans antialiased',
          fontSans.variable
        )}
      >
        <AppProvider visitor={visitor}>{children}</AppProvider>
      </body>
    </html>
  );
}
