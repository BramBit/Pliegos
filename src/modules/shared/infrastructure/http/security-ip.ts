import { isIP } from 'node:net';
import { BadRequestException } from '@nestjs/common';
import { normalizeIp } from '@nestjs/throttler';

export interface RequestWithClientIp {
  readonly ip?: string;
  readonly socket?: { readonly remoteAddress?: string };
}

export function resolveSecurityIp(request: RequestWithClientIp): string {
  // Express applies the configured trust policy before exposing req.ip.
  const address = request.ip ?? request.socket?.remoteAddress;
  if (!address || !isIP(address)) {
    throw new BadRequestException('Invalid client IP');
  }
  return normalizeIp(address);
}
