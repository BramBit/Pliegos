import { UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from './auth.guard';
import type { CurrentUserPayload } from './current-user.decorator';

describe('AuthGuard token claims', () => {
  const jwt = new JwtService({
    secret: 'test-only-signing-secret-32-characters',
  });
  const guard = new AuthGuard(new Reflector(), jwt);

  function signedRequest(claims: Record<string, unknown>) {
    const request: {
      headers: { authorization: string };
      path: string;
      user?: CurrentUserPayload;
    } = {
      headers: { authorization: `Bearer ${jwt.sign(claims)}` },
      path: '/profiles',
    };
    return {
      request,
      context: new ExecutionContextHost(
        [request],
        class TestController {},
        () => {},
      ),
    };
  }

  it('exposes the validated subject and role', async () => {
    const { request, context } = signedRequest({ sub: 'user-1', role: 'user' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual({ sub: 'user-1', role: 'user' });
  });

  it.each([
    { sub: 'user-1', role: 'unknown' },
    { role: 'admin' },
    { sub: '', role: 'admin' },
  ])(
    'rejects signed tokens with malformed application claims %#',
    async (claims) => {
      const { request, context } = signedRequest(claims);
      await expect(guard.canActivate(context)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(request.user).toBeUndefined();
    },
  );
});
