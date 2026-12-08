import { AccountRequestService } from './account-request.service.js';
import { randomBytes } from 'node:crypto';
import { MfaService, authScope } from './mfa.service.js';
import { assertNewPassword } from './password.policy.js';
import { isVerifiedPractitioner } from '../common/practitioner.policy.js';
import { JWT_ALGORITHM } from '../common/config/jwt.config.js';
import { assertClinicStatus } from '../common/clinic-status.policy.js';
import { Injectable, UnauthorizedException, ForbiddenException, BadRequestException, Inject, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionService } from './session.service.js';
import { RateLimiterService } from '../common/services/rate-limiter.service.js';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RegisterClinicDto } from './dto/register-clinic.dto.js';

const dummyPasswordHashes = new Map(Array.from({ length: 9 }, (_, index) => {
  const rounds = index + 4;
  return [rounds, bcrypt.hashSync(randomBytes(32).toString('hex'), rounds)] as const;
}));
const dummyPasswordHash = dummyPasswordHashes.get(12)!;

@Injectable()
export class AuthService {
  private storageDir = path.resolve(process.cwd(), 'storage');

  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(JwtService) private jwtService: JwtService,
    @Inject(SessionService) private sessionService: SessionService,
    @Optional() @Inject(RateLimiterService) private rateLimiter?: RateLimiterService,
    @Optional() @Inject(AuditLogService) private auditLog?: AuditLogService,
    @Optional() @Inject(MfaService) private mfa?: MfaService,
    @Optional() @Inject(AccountRequestService) private requests?: AccountRequestService,
  ) {}

  private logSecurityEvent(
    clinicId: string | null | undefined,
    action: string,
    actorName: string,
    actorRole: string,
    description: string,
    severity: 'info' | 'warn' | 'success' = 'info',
  ) {
    if (this.auditLog) {
      this.auditLog.recordEvent({
        clinicId,
        module: 'Security',
        action,
        actorName,
        actorRole,
        description,
        severity,
        outcome: action.includes('FAILED') ? 'FAILURE' : action.includes('DENIED') ? 'BLOCKED' : 'SUCCESS',
      });
      return;
    }

    if (!clinicId) return;
    try {
      const dir = path.join(this.storageDir, 'security-audits');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${clinicId}.json`);
      let logs = [];
      if (fs.existsSync(file)) {
        logs = JSON.parse(fs.readFileSync(file, 'utf-8'));
      }
      logs.unshift({
        id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        module: 'Security',
        action,
        actorName,
        actorRole,
        description,
        severity,
        outcome: action.includes('FAILED') ? 'FAILURE' : action.includes('DENIED') ? 'BLOCKED' : 'SUCCESS',
      });
      fs.writeFileSync(file, JSON.stringify(logs.slice(0, 100), null, 2), 'utf-8');
    } catch {}
  }

  async validateUser(email: string, pass: string): Promise<any> {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: {
        clinic: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
          },
        },
      },
    });

    const hash = user?.passwordHash || dummyPasswordHash;
    const isMatch = await bcrypt.compare(pass, hash);
    // Legacy hashes have lower work factors. Compensate to the same total bcrypt
    // work as cost 12, so unknown accounts cannot be distinguished from legacy ones.
    const rounds = bcrypt.getRounds(hash);
    for (let cost = rounds; cost >= 4 && cost < 12; cost++) {
      await bcrypt.compare(pass, dummyPasswordHashes.get(cost)!);
    }
    if (!user || !user.isActive || !isMatch) {
      return null;
    }

    const { passwordHash: _passwordHash, mfaSecret: _mfaSecret, mfaPendingSecret: _mfaPendingSecret, mfaRecoveryHashes: _mfaRecoveryHashes, ...result } = user;
    return result;
  }

  async login(loginDto: LoginDto, meta?: { userAgent?: string; ipAddress?: string }, platformAdminOnly = false) {
    const user = await this.validateUser(loginDto.email, loginDto.password);
    if (!user) {
      if (this.rateLimiter) {
        await this.rateLimiter.recordFailedLogin(meta?.ipAddress || '127.0.0.1', loginDto.email);
      }

      this.logSecurityEvent(null, 'LOGIN_FAILED', 'Unauthenticated', 'UNKNOWN', 'Failed authentication attempt', 'warn');
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (platformAdminOnly && user.isPlatformAdmin !== true) {
      this.logSecurityEvent(user.clinicId, 'PLATFORM_LOGIN_DENIED', user.fullName, user.role,
        'Platform login denied: account is not a platform administrator.', 'warn');
      throw new ForbiddenException('Platform administrator access is required.');
    }

    if (user.mfaEnabled) {
      if (!loginDto.code || !this.mfa) {
        await this.rateLimiter?.recordFailedLogin(meta?.ipAddress || '127.0.0.1', loginDto.email);
        throw new UnauthorizedException('Enter your authenticator or recovery code.');
      }
      try { await this.mfa.verify(user.id, loginDto.code); } catch (error) {
        await this.rateLimiter?.recordFailedLogin(meta?.ipAddress || '127.0.0.1', loginDto.email);
        throw error;
      }
    }
    if (this.rateLimiter) {
      await this.rateLimiter.recordSuccessfulLogin(meta?.ipAddress || '127.0.0.1', loginDto.email);
    }

    if (user.clinicId) assertClinicStatus(user.clinic?.status, user);

    // Create a new uniquely tracked session with refresh token
    const { session, refreshToken } = await this.sessionService.createSession(
      user.id,
      user.clinicId,
      meta,
    );

    if (user.mfaEnabled && loginDto.code) await this.prisma.userSession.update({ where: { id: session.id }, data: { mfaVerifiedAt: new Date() } });
    const payload = {
      scope: authScope(user),
      sub: user.id,
      sessionId: session.id,
      email: user.email,
      role: user.role,
      clinicId: user.clinicId,
      isPlatformAdmin: user.isPlatformAdmin,
    };

    const token = this.jwtService.sign(payload);

    if (user.clinicId) {
      this.logSecurityEvent(
        user.clinicId,
        'LOGIN_SUCCESS',
        user.fullName,
        user.role,
        `User ${user.fullName} successfully authenticated. Session created: ${session.id.slice(0, 8)}...`,
        'info',
      );
    }

    return {
      token,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.fullName,
        fullName: user.fullName,
        role: user.role,
        clinicId: user.clinicId,
        clinicName: user.clinic?.name,
        isPlatformAdmin: user.isPlatformAdmin,
        isPrimaryContact: user.isPrimaryContact,
        accountSetupRequired: authScope(user) !== 'full', mfaEnabled: !!user.mfaEnabled, emailVerified: !!user.emailVerifiedAt,
        canPractice: isVerifiedPractitioner(user),
      },
    };
  }

  async registerClinic(dto: RegisterClinicDto, _meta?: { userAgent?: string; ipAddress?: string }) {
    assertNewPassword(dto.password);
    const passwordHash = await bcrypt.hash(dto.password, 12);
    if (!this.requests) throw new Error('Account request processor is unavailable.');
    const { password: _password, ...details } = dto;
    return this.requests.enqueue('REGISTER', dto.email, { ...details, passwordHash });
  }

  async refreshSession(rawRefreshToken: string, meta?: { userAgent?: string; ipAddress?: string }) {
    if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
      throw new UnauthorizedException('Refresh token is required.');
    }

    // Rotate refresh token and update session tracking
    const { session, newRefreshToken } = await this.sessionService.rotateRefreshToken(
      rawRefreshToken,
      meta,
    );

    // Verify user is still active and exists in database
    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
      include: {
        clinic: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
          },
        },
      },
    });

    if (!user || !user.isActive) {
      await this.sessionService.revokeSession(session.id, 'User account is inactive or disabled');
      throw new UnauthorizedException('User account is inactive or no longer exists.');
    }

    if (user.clinicId) assertClinicStatus(user.clinic?.status, user);

    const payload = { scope: authScope(user), sub: user.id, sessionId: session.id, email: user.email, role: user.role, clinicId: user.clinicId, isPlatformAdmin: user.isPlatformAdmin };
    const token = this.jwtService.sign(payload);
    if (user.clinicId) {
      this.logSecurityEvent(
        user.clinicId,
        'TOKEN_REFRESHED',
        user.fullName,
        user.role,
        `Session ${session.id.slice(0, 8)}... rotated refresh token`,
        'info',
      );
    }

    return {
      token,
      refreshToken: newRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.fullName,
        fullName: user.fullName,
        role: user.role,
        clinicId: user.clinicId,
        clinicName: user.clinic?.name,
        isPlatformAdmin: user.isPlatformAdmin,
        isPrimaryContact: user.isPrimaryContact,
        accountSetupRequired: authScope(user) !== 'full', mfaEnabled: !!user.mfaEnabled, emailVerified: !!user.emailVerifiedAt,
        canPractice: isVerifiedPractitioner(user),
      },
    };
  }

  async logout(authHeader?: string, rawRefreshToken?: string) {
    // Logout remains idempotent, but unverified claims must never select a session.
    if (authHeader?.startsWith('Bearer ')) {
      let payload: { sub?: unknown; sessionId?: unknown } | undefined;
      try {
        payload = await this.jwtService.verifyAsync(authHeader.slice(7).trim(), {
          algorithms: [JWT_ALGORITHM],
          // A signed, expired access token may still identify its own session for logout.
          ignoreExpiration: true,
        });
      } catch {
        // An invalid bearer must not prevent revocation through a valid refresh cookie.
      }
      if (typeof payload?.sub === 'string' && payload.sub.trim() &&
          typeof payload.sessionId === 'string' && payload.sessionId.trim()) {
        await this.sessionService.revokeOwnedSession(payload.sessionId, payload.sub);
      }
    }

    if (rawRefreshToken) {
      await this.sessionService.revokeSessionByRefreshToken(rawRefreshToken, 'User logged out');
    }

    return {
      success: true,
      message: 'Logged out successfully.',
    };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        clinic: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            phone: true,
            email: true,
            city: true,
            state: true,
            timezone: true,
            currency: true,
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found.');
    }

    return {
      id: user.id,
      email: user.email,
      name: user.fullName,
      fullName: user.fullName,
      role: user.role,
      clinicId: user.clinicId,
      clinic: user.clinic,
      isPlatformAdmin: user.isPlatformAdmin,
      isPrimaryContact: user.isPrimaryContact,
        canPractice: isVerifiedPractitioner(user),
      accountSetupRequired: authScope(user) !== 'full', mfaEnabled: !!user.mfaEnabled, emailVerified: !!user.emailVerifiedAt,
      isActive: user.isActive,
    };
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string, clinicId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found.');
    }

    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      throw new BadRequestException('Current password is incorrect.');
    }

    assertNewPassword(newPassword);

    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(newPassword, salt);

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    // Invalidate all existing active sessions upon password change
    const revokedCount = await this.sessionService.revokeAllUserSessions(
      userId,
      undefined,
      'Password was changed',
    );

    const targetClinicId = clinicId || user.clinicId;
    if (targetClinicId) {
      this.logSecurityEvent(
        targetClinicId,
        'PASSWORD_CHANGED',
        user.fullName,
        user.role,
        `Password was updated for user ${user.fullName} (${user.email}). ${revokedCount} active session(s) terminated.`,
        'success',
      );
    }

    return {
      success: true,
      message: 'Password updated successfully. All active sessions have been invalidated.',
    };
  }

  async revokeSessions(userId: string, clinicId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found.');
    }

    const revokedCount = await this.sessionService.revokeAllUserSessions(
      userId,
      undefined,
      'User requested manual session revocation',
    );

    const targetClinicId = clinicId || user.clinicId;
    if (targetClinicId) {
      this.logSecurityEvent(
        targetClinicId,
        'SESSION_REVOKED',
        user.fullName,
        user.role,
        `All active sessions (${revokedCount}) invalidated by ${user.fullName}`,
        'warn',
      );
    }

    return {
      success: true,
      message: 'All active sessions and tokens have been invalidated.',
    };
  }
}
