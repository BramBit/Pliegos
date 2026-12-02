import { Controller, Get, INestApplication, Req } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import {
  RequestWithClientIp,
  resolveSecurityIp,
} from './modules/shared/infrastructure/http/security-ip';
import { setupSecurity } from './setup-app';

@Controller()
class ClientIpController {
  @Get()
  getClientIp(@Req() req: RequestWithClientIp) {
    return { ip: resolveSecurityIp(req) };
  }
}

async function createApp(trustedProxyIps: string[]): Promise<INestApplication> {
  const module = await Test.createTestingModule({
    controllers: [ClientIpController],
    imports: [
      ThrottlerModule.forRoot({
        getTracker: resolveSecurityIp,
        throttlers: [{ ttl: 60_000, limit: 2 }],
      }),
    ],
    providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  setupSecurity(app, { trustedProxyIps });
  await app.listen(0, '127.0.0.1');
  return app;
}

describe('HTTP client IP trust policy', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app?.close();
  });

  it.each([{ trustedProxyIps: [] }, { trustedProxyIps: ['192.0.2.9'] }])(
    'uses the direct peer and shares its rate limit with list $trustedProxyIps',
    async ({ trustedProxyIps }) => {
      app = await createApp(trustedProxyIps);
      const http = request(app.getHttpServer());

      await http.get('/').expect(200, { ip: '127.0.0.1' });
      await http
        .get('/')
        .set('X-Forwarded-For', 'invalid, 198.51.100.1')
        .set('X-Real-IP', '198.51.100.2')
        .expect(200, { ip: '127.0.0.1' });
      await http.get('/').set('X-Forwarded-For', '198.51.100.3').expect(429);
    },
  );

  it('uses the first untrusted hop even when other addresses precede it', async () => {
    app = await createApp(['127.0.0.1', '192.0.2.9', '2001:db8:1::9']);
    const http = request(app.getHttpServer());

    await http
      .get('/')
      .set('X-Forwarded-For', '198.51.100.8, 192.0.2.9, 2001:db8:1::9')
      .expect(200, { ip: '198.51.100.8' });
    await http
      .get('/')
      .set('X-Forwarded-For', '198.51.100.7, 198.51.100.8, 192.0.2.9')
      .expect(200, { ip: '198.51.100.8' });
    await http.get('/').set('X-Forwarded-For', '198.51.100.8').expect(429);
  });

  it('normalizes mapped IPv4 and groups native IPv6 by /64', async () => {
    app = await createApp(['127.0.0.1']);
    const http = request(app.getHttpServer());

    for (const address of ['::ffff:c633:6408', '198.51.100.8']) {
      await http.get('/').set('X-Forwarded-For', address).expect(200, {
        ip: '198.51.100.8',
      });
    }
    await http
      .get('/')
      .set('X-Forwarded-For', '::ffff:198.51.100.8')
      .expect(429);

    for (const address of ['2001:0db8:0001::1', '2001:db8:1::2']) {
      await http.get('/').set('X-Forwarded-For', address).expect(200, {
        ip: '2001:db8:1::/64',
      });
    }
    await http.get('/').set('X-Forwarded-For', '2001:db8:1::3').expect(429);
  });

  it('rejects a malformed IP selected from a trusted proxy', async () => {
    app = await createApp(['127.0.0.1']);
    await request(app.getHttpServer())
      .get('/')
      .set('X-Forwarded-For', 'not-an-ip')
      .expect(400);
  });
});
