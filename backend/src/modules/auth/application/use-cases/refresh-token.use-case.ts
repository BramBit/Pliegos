import {
  AUTH_CREDENTIALS,
  AuthCredentials,
} from '../ports/auth-credentials.port';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  USER_REPOSITORY_PORT,
  UserRepositoryPort,
} from '../../domain/ports/user.repository.port';
import { AuthTokensOutput } from './login.use-case';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class RefreshTokenUseCase {
  constructor(
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepository: UserRepositoryPort,
    private readonly jwtService: JwtService,
    @Inject(AUTH_CREDENTIALS) private readonly credentials: AuthCredentials,
  ) {}

  async execute(input: { refreshToken: string }): Promise<AuthTokensOutput> {
    if (!input.refreshToken || input.refreshToken.trim() === '') {
      throw new UnauthorizedException('Missing refresh token');
    }

    const tokenHash = this.credentials.hashRefreshToken(
      input.refreshToken.trim(),
    );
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

    const newRawRefreshToken = this.credentials.createRefreshToken();
    const rotated = await this.userRepository.rotateRefreshToken({
      currentTokenId: storedToken.id,
      currentTokenHash: tokenHash,
      userId: user.id,
      nextTokenHash: this.credentials.hashRefreshToken(newRawRefreshToken),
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
