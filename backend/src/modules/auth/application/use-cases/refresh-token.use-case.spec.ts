import { createHash, randomBytes } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { asUserId } from '../../../shared/domain/typed-id';
import { RefreshToken, User } from '../../domain/entities/user.entity';
import { UserRepositoryPort } from '../../domain/ports/user.repository.port';
import { RefreshTokenUseCase } from './refresh-token.use-case';

describe('RefreshTokenUseCase', () => {
  const now = new Date('2026-05-01T00:00:00Z');
  const rawToken = 'unit-test-refresh-token';
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const user: User = {
    id: asUserId('user-1'),
    email: 'user@example.test',
    passwordHash: 'unused',
    role: 'user',
    createdAt: now,
  };
  const activeToken: RefreshToken = {
    id: 'token-1',
    userId: user.id,
    tokenHash,
    expiresAt: new Date('2026-05-02T00:00:00Z'),
    revokedAt: null,
    createdAt: now,
  };
  const repository: jest.Mocked<UserRepositoryPort> = {
    create: jest.fn(),
    findByEmail: jest.fn(),
    findById: jest.fn(),
    createRefreshToken: jest.fn(),
    findRefreshToken: jest.fn(),
    rotateRefreshToken: jest.fn(),
    revokeRefreshToken: jest.fn(),
    revokeAllUserRefreshTokens: jest.fn(),
  };
  const jwt = new JwtService({ secret: randomBytes(32) });
  const useCase = new RefreshTokenUseCase(repository, jwt, {
    hashPassword: jest.fn(),
    verifyPassword: jest.fn(),
    createRefreshToken: () => 'ab'.repeat(40),
    hashRefreshToken: (token) =>
      createHash('sha256').update(token).digest('hex'),
  });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
    jest.spyOn(jwt, 'signAsync');
    repository.findRefreshToken.mockResolvedValue(activeToken);
    repository.findById.mockResolvedValue(user);
    repository.rotateRefreshToken.mockResolvedValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('signs the access token after rotation and returns the persisted successor', async () => {
    repository.rotateRefreshToken.mockImplementation(async () => {
      expect(jwt.signAsync).not.toHaveBeenCalled();
      return true;
    });

    const result = await useCase.execute({ refreshToken: ` ${rawToken} ` });

    expect(repository.findRefreshToken).toHaveBeenCalledWith(tokenHash);
    expect(result.refreshToken).toMatch(/^[a-f0-9]{80}$/);
    expect(repository.rotateRefreshToken).toHaveBeenCalledWith({
      currentTokenId: activeToken.id,
      currentTokenHash: tokenHash,
      userId: user.id,
      nextTokenHash: createHash('sha256')
        .update(result.refreshToken)
        .digest('hex'),
      nextExpiresAt: new Date('2026-05-08T00:00:00Z'),
    });
    expect(jwt.verify(result.accessToken)).toMatchObject({
      sub: user.id,
      role: user.role,
    });
  });

  it.each([
    ['unknown', null],
    ['expired', { ...activeToken, expiresAt: now }],
    ['revoked', { ...activeToken, revokedAt: now }],
  ])('rejects a %s token before rotation or signing', async (_, stored) => {
    repository.findRefreshToken.mockResolvedValue(stored);

    await expect(useCase.execute({ refreshToken: rawToken })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(repository.rotateRefreshToken).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('rejects when an initially valid token is no longer active at rotation', async () => {
    repository.rotateRefreshToken.mockResolvedValue(false);

    await expect(useCase.execute({ refreshToken: rawToken })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('propagates a rotation storage failure without signing an access token', async () => {
    const failure = new Error('Storage unavailable');
    repository.rotateRefreshToken.mockRejectedValue(failure);

    await expect(useCase.execute({ refreshToken: rawToken })).rejects.toBe(
      failure,
    );
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });
});
