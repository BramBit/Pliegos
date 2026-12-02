import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  USER_REPOSITORY_PORT,
  UserRepositoryPort,
} from '../../domain/ports/user.repository.port';
import {
  generateRefreshTokenString,
  hashToken,
} from '../../infrastructure/security/token-hasher';
import { AuthTokensOutput } from './login.use-case';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class RefreshTokenUseCase {
  constructor(
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepository: UserRepositoryPort,
    private readonly jwtService: JwtService,
  ) {}

  async execute(input: { refreshToken: string }): Promise<AuthTokensOutput> {
    if (!input.refreshToken || input.refreshToken.trim() === '') {
      throw new UnauthorizedException('Missing refresh token');
    }

    const tokenHash = hashToken(input.refreshToken.trim());
    const storedToken = await this.userRepository.findRefreshToken(tokenHash);

    if (!storedToken) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (storedToken.revokedAt !== null) {
      throw new UnauthorizedException('Refresh token has already been revoked');
    }

    if (storedToken.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Refresh token has expired');
    }

    const user = await this.userRepository.findById(storedToken.userId);
    if (!user) {
      throw new UnauthorizedException('User no longer exists');
    }

    const newRawRefreshToken = generateRefreshTokenString();
    const rotated = await this.userRepository.rotateRefreshToken({
      currentTokenId: storedToken.id,
      currentTokenHash: tokenHash,
      userId: user.id,
      nextTokenHash: hashToken(newRawRefreshToken),
      nextExpiresAt: new Date(Date.now() + SEVEN_DAYS_MS),
    });
    if (!rotated) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      role: user.role,
    });

    return {
      accessToken,
      refreshToken: newRawRefreshToken,
    };
  }
}
