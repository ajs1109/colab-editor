import { createHmac, timingSafeEqual } from 'node:crypto';

const ROLES = ['anon', 'authenticated', 'service_role'];
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const hmac = (text, secret) => createHmac('sha256', secret).update(text).digest();

export function sign(claims, secret) {
  const text = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`;
  return `${text}.${hmac(text, secret).toString('base64url')}`;
}

/** Returns the claims, or throws an Error whose message can be shown to the client. */
export function verify(token, secret) {
  const [header, payload, signature, ...rest] = String(token ?? '').split('.');
  let claims;
  try {
    if (rest.length || JSON.parse(Buffer.from(header, 'base64url')).alg !== 'HS256') throw new Error();
    const expected = hmac(`${header}.${payload}`, secret);
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error();
    claims = JSON.parse(Buffer.from(payload, 'base64url'));
  } catch {
    throw new Error('Invalid token');
  }
  if (claims.exp && claims.exp <= Date.now() / 1000) throw new Error('Token has expired');
  if (!ROLES.includes(claims.role)) throw new Error('Token has no usable role');
  return claims;
}
