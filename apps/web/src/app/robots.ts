import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const base =
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.NEXT_PUBLIC_SITE_URL ??
    'http://localhost:3000';
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/developers', '/signup', '/login', '/contact', '/terms', '/privacy'],
        disallow: ['/dashboard/', '/ops/', '/api/'],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  };
}
