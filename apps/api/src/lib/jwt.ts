import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.ts';
import { AppError } from './errors.ts';

export interface AccessTokenClaims {
  sub: string;
  email: string;
  platformRole: 'USER' | 'SUPER_ADMIN';
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(config.jwtSecret);
}

export async function signAccessToken(claims: AccessTokenClaims): Promise<string> {
  return new SignJWT({
    email: claims.email,
    platformRole: claims.platformRole,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(config.accessTokenTtl)
    .sign(getSecretKey());
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      (payload.platformRole !== 'USER' && payload.platformRole !== 'SUPER_ADMIN')
    ) {
      throw new AppError(401, 'INVALID_TOKEN', 'Token payload is invalid');
    }
    return {
      sub: payload.sub,
      email: payload.email,
      platformRole: payload.platformRole,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired access token');
  }
}
