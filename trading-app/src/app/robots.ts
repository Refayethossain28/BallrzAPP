import type { MetadataRoute } from 'next'

// /robots.txt — the app pages may be indexed; the API routes may not.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: '/api/' },
  }
}
