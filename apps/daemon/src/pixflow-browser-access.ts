import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';

export type BrowserGrant = { scope: 'editor' | 'admin'; user: number; blog: number; exp: number };
type BrowserPairing = { identity: { keyThumbprint: string }; installationPublicKey: JsonWebKey };

export function verifyBrowserAccess(raw: unknown, pairing: BrowserPairing | null, site: string, origin: string, now: number): BrowserGrant | null {
  if (!pairing || typeof raw !== 'string' || raw.length > 4096 || !/^[\w-]+\.[\w-]+$/u.test(raw)) return null;
  try {
    const [encoded, signatures] = raw.split('.') as [string, string];
    const signature = JSON.parse(Buffer.from(signatures, 'base64url').toString('utf8'))[pairing.identity.keyThumbprint];
    if (typeof signature !== 'string' || !/^[\w-]+$/u.test(signature)) return null;
    const key = createPublicKey({ key: pairing.installationPublicKey, format: 'jwk' });
    if (!verify('RSA-SHA256', Buffer.from('pixflow-browser-access-v1\n' + encoded), key, Buffer.from(signature, 'base64url'))) return null;
    const claims = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (claims.site !== site.replace(/\/+$/u, '') || new URL(site).origin !== origin
      || !Number.isSafeInteger(claims.user) || claims.user <= 0 || !Number.isSafeInteger(claims.blog) || claims.blog <= 0
      || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) || claims.iat > now + 30
      || claims.exp <= now || claims.exp <= claims.iat || claims.exp - claims.iat > 120
      || !['editor', 'admin'].includes(claims.scope)) return null;
    return { scope: claims.scope, user: claims.user, blog: claims.blog, exp: claims.exp };
  } catch { return null; }
}
