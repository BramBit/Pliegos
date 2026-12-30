import {
  AUTH_CREDENTIALS,
  AuthCredentials,
} from '../ports/auth-credentials.port';
import { Inject, Injectable } from '@nestjs/common';
import {
  USER_REPOSITORY_PORT,
  UserRepositoryPort,
} from '../../domain/ports/user.repository.port';

export interface LogoutOutput {
  success: boolean;
  message: string;
}

@Injectable()
export class LogoutUseCase {
  constructor(
    @Inject(USER_REPOSITORY_PORT)
    private readonly userRepository: UserRepositoryPort,
    @Inject(AUTH_CREDENTIALS) private readonly credentials: AuthCredentials,
  ) {}

  async execute(input: { refreshToken?: string }): Promise<LogoutOutput> {
    if (input.refreshToken && input.refreshToken.trim() !== '') {
      const tokenHash = this.credentials.hashRefreshToken(
        input.refreshToken.trim(),
      );
      await this.userRepository.revokeRefreshToken(tokenHash);
    }

    return {
      success: true,
      message: 'Logged out successfully',
    };
  }
}
