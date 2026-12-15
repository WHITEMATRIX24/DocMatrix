import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

export const ABDM_REQUEST_LOG = Symbol('ABDM_REQUEST_LOG');

/** Outcome of an outgoing gateway call. */
export type AbdmOutboundStatus = 'PENDING' | 'ACKNOWLEDGED' | 'FAILED';

/**
 * Persistence used by the gateway client (outgoing calls) and the callback
 * guard (incoming callbacks). Implementations must never store request bodies:
 * they can contain patient data.
 */
export interface IAbdmRequestLog {
  /**
   * Records an outgoing call before it is sent, tagged with the clinic it is
   * made for (null if none). Throws if it cannot be recorded.
   */
  recordOutbound(
    requestId: string,
    operation: string,
    clinicId: string | null,
  ): Promise<void>;
  /** Stores the result of an outgoing call (status + HTTP code only). */
  markOutbound(
    requestId: string,
    status: AbdmOutboundStatus,
    httpStatus: number | null,
  ): Promise<void>;
  /**
   * Claims an incoming callback's REQUEST-ID. Returns false if it was already
   * claimed (a replay); throws on any other storage failure.
   */
  claimInbound(requestId: string, operation: string): Promise<boolean>;
}

/** Inbound ids are namespaced so they can never collide with our outgoing ids. */
export const INBOUND_PREFIX = 'inbound:';

@Injectable()
export class AbdmGatewayRequestLog implements IAbdmRequestLog {
  constructor(private readonly prisma: PrismaService) {}

  async recordOutbound(
    requestId: string,
    operation: string,
    clinicId: string | null,
  ): Promise<void> {
    await this.prisma.abdmGatewayRequest.create({
      data: { requestId, operation, clinicId, status: 'PENDING' },
    });
  }

  async markOutbound(
    requestId: string,
    status: AbdmOutboundStatus,
    httpStatus: number | null,
  ): Promise<void> {
    await this.prisma.abdmGatewayRequest.update({
      where: { requestId },
      data: { status, response: { httpStatus } },
    });
  }

  async claimInbound(requestId: string, operation: string): Promise<boolean> {
    try {
      await this.prisma.abdmGatewayRequest.create({
        data: {
          requestId: INBOUND_PREFIX + requestId,
          operation,
          status: 'RECEIVED',
        },
      });
      return true;
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') return false;
      throw error;
    }
  }
}
