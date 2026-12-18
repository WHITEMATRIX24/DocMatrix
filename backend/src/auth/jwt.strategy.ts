import { authScope } from './mfa.service.js';
import { isVerifiedPractitioner } from '../common/practitioner.policy.js';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionService } from './session.service.js';
import { getJwtSecret, JWT_ALGORITHM } from '../common/config/jwt.config.js';

export interface JwtPayload {
  scope?: string;
  sub: string;
  sessionId: string;
  email: string;
  role: string;
  clinicId: string | null;
  isPlatformAdmin: boolean;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(SessionService) private sessionService: SessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getJwtSecret(),
      algorithms: [JWT_ALGORITHM],
    });
  }

  async validate(payload: JwtPayload) {
    if (
      !payload ||
      typeof payload.sub !== 'string' ||
      !payload.sub.trim() ||
      typeof payload.sessionId !== 'string' ||
      !payload.sessionId.trim()
    ) {
      throw new UnauthorizedException(
        'A valid user and session identifier are required. Please log in again.',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        clinicId: true,
        branchId: true,
        isPlatformAdmin: true,
        isPrimaryContact: true,
        practitionerVerifiedAt: true, practitionerRegistration: true,
        isActive: true, mfaEnabled: true, emailVerifiedAt: true,
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException(
        'User account is inactive or no longer exists.',
      );
    }

    // Every protected access token must be bound to a live, user-owned database session.
    const isValid = await this.sessionService.isSessionValid(
      payload.sessionId,
      user.id,
    );
    if (!isValid) {
      throw new UnauthorizedException(
        'Session has been revoked or expired. Please log in again.',
      );
    }

    return {
      ...user,
      canPractice: isVerifiedPractitioner(user),
      authScope: payload.scope === 'account-setup' || authScope(user) !== 'full' ? 'account-setup' : 'full',
      sessionId: payload.sessionId,
    };
  }
}
