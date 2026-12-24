// Only optimise images from this project's own Supabase storage.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL)
  : null;

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      ...(supabaseUrl
        ? [{ protocol: supabaseUrl.protocol.slice(0, -1), hostname: supabaseUrl.hostname, port: supabaseUrl.port }]
        : []),
      { protocol: 'https', hostname: 'avatars.githubusercontent.com' }, // GitHub avatars
      { protocol: 'https', hostname: 'lh3.googleusercontent.com' }, // Google avatars
      { protocol: 'https', hostname: 'placehold.jp' },
    ],
  },
};

module.exports = nextConfig;
