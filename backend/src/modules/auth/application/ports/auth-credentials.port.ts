export const AUTH_CREDENTIALS = Symbol('AUTH_CREDENTIALS');
export const LOGIN_ATTEMPTS = Symbol('LOGIN_ATTEMPTS');

export interface AuthCredentials {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, passwordHash: string): Promise<boolean>;
  createRefreshToken(): string;
  hashRefreshToken(token: string): string;
}

export interface LoginAttempts {
  isBlocked(ip: string, email: string): boolean;
  recordFailure(ip: string, email: string): void;
  recordSuccess(ip: string, email: string): void;
}
