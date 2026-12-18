import { AccountRequestService } from './account-request.service.js';
import { randomBytes } from 'node:crypto';
import { MfaService, authScope } from './mfa.service.js';
import { assertNewPassword } from './password.policy.js';
import { isVerifiedPractitioner } from '../common/practitioner.policy.js';
import { JWT_ALGORITHM } from '../common/config/jwt.config.js';
import { assertClinicStatus } from '../common/clinic-status.policy.js';
import { Injectable, UnauthorizedException, ForbiddenException, BadRequestException, ConflictException, Inject, Optional } from '@nestjs/common';
import { StaffRole } from '@prisma/client';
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
import { ensurePrimaryBranch } from '../clinics/branch.util.js';

const dummyPasswordHashes = new Map(Array.from({ length: 9 }, (_, index) => {
  const rounds = index + 4;
  return [rounds, bcrypt.hashSync(randomBytes(32).toString('hex'), rounds)] as const;
}));
const dummyPasswordHash = dummyPasswordHashes.get(12)!;

const ACTIVE_BRANCH_COUNT = { _count: { select: { branches: { where: { isActive: true } } } } } as const;

/** What the client needs to scope its menus; the API enforces the same rules itself. */
const branchContext = (user: { branchId?: string | null; clinic?: any }) => ({
  branchId: user.branchId ?? null,
  multiBranch: (user.clinic?._count?.branches ?? 0) > 1,
});

const withoutCounts = <T extends object | null | undefined>(clinic: T) => {
  if (!clinic) return clinic;
  const { _count, ...rest } = clinic as T & { _count?: unknown };
  return rest;
};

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
            ...ACTIVE_BRANCH_COUNT,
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
        ...branchContext(user),
        clinicName: user.clinic?.name,
        isPlatformAdmin: user.isPlatformAdmin,
        isPrimaryContact: user.isPrimaryContact,
        accountSetupRequired: authScope(user) !== 'full', mfaEnabled: !!user.mfaEnabled, emailVerified: !!user.emailVerifiedAt,
        canPractice: isVerifiedPractitioner(user),
      },
    };
  }

  async registerClinic(dto: RegisterClinicDto, meta?: { userAgent?: string; ipAddress?: string }) {
    assertNewPassword(dto.password);
    if (this.requests) {
      const passwordHash = await bcrypt.hash(dto.password, 12);
      const { password: _password, ...details } = dto;
      return this.requests.enqueue('REGISTER', dto.email, { ...details, passwordHash });
    }
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase().trim() },
    });

    if (existing) {
      throw new ConflictException('A user with this email address already exists.');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    const baseSlug = dto.clinicName
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'clinic';
    const slug = `${baseSlug}-${Date.now().toString(36)}`;

    const result = await this.prisma.$transaction(async (tx) => {
      const clinic = await tx.clinic.create({
        data: {
          name: dto.clinicName.trim(),
          slug,
          phone: dto.mobile.trim(),
          email: dto.email.toLowerCase().trim(),
          city: dto.city?.trim() || null,
          state: dto.state?.trim() || null,
          country: dto.country?.trim() || 'India',
          address: dto.address?.trim() || null,
          practiceType: dto.practiceType || 'Solo',
        },
      });

      // The first branch; the registering Organization Admin stays organization-wide.
      await ensurePrimaryBranch(tx, clinic.id);

      const user = await tx.user.create({
        data: {
          clinicId: clinic.id,
          email: dto.email.toLowerCase().trim(),
          passwordHash,
          fullName: dto.fullName.trim(),
          phone: dto.mobile.trim(),
          role: StaffRole.ORGANIZATION_ADMIN,
          isPlatformAdmin: false,
          isPrimaryContact: true,
          isActive: true,
        },
      });

      return { clinic, user };
    });

    const { session, refreshToken } = await this.sessionService.createSession(
      result.user.id,
      result.clinic.id,
      meta,
    );

    const payload = {
      scope: authScope(result.user),
      sub: result.user.id,
      sessionId: session.id,
      email: result.user.email,
      role: result.user.role,
      clinicId: result.clinic.id,
      isPlatformAdmin: false,
    };

    const token = this.jwtService.sign(payload);

    this.logSecurityEvent(
      result.clinic.id,
      'CLINIC_REGISTERED',
      result.user.fullName,
      'ORGANIZATION_ADMIN',
      `New clinic "${result.clinic.name}" registered by ${result.user.fullName}`,
      'success',
    );

    return {
      token,
      refreshToken,
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.fullName,
        fullName: result.user.fullName,
        role: result.user.role,
        clinicId: result.clinic.id,
        branchId: null,
        multiBranch: false,
        clinicName: result.clinic.name,
        isPlatformAdmin: false,
        isPrimaryContact: true,
        accountSetupRequired: authScope(result.user) !== 'full',
        mfaEnabled: false,
        emailVerified: false,
      },
    };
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
            ...ACTIVE_BRANCH_COUNT,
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
        ...branchContext(user),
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
            ...ACTIVE_BRANCH_COUNT,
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
      ...branchContext(user),
      // Same field as sign-in and refresh, so a profile refresh does not drop the clinic name.
      clinicName: user.clinic?.name,
      clinic: withoutCounts(user.clinic),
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
