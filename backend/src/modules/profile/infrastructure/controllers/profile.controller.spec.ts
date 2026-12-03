import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../../../auth/infrastructure/security/auth.guard';
import { GlobalExceptionFilter } from '../../../shared/infrastructure/http/global-exception.filter';
import { ConfigureProfileUseCase } from '../../application/use-cases/configure-profile.use-case';
import { DeleteProfileUseCase } from '../../application/use-cases/delete-profile.use-case';
import { GetProfilesByOwnerUseCase } from '../../application/use-cases/get-profiles-by-owner.use-case';
import { ProfileAccessService } from '../../application/services/profile-access.service';
import { InMemoryProfileRepository } from '../../testing/in-memory-profile.repository';
import { ProfileController } from './profile.controller';

describe('Profile HTTP ownership contract (in-memory repository and queue)', () => {
  let app: INestApplication;
  const repository = new InMemoryProfileRepository();
  const refresh = { enqueueRefresh: jest.fn() };
  const jwt = new JwtService({ secret: randomBytes(32) });
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const a = 'Bearer ' + jwt.sign({ sub: ownerA, role: 'user' });
  const b = 'Bearer ' + jwt.sign({ sub: ownerB, role: 'user' });
  const body = { sector: 'Consultoría', preferences: {} };
  let id: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ProfileController],
      providers: [
        {
          provide: ConfigureProfileUseCase,
          useValue: new ConfigureProfileUseCase(repository, refresh),
        },
        {
          provide: GetProfilesByOwnerUseCase,
          useValue: new GetProfilesByOwnerUseCase(repository),
        },
        {
          provide: DeleteProfileUseCase,
          useValue: new DeleteProfileUseCase(repository),
        },
        {
          provide: ProfileAccessService,
          useValue: new ProfileAccessService(repository),
        },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalGuards(new AuthGuard(app.get(Reflector), jwt));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.listen(0, '127.0.0.1');
  });
  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    repository.profiles.clear();
    refresh.enqueueRefresh.mockClear();
    const response = await request(app.getHttpServer())
      .post('/profiles')
      .set('Authorization', a)
      .send(body)
      .expect(201);
    id = response.body.id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.body.ownerId).toBe(ownerA);
    expect(refresh.enqueueRefresh).toHaveBeenCalledWith(id);
    refresh.enqueueRefresh.mockClear();
  });

  it.each(['ownerId', 'profileId'])(
    'rejects %s in both write bodies before persistence or enqueue',
    async (field) => {
      const before = [...repository.profiles.values()];
      const create = jest.spyOn(repository, 'create');
      const update = jest.spyOn(repository, 'updateOwned');
      try {
        const client = request(app.getHttpServer());
        for (const op of [
          client.post('/profiles'),
          client.put('/profiles/' + id),
        ]) {
          const res = await op
            .set('Authorization', b)
            .send({ ...body, [field]: field === 'profileId' ? id : ownerA })
            .expect(400);
          expect(res.body.message).toBe('Validation failed');
          expect(res.body.errors).toEqual(
            expect.arrayContaining([expect.objectContaining({ path: field })]),
          );
        }
        expect(create).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect([...repository.profiles.values()]).toEqual(before);
        expect(refresh.enqueueRefresh).not.toHaveBeenCalled();
      } finally {
        create.mockRestore();
        update.mockRestore();
      }
    },
  );

  it('returns the same 404 envelope for missing and foreign resources, without effects', async () => {
    const before = [...repository.profiles.values()];
    const client = request(app.getHttpServer());
    for (const target of [id, randomUUID()]) {
      const path = '/profiles/' + target;
      for (const op of [
        client.get(path),
        client.put(path).send(body),
        client.delete(path),
      ]) {
        const res = await op.set('Authorization', b).expect(404);
        expect(res.body).toMatchObject({
          error: 'ProfileNotFoundError',
          statusCode: 404,
        });
      }
    }
    expect([...repository.profiles.values()]).toEqual(before);
    expect(refresh.enqueueRefresh).not.toHaveBeenCalled();
  });

  it.each([
    { target: 'owned', status: 400, error: 'ValidationError' },
    { target: 'foreign', status: 404, error: 'ProfileNotFoundError' },
    { target: 'missing', status: 404, error: 'ProfileNotFoundError' },
  ])(
    'returns $status for a domain-invalid update to a $target profile',
    async ({ target, status, error }) => {
      const profileId = target === 'missing' ? randomUUID() : id;
      const token = target === 'foreign' ? b : a;
      const before = structuredClone([...repository.profiles.values()]);
      const create = jest.spyOn(repository, 'create');
      const update = jest.spyOn(repository, 'updateOwned');
      const remove = jest.spyOn(repository, 'deleteOwned');
      try {
        const response = await request(app.getHttpServer())
          .put('/profiles/' + profileId)
          .set('Authorization', token)
          .send({ ...body, sector: '   ' });
        expect([...repository.profiles.values()]).toEqual(before);
        expect(create).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(refresh.enqueueRefresh).not.toHaveBeenCalled();
        expect(response.status).toBe(status);
        expect(response.body).toMatchObject({ statusCode: status, error });
        if (target === 'owned')
          expect(response.body.details).toEqual(['sector']);
      } finally {
        create.mockRestore();
        update.mockRestore();
        remove.mockRestore();
      }
    },
  );

  it('updates by route ID for the authenticated owner and enqueues one refresh', async () => {
    const res = await request(app.getHttpServer())
      .put('/profiles/' + id)
      .set('Authorization', a)
      .send({ ...body, sector: 'Servicios' })
      .expect(200);
    expect(res.body).toMatchObject({
      id,
      ownerId: ownerA,
      sector: 'Servicios',
    });
    expect(refresh.enqueueRefresh.mock.calls).toEqual([[id]]);
  });

  it.each([
    undefined,
    'Bearer ' + jwt.sign({ role: 'user' }),
    'Bearer ' + jwt.sign({ role: 'user', sub: 'invalid-subject' }),
  ])(
    'requires a valid identity on every profile route',
    async (authorization) => {
      const client = request(app.getHttpServer());
      const path = '/profiles/' + id;
      const before = [...repository.profiles.values()];
      for (const op of [
        client.get('/profiles'),
        client.post('/profiles').send(body),
        client.get(path),
        client.put(path).send(body),
        client.delete(path),
      ]) {
        if (authorization) op.set('Authorization', authorization);
        await op.expect(401);
      }
      expect([...repository.profiles.values()]).toEqual(before);
      expect(refresh.enqueueRefresh).not.toHaveBeenCalled();
    },
  );
});
