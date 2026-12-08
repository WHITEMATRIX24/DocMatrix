import { createHash } from 'node:crypto';
import { canPerform } from '../common/decorators/operation-permission.decorator.js';
import { lockTenantRecord } from '../common/transaction-locks.js';
import { hasBillingPermission, BillingPermission } from './billing-permissions.policy.js';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { BillingCalculationService, ComputedLineItem } from './billing-calculation.service.js';
import { CreateDraftInvoiceDto } from './dto/create-draft-invoice.dto.js';
import { UpdateDraftInvoiceDto } from './dto/update-draft-invoice.dto.js';
import { CreateAndIssueInvoiceDto } from './dto/issue-invoice.dto.js';
import { VoidInvoiceDto } from './dto/void-invoice.dto.js';
import { InvoiceQueryDto } from './dto/invoice-query.dto.js';
import { RecordPaymentDto } from './dto/record-payment.dto.js';
import { RefundPaymentDto } from './dto/refund-payment.dto.js';
import { DuesQueryDto } from './dto/dues-query.dto.js';
import { CollectionQueryDto } from './dto/collection-query.dto.js';
import { CreateTariffDto } from './dto/create-tariff.dto.js';
import { UpdateTariffDto } from './dto/update-tariff.dto.js';
import { TariffQueryDto } from './dto/tariff-query.dto.js';
import { CreateExpenseDto } from './dto/create-expense.dto.js';
import { UpdateExpenseDto } from './dto/update-expense.dto.js';
import { ExpenseQueryDto } from './dto/expense-query.dto.js';
import { InvoiceFromTreatmentPlanDto } from './dto/invoice-from-treatment-plan.dto.js';
import {
  InvoicePaymentType,
  InvoiceStatus,
  PaymentMode,
  Prisma,
} from '@prisma/client';

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calc: BillingCalculationService,
    @Optional() private readonly auditLog?: AuditLogService,
  ) {}

  // Invoice preparation needs prices and item identifiers, not clinical notes or charts.
  async getBillableTreatmentPlans(clinicId: string) {
    const plans = await this.prisma.treatmentPlan.findMany({
      where: { clinicId },
      select: {
        id: true, planNumber: true, patientId: true, status: true,
        subtotal: true, discount: true, tax: true, totalEstimatedCost: true,
        currentVersion: true, createdAt: true,
        patient: { select: { patientCode: true, firstName: true, lastName: true } },
        stages: { orderBy: { stageNumber: 'asc' }, select: {
          id: true, stageNumber: true, status: true, estimatedCost: true,
          items: { select: { id: true, procedureCode: true, procedureName: true,
            category: true, quantity: true, unitFee: true, discount: true, netFee: true, status: true } },
        } },
      },
    });
    return plans.map(plan => ({ ...plan, billingContextOnly: true, title: plan.planNumber,
      stages: plan.stages.map(stage => ({ ...stage, name: `Stage ${stage.stageNumber}` })),
    }));
  }

  private async reserveTreatmentItems(tx: Prisma.TransactionClient, clinicId: string,
    items: Array<{ treatmentPlanItemId?: string | null }>, excludeInvoiceId?: string): Promise<void> {
    const requested = items.map(item => item.treatmentPlanItemId).filter((id): id is string => !!id);
    const ids = [...new Set(requested)].sort();
    if (!ids.length) return;
    if (ids.length !== requested.length) throw new BadRequestException('A treatment item cannot appear twice on an invoice.');
    const locked = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT i."id" FROM "TreatmentPlanItem" i
      JOIN "TreatmentPlanStage" s ON s."id" = i."stageId"
      JOIN "TreatmentPlan" p ON p."id" = s."treatmentPlanId"
      WHERE p."clinicId" = ${clinicId} AND i."id" IN (${Prisma.join(ids)})
      ORDER BY i."id" FOR UPDATE OF i
    `);
    if (locked.length !== ids.length) throw new NotFoundException('Treatment items not found in this clinic.');
    const existing = await tx.invoiceLineItem.findMany({ where: {
      clinicId, treatmentPlanItemId: { in: ids }, invoice: { status: { not: InvoiceStatus.VOID } },
      ...(excludeInvoiceId ? { invoiceId: { not: excludeInvoiceId } } : {}),
    }, select: { id: true } });
    if (existing.length) throw new ConflictException('A treatment item is already reserved by an active invoice.');
  }

  private assertPaymentPermission(user: AuthenticatedUser, payment?: { amount: number }): void {
    if (payment && user.isPlatformAdmin !== true && !hasBillingPermission(user.role, BillingPermission.PAYMENT_COLLECT)) {
      throw new ForbiddenException('Payment collection permission is required for upfront payments.');
    }
  }

  private async validateInvoiceLinks(client: Prisma.TransactionClient | PrismaService, clinicId: string, patientId: string,
    appointmentId?: string | null, treatmentPlanId?: string | null): Promise<void> {
    if (appointmentId && !await client.appointment.findFirst({ where: { id: appointmentId, clinicId, patientId }, select: { id: true } })) {
      throw new NotFoundException('Specified appointment does not belong to this patient/clinic');
    }
    if (treatmentPlanId && !await client.treatmentPlan.findFirst({ where: { id: treatmentPlanId, clinicId, patientId }, select: { id: true } })) {
      throw new NotFoundException('Specified treatment plan does not belong to this patient/clinic');
    }
  }

  /**
   * Compute a canonical SHA-256 request fingerprint for idempotent invoice creation.
   */
  private buildInvoiceCreationFingerprint(
    mode: 'DRAFT' | 'ISSUED',
    patientId: string,
    dto: {
      appointmentId?: string | null;
      treatmentPlanId?: string | null;
      description?: string | null;
      notes?: string | null;
      internalNotes?: string | null;
      dueDate?: string | null;
      upfrontPayment?: { amount: number; mode: PaymentMode; reference?: string | null; notes?: string | null; idempotencyKey?: string | null };
    },
    computedItems: ComputedLineItem[],
  ): string {
    const canonical = {
      mode,
      patientId,
      appointmentId: dto.appointmentId || null,
      treatmentPlanId: dto.treatmentPlanId || null,
      description: dto.description || null,
      notes: dto.notes || null,
      internalNotes: dto.internalNotes || null,
      dueDate: dto.dueDate || null,
      items: computedItems.map((i) => ({
        serviceTariffId: i.serviceTariffId || null,
        treatmentPlanItemId: i.treatmentPlanItemId || null,
        name: i.name,
        category: i.category || null,
        toothNumber: i.toothNumber || null,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        discount: i.discount,
        gstRate: i.gstRate,
      })),
      upfrontPayment: dto.upfrontPayment
        ? {
            amount: this.calc.round2(dto.upfrontPayment.amount),
            mode: dto.upfrontPayment.mode,
            reference: dto.upfrontPayment.reference || null,
            notes: dto.upfrontPayment.notes || null,
            idempotencyKey: dto.upfrontPayment.idempotencyKey || null,
          }
        : null,
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  /**
   * Canonical line-item signature so identical retries on an appointment deduplicate,
   * while billing a distinct second procedure on the same visit is never dropped.
   */
  private buildLineItemsSignature(
    items: Array<{
      serviceTariffId?: string | null;
      treatmentPlanItemId?: string | null;
      name?: string | null;
      toothNumber?: string | null;
      quantity?: number | null;
      unitPrice?: any;
      discount?: any;
      gstRate?: any;
    }>,
  ): string {
    const normalized = (items || [])
      .map((i) => ({
        serviceTariffId: i.serviceTariffId || null,
        treatmentPlanItemId: i.treatmentPlanItemId || null,
        name: String(i.name || '').trim().toLowerCase(),
        toothNumber: i.toothNumber || null,
        quantity: Number(i.quantity || 1),
        unitPrice: this.calc.round2(Number(i.unitPrice || 0)),
        discount: this.calc.round2(Number(i.discount || 0)),
        gstRate: this.calc.round2(Number(i.gstRate || 0)),
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  }

  private async findMatchingAppointmentInvoice(
    client: Prisma.TransactionClient | PrismaService,
    clinicId: string,
    patientId: string,
    matchedApptId: string | undefined,
    notesApptId: string | null,
    computedItems: ComputedLineItem[],
  ) {
    const targetSig = this.buildLineItemsSignature(computedItems);
    if (matchedApptId) {
      const candidates =
        (await client.invoice.findMany({
          where: { clinicId, appointmentId: matchedApptId, status: { not: 'VOID' } },
          include: { items: true, payments: true, patient: true },
          orderBy: { createdAt: 'desc' },
        })) || [];
      const exact = candidates.find(
        (inv: any) => this.buildLineItemsSignature(inv.items || []) === targetSig,
      );
      if (exact) return exact;
      return null;
    }

    if (notesApptId) {
      const noteCandidates =
        (await client.invoice.findMany({
          where: {
            clinicId,
            patientId,
            status: { not: 'VOID' },
            notes: { contains: notesApptId },
          },
          include: { items: true, payments: true, patient: true },
          orderBy: { createdAt: 'desc' },
        })) || [];
      const exactNote = noteCandidates.find(
        (inv: any) => this.buildLineItemsSignature(inv.items || []) === targetSig,
      );
      if (exactNote) return exactNote;
    }
    return null;
  }

  /**
   * Serialize concurrent invoice creation requests targeting the same appointment or creationKey.
   */
  private async lockInvoiceCreationScope(
    tx: Prisma.TransactionClient,
    clinicId: string,
    scope: 'appt' | 'key' | 'pay',
    key: string,
  ): Promise<void> {
    if (typeof (tx as any).$executeRaw === 'function') {
      await (tx as any).$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`docmatrix:inv:${scope}`})::integer, hashtext(${`${clinicId}:${key}`})::integer)`,
      );
    }
  }

  private async findByCreationKeyOrThrowMismatch(
    client: Prisma.TransactionClient | PrismaService,
    clinicId: string,
    creationKey: string,
    fingerprint: string,
  ) {
    const existing = await client.invoice.findFirst({
      where: { clinicId, creationKey },
      include: {
        items: true,
        payments: true,
        patient: {
          select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
        },
      },
    });
    if (!existing) return null;
    if (existing.creationFingerprint && existing.creationFingerprint !== fingerprint) {
      throw new ConflictException('Invoice creationKey was already used for a different request.');
    }
    return existing;
  }

  /**
   * Concurrency-safe atomic invoice number allocator using ClinicSequence.
   * Format: INV-1001, INV-1002, etc.
   */
  async allocateInvoiceNumber(
    tx: Prisma.TransactionClient,
    clinicId: string,
  ): Promise<string> {
    const rows = await tx.$queryRaw<{ assignedValue: number }[]>`
      INSERT INTO "ClinicSequence" ("id", "clinicId", "sequenceType", "currentValue", "updatedAt")
      VALUES (gen_random_uuid(), ${clinicId}, 'INVOICE', 1001, NOW())
      ON CONFLICT ("clinicId", "sequenceType")
      DO UPDATE SET "currentValue" = "ClinicSequence"."currentValue" + 1, "updatedAt" = NOW()
      RETURNING "currentValue" AS "assignedValue";
    `;

    const assigned = rows[0]?.assignedValue ?? 1001;
    return `INV-${assigned}`;
  }

  /**
   * Concurrency-safe draft invoice identifier generator.
   */
  private async allocateDraftNumber(
    tx: Prisma.TransactionClient,
    clinicId: string,
  ): Promise<string> {
    const rows = await tx.$queryRaw<{ assignedValue: number }[]>`
      INSERT INTO "ClinicSequence" ("id", "clinicId", "sequenceType", "currentValue", "updatedAt")
      VALUES (gen_random_uuid(), ${clinicId}, 'INVOICE_DRAFT', 1001, NOW())
      ON CONFLICT ("clinicId", "sequenceType")
      DO UPDATE SET "currentValue" = "ClinicSequence"."currentValue" + 1, "updatedAt" = NOW()
      RETURNING "currentValue" AS "assignedValue";
    `;

    const assigned = rows[0]?.assignedValue ?? 1001;
    return `DFT-${assigned}`;
  }

  /**
   * Resolves a patient by either internal UUID or patientCode (e.g. 'pt-1001') within the clinic.
   */
  async resolvePatient(clinicId: string, patientIdentifier: string) {
    const patient = await this.prisma.patient.findFirst({
      where: {
        clinicId,
        OR: [{ id: patientIdentifier }, { patientCode: patientIdentifier }],
      },
    });
    if (!patient) {
      throw new NotFoundException(`Patient not found with identifier: ${patientIdentifier}`);
    }
    return patient;
  }

  /**
   * Validate that all referenced service tariffs and treatment plan items exist,
   * belong to the authenticated clinic, and are in valid billable states.
   * Manual line items (where serviceTariffId is null/undefined) are permitted.
   */
  async validateLineItemReferences(
    clinicId: string,
    items: Array<{ serviceTariffId?: string; treatmentPlanItemId?: string; name: string }>,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx || this.prisma;

    // 1. Validate service tariffs if referenced
    const rawTariffIds = items
      .map((i) => i.serviceTariffId)
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

    const uniqueTariffIds = [...new Set(rawTariffIds)];

    if (uniqueTariffIds.length > 0) {
      const tariffs = await client.serviceTariff.findMany({
        where: {
          id: { in: uniqueTariffIds },
          clinicId,
        },
        select: {
          id: true,
          name: true,
          isActive: true,
          clinicId: true,
        },
      });

      const tariffMap = new Map(tariffs.map((t) => [t.id, t]));

      for (const id of uniqueTariffIds) {
        const tariff = tariffMap.get(id);
        if (!tariff) {
          throw new NotFoundException(
            `Service tariff with ID '${id}' was not found for this clinic.`,
          );
        }
        if (!tariff.isActive) {
          throw new BadRequestException(
            `Service tariff '${tariff.name}' (${id}) is inactive and cannot be billed.`,
          );
        }
      }
    }

    // 2. Validate treatment plan items if referenced
    const rawPlanItemIds = items
      .map((i) => i.treatmentPlanItemId)
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

    const uniquePlanItemIds = [...new Set(rawPlanItemIds)];

    if (uniquePlanItemIds.length > 0 && client.treatmentPlanItem) {
      const planItems = await client.treatmentPlanItem.findMany({
        where: {
          id: { in: uniquePlanItemIds },
          stage: {
            treatmentPlan: {
              clinicId,
            },
          },
        },
        select: {
          id: true,
        },
      });

      const planItemSet = new Set(planItems.map((p) => p.id));

      for (const id of uniquePlanItemIds) {
        if (!planItemSet.has(id)) {
          throw new NotFoundException(
            `Treatment plan item with ID '${id}' was not found for this clinic.`,
          );
        }
      }
    }
  }

  /**
   * Catch known Prisma exceptions (e.g. foreign key constraint violations P2003)
   * and translate them into appropriate HTTP exceptions (404/400).
   */
  handlePrismaError(err: unknown): never {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2003') {
        const field = (err.meta?.field_name as string) || (err.meta?.target as string) || '';
        const msg = String(err.message || '');
        if (field.includes('serviceTariffId') || msg.includes('InvoiceLineItem_serviceTariffId_fkey')) {
          throw new NotFoundException(
            'Referenced service tariff was not found or was deleted before invoice creation.',
          );
        }
        if (field.includes('treatmentPlanItemId') || msg.includes('InvoiceLineItem_treatmentPlanItemId_fkey')) {
          throw new NotFoundException(
            'Referenced treatment plan item was not found or was deleted before invoice creation.',
          );
        }
        throw new BadRequestException(
          'Foreign key constraint violation: a referenced record does not exist or was deleted.',
        );
      }
    }
    throw err;
  }

  // ==========================================
  // 1. INVOICE MANAGEMENT
  // ==========================================

  /**
   * Create a new draft invoice.
   */
  private async assertPricingPermission(user: AuthenticatedUser, clinicId: string, items: Array<{ serviceTariffId?: string; treatmentPlanItemId?: string; unitPrice: number; discount?: number }> | undefined) {
    if (!items || hasBillingPermission(user.role, BillingPermission.TARIFF_MANAGE)) return;
    for (const item of items) {
      if (Number(item.discount || 0) !== 0) throw new ForbiddenException('Price adjustments require tariff management permission.');
      let price: number | undefined;
      if (item.serviceTariffId) {
        const tariff = await this.prisma.serviceTariff.findFirst({ where: { id: item.serviceTariffId, clinicId }, select: { standardFee: true, offerPrice: true, isActive: true } });
        if (tariff?.isActive) price = Number(tariff.offerPrice ?? tariff.standardFee);
      } else if (item.treatmentPlanItemId) {
        const planItem = await this.prisma.treatmentPlanItem.findFirst({ where: { id: item.treatmentPlanItemId, stage: { treatmentPlan: { clinicId } } }, select: { unitFee: true } });
        if (planItem) price = Number(planItem.unitFee);
      }
      if (price === undefined || Number(item.unitPrice) !== price) throw new ForbiddenException('Use an approved tariff or treatment item price. Manual prices require tariff management permission.');
    }
  }
  async createDraftInvoice(
    clinicId: string,
    user: AuthenticatedUser,
    dto: CreateDraftInvoiceDto,
  ) {
    await this.assertPricingPermission(user, clinicId, dto.items);
    const patient = await this.resolvePatient(clinicId, dto.patientId);

    // Validate linked appointment / treatment plan up front before creating any draft
    await this.validateInvoiceLinks(
      this.prisma,
      clinicId,
      patient.id,
      dto.appointmentId,
      dto.treatmentPlanId,
    );

    const matchedApptId = dto.appointmentId || undefined;
    const creationKey = dto.creationKey?.trim() || undefined;
    const apptNoteMatch = dto.notes?.match(/Appointment:\s*([A-Za-z0-9_-]+)/i);
    const notesApptId = apptNoteMatch ? apptNoteMatch[1] : null;

    // Compute line items early so identical retries deduplicate while distinct procedures on an appointment append/issue cleanly
    const rawItems = dto.items || [];
    const computedItems: ComputedLineItem[] = rawItems.map((item) =>
      this.calc.computeLineItem(item),
    );
    const totals = this.calc.computeInvoiceTotals(computedItems);
    const creationFingerprint = this.buildInvoiceCreationFingerprint(
      'DRAFT',
      patient.id,
      dto,
      computedItems,
    );

    if (creationKey) {
      const keyedExisting = await this.findByCreationKeyOrThrowMismatch(
        this.prisma,
        clinicId,
        creationKey,
        creationFingerprint,
      );
      if (keyedExisting) {
        return keyedExisting;
      }
    }

    const existingSameItems = await this.findMatchingAppointmentInvoice(
      this.prisma,
      clinicId,
      patient.id,
      matchedApptId,
      notesApptId,
      computedItems,
    );
    if (existingSameItems) {
      return existingSameItems;
    }

    const candidateDescription =
      dto.description ||
      (computedItems.length > 0
        ? computedItems.map((i) => i.name).join(', ')
        : 'Draft Invoice');

    // Backend idempotency 3: Legacy untagged fallback only (never conflates distinct visits or keyed requests)
    if (!matchedApptId && !notesApptId && !creationKey) {
      const recentWindow = new Date(Date.now() - 15 * 60 * 1000);
      const recentMatch = await this.prisma.invoice.findFirst({
        where: {
          clinicId,
          patientId: patient.id,
          appointmentId: null,
          creationKey: null,
          status: { not: 'VOID' },
          createdAt: { gte: recentWindow },
          description: candidateDescription,
        },
        include: {
          items: true,
          payments: true,
          patient: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (recentMatch) {
        return recentMatch;
      }
    }

    return this.prisma.$transaction(async (tx) => {
      if (creationKey) {
        await this.lockInvoiceCreationScope(tx, clinicId, 'key', creationKey);
        const keyedExisting = await this.findByCreationKeyOrThrowMismatch(
          tx,
          clinicId,
          creationKey,
          creationFingerprint,
        );
        if (keyedExisting) {
          return keyedExisting;
        }
      }
      if (matchedApptId) {
        await this.lockInvoiceCreationScope(tx, clinicId, 'appt', matchedApptId);
        const txSameItems = await this.findMatchingAppointmentInvoice(
          tx,
          clinicId,
          patient.id,
          matchedApptId,
          notesApptId,
          computedItems,
        );
        if (txSameItems) {
          return txSameItems;
        }

        // If an open unissued DRAFT already exists for this appointment, append distinct procedures cleanly
        if (!creationKey && computedItems.length > 0) {
          const openDraft = await tx.invoice.findFirst({
            where: {
              clinicId,
              patientId: patient.id,
              appointmentId: matchedApptId,
              status: InvoiceStatus.DRAFT,
            },
            include: { items: true, payments: true, patient: true },
            orderBy: { createdAt: 'desc' },
          });
          if (openDraft) {
            await this.validateLineItemReferences(clinicId, computedItems, tx);
            await this.reserveTreatmentItems(tx, clinicId, computedItems, openDraft.id);
            const mergedComputed = [
              ...openDraft.items.map((item: any) =>
                this.calc.computeLineItem({
                  serviceTariffId: item.serviceTariffId || undefined,
                  treatmentPlanItemId: item.treatmentPlanItemId || undefined,
                  name: item.name,
                  category: item.category || undefined,
                  toothNumber: item.toothNumber || undefined,
                  quantity: item.quantity,
                  unitPrice: Number(item.unitPrice),
                  discount: Number(item.discount),
                  gstRate: Number(item.gstRate),
                }),
              ),
              ...computedItems,
            ];
            const mergedTotals = this.calc.computeInvoiceTotals(mergedComputed);
            await tx.invoiceLineItem.createMany({
              data: computedItems.map((item) => ({
                clinicId,
                invoiceId: openDraft.id,
                serviceTariffId: item.serviceTariffId,
                treatmentPlanItemId: item.treatmentPlanItemId,
                name: item.name,
                category: item.category,
                toothNumber: item.toothNumber,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                discount: item.discount,
                gstRate: item.gstRate,
                taxableAmount: item.taxableAmount,
                taxAmount: item.taxAmount,
                totalAmount: item.totalAmount,
              })),
            });
            const mergedDesc = mergedComputed.map((i) => i.name).join(', ');
            return tx.invoice.update({
              where: { id: openDraft.id },
              data: {
                description: mergedDesc,
                subtotal: mergedTotals.subtotal,
                discountTotal: mergedTotals.discountTotal,
                taxTotal: mergedTotals.taxTotal,
                totalAmount: mergedTotals.totalAmount,
                balance: this.calc.round2(
                  Math.max(0, mergedTotals.totalAmount - Number(openDraft.paidAmount || 0)),
                ),
              },
              include: {
                items: true,
                payments: true,
                patient: {
                  select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
                },
              },
            });
          }
        }
      }

      await this.validateLineItemReferences(clinicId, computedItems, tx);
      await this.reserveTreatmentItems(tx, clinicId, computedItems);

      const draftNumber = await this.allocateDraftNumber(tx, clinicId);

      const description = candidateDescription;

      try {
        const invoice = await tx.invoice.create({
          data: {
            clinicId,
            invoiceNumber: draftNumber,
            patientId: patient.id,
            appointmentId: dto.appointmentId,
            treatmentPlanId: dto.treatmentPlanId,
            creationKey: creationKey || null,
            creationFingerprint,
            description,
            notes: dto.notes,
            internalNotes: dto.internalNotes,
            dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
            subtotal: totals.subtotal,
            discountTotal: totals.discountTotal,
            taxTotal: totals.taxTotal,
            totalAmount: totals.totalAmount,
            paidAmount: 0,
            balance: totals.totalAmount,
            status: InvoiceStatus.DRAFT,
            items: {
              create: computedItems.map((item) => ({
                serviceTariffId: item.serviceTariffId,
                treatmentPlanItemId: item.treatmentPlanItemId,
                name: item.name,
                category: item.category,
                toothNumber: item.toothNumber,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                discount: item.discount,
                gstRate: item.gstRate,
                taxableAmount: item.taxableAmount,
                taxAmount: item.taxAmount,
                totalAmount: item.totalAmount,
              })),
            },
          },
          include: {
            items: true,
            patient: {
              select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
            },
          },
        });

        return invoice;
      } catch (err) {
        this.handlePrismaError(err);
      }
    });
  }

  /**
   * Update a draft invoice. Issued invoices cannot be edited.
   */
  async updateDraftInvoice(
    clinicId: string,
    user: AuthenticatedUser,
    id: string,
    dto: UpdateDraftInvoiceDto,
  ) {
    await this.assertPricingPermission(user, clinicId, dto.items);
    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'Invoice', clinicId, id);

    const invoice = await tx.invoice.findFirst({
      where: {
        clinicId,
        OR: [{ id }, { invoiceNumber: id }],
      },
      include: { items: true },
    });
    if (!invoice) {
      throw new NotFoundException(`Invoice ${id} not found`);
    }

    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException(
        `Invoice ${invoice.invoiceNumber} cannot be modified because its status is ${invoice.status}. Issued financial invoices are strictly immutable.`,
      );
    }

    let targetPatientId = invoice.patientId;
    if (dto.patientId) {
      const patient = await this.resolvePatient(clinicId, dto.patientId);
      targetPatientId = patient.id;
    }

    return (async () => {
      await this.validateInvoiceLinks(tx, clinicId, targetPatientId,
        dto.appointmentId !== undefined ? dto.appointmentId : invoice.appointmentId,
        dto.treatmentPlanId !== undefined ? dto.treatmentPlanId : invoice.treatmentPlanId);
      let totals = {
        subtotal: Number(invoice.subtotal),
        discountTotal: Number(invoice.discountTotal),
        taxTotal: Number(invoice.taxTotal),
        totalAmount: Number(invoice.totalAmount),
        paidAmount: 0,
        balance: Number(invoice.totalAmount),
      };

      if (dto.items) {
        // Delete existing items
        await tx.invoiceLineItem.deleteMany({
          where: { invoiceId: invoice.id, clinicId },
        });

        // Compute and validate new items
        const computedItems = dto.items.map((i) => this.calc.computeLineItem(i));
        await this.validateLineItemReferences(clinicId, computedItems, tx);
        await this.reserveTreatmentItems(tx, clinicId, computedItems, invoice.id);
        totals = this.calc.computeInvoiceTotals(computedItems);

        try {
          await tx.invoiceLineItem.createMany({
            data: computedItems.map((item) => ({
              clinicId,
              invoiceId: invoice.id,
              serviceTariffId: item.serviceTariffId,
              treatmentPlanItemId: item.treatmentPlanItemId,
              name: item.name,
              category: item.category,
              toothNumber: item.toothNumber,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              discount: item.discount,
              gstRate: item.gstRate,
              taxableAmount: item.taxableAmount,
              taxAmount: item.taxAmount,
              totalAmount: item.totalAmount,
            })),
          });
        } catch (err) {
          this.handlePrismaError(err);
        }
      }

      const updated = await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          patientId: targetPatientId,
          appointmentId: dto.appointmentId !== undefined ? dto.appointmentId : invoice.appointmentId,
          treatmentPlanId: dto.treatmentPlanId !== undefined ? dto.treatmentPlanId : invoice.treatmentPlanId,
          description: dto.description || invoice.description,
          notes: dto.notes !== undefined ? dto.notes : invoice.notes,
          internalNotes: dto.internalNotes !== undefined ? dto.internalNotes : invoice.internalNotes,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : invoice.dueDate,
          subtotal: totals.subtotal,
          discountTotal: totals.discountTotal,
          taxTotal: totals.taxTotal,
          totalAmount: totals.totalAmount,
          balance: totals.totalAmount,
        },
        include: {
          items: true,
          patient: {
            select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
          },
        },
      });

      return updated;
    })();

    }, { maxWait: 10000, timeout: 20000 });
  }

  /**
   * Issue a draft invoice. Transitions status to ISSUED, assigns permanent sequential invoiceNumber.
   */
  async issueDraftInvoice(
    clinicId: string,
    user: AuthenticatedUser,
    id: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'Invoice', clinicId, id);

    const invoice = await tx.invoice.findFirst({
      where: {
        clinicId,
        OR: [{ id }, { invoiceNumber: id }],
      },
      include: { items: true },
    });
    if (!invoice) {
      throw new NotFoundException(`Invoice ${id} not found`);
    }

    if (invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException(
        `Invoice ${invoice.invoiceNumber} is already ${invoice.status}. Only DRAFT invoices can be issued.`,
      );
    }

    if (invoice.items.length === 0) {
      throw new BadRequestException('Cannot issue an invoice with zero line items.');
    }

    return (async () => {
      await this.reserveTreatmentItems(tx, clinicId, invoice.items, invoice.id);
      const permanentNumber = await this.allocateInvoiceNumber(tx, clinicId);

      const issued = await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          invoiceNumber: permanentNumber,
          status: InvoiceStatus.ISSUED,
          issuedAt: new Date(),
        },
        include: {
          items: true,
          payments: true,
          patient: {
            select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
          },
        },
      });

      return issued;
    })();

    }, { maxWait: 10000, timeout: 20000 });
  }

  /**
   * Create and immediately issue an invoice, with optional upfront payment.
   */
  async createAndIssueInvoice(
    clinicId: string,
    user: AuthenticatedUser,
    dto: CreateAndIssueInvoiceDto,
  ) {
    this.assertPaymentPermission(user, dto.upfrontPayment);
    await this.assertPricingPermission(user, clinicId, dto.items);
    const patient = await this.resolvePatient(clinicId, dto.patientId);

    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException('At least one line item is required to issue an invoice.');
    }

    await this.validateInvoiceLinks(this.prisma, clinicId, patient.id, dto.appointmentId, dto.treatmentPlanId);
    const matchedApptId = dto.appointmentId || undefined;
    const creationKey = dto.creationKey?.trim() || undefined;
    const apptNoteMatch = dto.notes?.match(/Appointment:\s*([A-Za-z0-9_-]+)/i);
    const notesApptId = apptNoteMatch ? apptNoteMatch[1] : null;

    const computedItems = dto.items.map((i) => this.calc.computeLineItem(i));
    const totals = this.calc.computeInvoiceTotals(computedItems);
    const creationFingerprint = this.buildInvoiceCreationFingerprint(
      'ISSUED',
      patient.id,
      dto,
      computedItems,
    );

    if (creationKey) {
      const keyedExisting = await this.findByCreationKeyOrThrowMismatch(
        this.prisma,
        clinicId,
        creationKey,
        creationFingerprint,
      );
      if (keyedExisting) {
        return keyedExisting;
      }
    }

    // Deduplicate identical retries for the same appointment, while issuing new invoices for distinct second procedures
    const existingSameItems = await this.findMatchingAppointmentInvoice(
      this.prisma,
      clinicId,
      patient.id,
      matchedApptId,
      notesApptId,
      computedItems,
    );
    if (existingSameItems) {
      return existingSameItems;
    }

    const candidateDescription =
      dto.description || computedItems.map((i) => i.name).join(', ');

    // Backend idempotency 3: Legacy untagged fallback only (never conflates distinct visits or keyed requests)
    if (!matchedApptId && !notesApptId && !creationKey) {
      const recentWindow = new Date(Date.now() - 15 * 60 * 1000);
      const recentMatch = await this.prisma.invoice.findFirst({
        where: {
          clinicId,
          patientId: patient.id,
          appointmentId: null,
          creationKey: null,
          status: { not: 'VOID' },
          createdAt: { gte: recentWindow },
          description: candidateDescription,
        },
        include: {
          items: true,
          payments: true,
          patient: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (recentMatch) {
        return recentMatch;
      }
    }

    return this.prisma.$transaction(async (tx) => {
      if (creationKey) {
        await this.lockInvoiceCreationScope(tx, clinicId, 'key', creationKey);
        const keyedExisting = await this.findByCreationKeyOrThrowMismatch(
          tx,
          clinicId,
          creationKey,
          creationFingerprint,
        );
        if (keyedExisting) {
          return keyedExisting;
        }
      }

      // In-transaction concurrency check (scoped to matching procedure line items)
      if (matchedApptId) {
        await this.lockInvoiceCreationScope(tx, clinicId, 'appt', matchedApptId);
        const txSameItems = await this.findMatchingAppointmentInvoice(
          tx,
          clinicId,
          patient.id,
          matchedApptId,
          notesApptId,
          computedItems,
        );
        if (txSameItems) return txSameItems;
      } else if (notesApptId) {
        const txSameNote = await this.findMatchingAppointmentInvoice(
          tx,
          clinicId,
          patient.id,
          undefined,
          notesApptId,
          computedItems,
        );
        if (txSameNote) return txSameNote;
      }

      await this.validateLineItemReferences(clinicId, computedItems, tx);
      await this.reserveTreatmentItems(tx, clinicId, computedItems);

      const invoiceNumber = await this.allocateInvoiceNumber(tx, clinicId);
      const description = candidateDescription;

      let initialInvoice;
      try {
        initialInvoice = await tx.invoice.create({
          data: {
            clinicId,
            invoiceNumber,
            patientId: patient.id,
            appointmentId: matchedApptId || dto.appointmentId,
            treatmentPlanId: dto.treatmentPlanId,
            creationKey: creationKey || null,
            creationFingerprint,
            description,
            notes: dto.notes,
            internalNotes: dto.internalNotes,
            dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
            issuedAt: new Date(),
            subtotal: totals.subtotal,
            discountTotal: totals.discountTotal,
            taxTotal: totals.taxTotal,
            totalAmount: totals.totalAmount,
            paidAmount: 0,
            balance: totals.totalAmount,
            status: InvoiceStatus.ISSUED,
            items: {
              create: computedItems.map((item) => ({
                serviceTariffId: item.serviceTariffId,
                treatmentPlanItemId: item.treatmentPlanItemId,
                name: item.name,
                category: item.category,
                toothNumber: item.toothNumber,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                discount: item.discount,
                gstRate: item.gstRate,
                taxableAmount: item.taxableAmount,
                taxAmount: item.taxAmount,
                totalAmount: item.totalAmount,
              })),
            },
          },
        });
      } catch (err) {
        this.handlePrismaError(err);
      }

      // Handle upfront payment if supplied
      if (dto.upfrontPayment && dto.upfrontPayment.amount > 0) {
        const payAmt = this.calc.round2(dto.upfrontPayment.amount);
        if (payAmt > totals.totalAmount) {
          throw new BadRequestException(
            `Upfront payment amount ₹${payAmt} exceeds total invoice amount ₹${totals.totalAmount}.`,
          );
        }

        await tx.invoicePayment.create({
          data: {
            clinicId,
            invoiceId: initialInvoice.id,
            type: InvoicePaymentType.PAYMENT,
            amount: payAmt,
            mode: dto.upfrontPayment.mode,
            reference: dto.upfrontPayment.reference,
            notes: dto.upfrontPayment.notes,
            idempotencyKey: dto.upfrontPayment.idempotencyKey,
            receivedById: user.id,
            receivedAt: new Date(),
          },
        });

        const newPaid = payAmt;
        const newBalance = this.calc.round2(totals.totalAmount - newPaid);
        const newStatus = this.calc.deriveInvoiceStatus(
          InvoiceStatus.ISSUED,
          totals.totalAmount,
          newPaid,
        );

        return tx.invoice.update({
          where: { id: initialInvoice.id },
          data: {
            paidAmount: newPaid,
            balance: newBalance,
            status: newStatus,
          },
          include: {
            items: true,
            payments: true,
            patient: {
              select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
            },
          },
        });
      }

      return tx.invoice.findUniqueOrThrow({
        where: { id: initialInvoice.id },
        include: {
          items: true,
          payments: true,
          patient: {
            select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
          },
        },
      });
    });
  }

  /**
   * Get list of invoices with search, status filter, patient filter, pagination.
   */
  async getInvoices(clinicId: string, query: InvoiceQueryDto) {
    const where: Prisma.InvoiceWhereInput = { clinicId };

    if (query.status) {
      where.status = query.status;
    }

    if (query.patientId) {
      const patient = await this.resolvePatient(clinicId, query.patientId);
      where.patientId = patient.id;
    }

    if (query.appointmentId) {
      where.appointmentId = query.appointmentId;
    }

    if (query.search) {
      const term = query.search.trim();
      where.OR = [
        { invoiceNumber: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        { patient: { firstName: { contains: term, mode: 'insensitive' } } },
        { patient: { lastName: { contains: term, mode: 'insensitive' } } },
        { patient: { patientCode: { contains: term, mode: 'insensitive' } } },
        { patient: { mobile: { contains: term, mode: 'insensitive' } } },
      ];
    }

    if (query.fromDate || query.toDate) {
      where.createdAt = {};
      if (query.fromDate) where.createdAt.gte = new Date(query.fromDate);
      if (query.toDate) {
        const toD = new Date(query.toDate);
        toD.setHours(23, 59, 59, 999);
        where.createdAt.lte = toD;
      }
    }

    const page = query.page || 1;
    const limit = query.limit || 50;
    const skip = (page - 1) * limit;

    const [total, items] = await Promise.all([
      this.prisma.invoice.count({ where }),
      this.prisma.invoice.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          patient: {
            select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
          },
          items: true,
          payments: {
            orderBy: { receivedAt: 'desc' },
          },
          voidedBy: {
            select: { id: true, fullName: true, email: true },
          },
        },
      }),
    ]);

    return {
      data: items,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Get invoice details by ID.
   */
  async getInvoiceById(clinicId: string, id: string, actor?: AuthenticatedUser) {
    const invoice = await this.prisma.invoice.findFirst({
      where: {
        clinicId,
        OR: [{ id }, { invoiceNumber: id }],
      },
      include: {
        patient: true,
        items: {
          include: {
            serviceTariff: true,
          },
        },
        payments: {
          orderBy: { receivedAt: 'desc' },
          include: {
            receivedBy: {
              select: { id: true, fullName: true, email: true },
            },
          },
        },

        treatmentPlan: true,
        voidedBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException(`Invoice ${id} not found`);
    }

    await this.validateInvoiceLinks(this.prisma, clinicId, invoice.patientId, invoice.appointmentId, invoice.treatmentPlanId);
    const appointment = invoice.appointmentId ? await this.prisma.appointment.findFirst({ where: { id: invoice.appointmentId, clinicId, patientId: invoice.patientId } }) : null;
    if (!actor || !canPerform(actor, 'clinical.read')) {
      const { medicalSafetyAlerts: _medicalSafetyAlerts, ...patient } = invoice.patient;
      const safeAppointment = appointment ? { ...appointment, notes: null } : null;
      const safePlan = invoice.treatmentPlan ? { ...invoice.treatmentPlan, notes: null, clinicalNoteId: null } : null;
      return { ...invoice, patient, appointment: safeAppointment, treatmentPlan: safePlan };
    }
    return { ...invoice, appointment };
  }

  /**
   * Cancel / Void an issued invoice. Requires audit reason.
   * If payments exist, they must be refunded first.
   */
  async voidInvoice(
    clinicId: string,
    user: AuthenticatedUser,
    id: string,
    dto: VoidInvoiceDto,
  ) {
    const cleanReason = dto?.reason?.trim();
    if (!cleanReason) {
      throw new BadRequestException('A cancellation reason is required before confirming invoice cancellation.');
    }

    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'Invoice', clinicId, id);

      const invoice = await tx.invoice.findFirst({
      where: {
        clinicId,
        OR: [{ id }, { invoiceNumber: id }],
      },
    });
    if (!invoice) {
      throw new NotFoundException(`Invoice ${id} not found`);
    }

    if (invoice.status === InvoiceStatus.VOID) {
      throw new BadRequestException('Invoice is already cancelled');
    }

    if (invoice.status === InvoiceStatus.PAID || Number(invoice.paidAmount) > 0) {
      throw new BadRequestException(
        `Paid invoices cannot be cancelled. If a reversal is needed, please use the refund option on the payment records.`,
      );
    }

    const voided = await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        status: InvoiceStatus.VOID,
        balance: 0,
        voidedAt: new Date(),
        voidedById: user.id,
        voidReason: cleanReason,
      },
      include: {
        items: true,
        payments: true,
        patient: {
          select: { id: true, patientCode: true, firstName: true, lastName: true },
        },
        voidedBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });

    this.auditLog?.recordEvent({
      clinicId,
      module: 'Billing',
      action: 'BILLING_INVOICE_VOID',
      actorId: user.id,
      actorName: user.name || user.fullName,
      actorRole: user.role,
      description: `Invoice ${invoice.invoiceNumber} cancelled. Reason: ${cleanReason}`,
      severity: 'warn',
    });

    return voided;

    }, { maxWait: 10000, timeout: 20000 });
  }

  /**
   * Permanently delete/remove a cancelled or draft invoice.
   * Active issued invoices cannot be deleted (they must be cancelled first).
   */
  async deleteInvoice(clinicId: string, user: AuthenticatedUser, id: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: {
        clinicId,
        OR: [{ id }, { invoiceNumber: id }],
      },
      include: {
        payments: true,
        items: true,
      },
    });

    if (!invoice) {
      throw new NotFoundException(`Invoice ${id} not found`);
    }

    if (invoice.status !== InvoiceStatus.VOID && invoice.status !== InvoiceStatus.DRAFT) {
      throw new BadRequestException('Only cancelled or draft invoices can be removed.');
    }

    await this.prisma.$transaction(async (tx) => {
      // Disconnect or delete any payments attached to this invoice
      if (invoice.payments.length > 0) {
        await tx.invoicePayment.updateMany({
          where: { invoiceId: invoice.id, clinicId },
          data: { refundForPaymentId: null },
        });
        await tx.invoicePayment.deleteMany({
          where: { invoiceId: invoice.id, clinicId },
        });
      }

      // Delete items
      await tx.invoiceLineItem.deleteMany({
        where: { invoiceId: invoice.id, clinicId },
      });

      // Delete the invoice record
      await tx.invoice.delete({
        where: { id: invoice.id },
      });
    });

    this.auditLog?.recordEvent({
      clinicId,
      module: 'Billing',
      action: 'BILLING_INVOICE_DELETE',
      actorId: user.id,
      actorName: user.name || user.fullName,
      actorRole: user.role,
      description: `Cancelled invoice ${invoice.invoiceNumber} permanently removed.`,
      severity: 'info',
    });

    return { success: true, id: invoice.id, invoiceNumber: invoice.invoiceNumber };
  }

  // ==========================================
  // 2. PAYMENT MANAGEMENT & REFUNDS
  // ==========================================

  private async assertMatchingPaymentIdempotency(
    client: Prisma.TransactionClient | PrismaService,
    clinicId: string,
    existing: any,
    requestedInvoiceRef: string,
    payAmount: number,
    mode: PaymentMode,
  ) {
    let matchesInvoice =
      existing.invoiceId === requestedInvoiceRef ||
      existing.invoice?.invoiceNumber === requestedInvoiceRef;

    if (!matchesInvoice) {
      const targetInvoice = await client.invoice.findFirst({
        where: {
          clinicId,
          OR: [{ id: requestedInvoiceRef }, { invoiceNumber: requestedInvoiceRef }],
        },
        select: { id: true },
      });
      matchesInvoice = Boolean(targetInvoice && existing.invoiceId === targetInvoice.id);
    }

    const matchesAmount = this.calc.round2(Number(existing.amount)) === payAmount;
    const matchesMode = existing.mode === mode;

    if (!matchesInvoice || !matchesAmount || !matchesMode) {
      throw new ConflictException(
        'Payment idempotencyKey was already used for a different invoice, amount, or mode.',
      );
    }
    return existing;
  }

  /**
   * Record a payment against an invoice with row-level locking and idempotency protection.
   */
  async recordPayment(
    clinicId: string,
    user: AuthenticatedUser,
    invoiceId: string,
    dto: RecordPaymentDto,
  ) {
    const payAmount = this.calc.round2(dto.amount);
    if (payAmount <= 0) {
      throw new BadRequestException('Payment amount must be greater than zero');
    }

    const idemKey = dto.idempotencyKey?.trim() || undefined;

    // 1. Check idempotency key with canonical (invoiceId, amount, mode) binding
    if (idemKey) {
      const existing = await this.prisma.invoicePayment.findUnique({
        where: {
          clinicId_idempotencyKey: {
            clinicId,
            idempotencyKey: idemKey,
          },
        },
        include: {
          invoice: true,
        },
      });
      if (existing) {
        return this.assertMatchingPaymentIdempotency(
          this.prisma,
          clinicId,
          existing,
          invoiceId,
          payAmount,
          dto.mode,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      if (idemKey) {
        await this.lockInvoiceCreationScope(tx, clinicId, 'pay', idemKey);
        const txExisting = await tx.invoicePayment.findUnique({
          where: {
            clinicId_idempotencyKey: {
              clinicId,
              idempotencyKey: idemKey,
            },
          },
          include: {
            invoice: true,
          },
        });
        if (txExisting) {
          return this.assertMatchingPaymentIdempotency(
            tx,
            clinicId,
            txExisting,
            invoiceId,
            payAmount,
            dto.mode,
          );
        }
      }

      // Row-level lock the invoice to prevent concurrent overpayments
      const lockedInvoices = await tx.$queryRaw<
        {
          id: string;
          clinicId: string;
          status: InvoiceStatus;
          totalAmount: Prisma.Decimal;
          paidAmount: Prisma.Decimal;
          balance: Prisma.Decimal;
        }[]
      >`
        SELECT "id", "clinicId", "status", "totalAmount", "paidAmount", "balance"
        FROM "Invoice"
        WHERE ("id" = ${invoiceId} OR "invoiceNumber" = ${invoiceId}) AND "clinicId" = ${clinicId}
        FOR UPDATE;
      `;

      if (!lockedInvoices || lockedInvoices.length === 0) {
        throw new NotFoundException(`Invoice ${invoiceId} not found`);
      }

      const invoice = lockedInvoices[0];

      if (invoice.status === InvoiceStatus.DRAFT) {
        throw new BadRequestException('Cannot record payment against an unissued draft invoice.');
      }
      if (invoice.status === InvoiceStatus.VOID) {
        throw new BadRequestException('Cannot record payment against a cancelled invoice.');
      }

      const currentBalance = Number(invoice.balance);
      if (payAmount > currentBalance + 0.001) {
        throw new BadRequestException(
          `Payment amount ₹${payAmount} exceeds remaining balance ₹${currentBalance}.`,
        );
      }

      const payment = await tx.invoicePayment.create({
        data: {
          clinicId,
          invoiceId: invoice.id,
          type: InvoicePaymentType.PAYMENT,
          amount: payAmount,
          mode: dto.mode,
          reference: dto.reference,
          notes: dto.notes,
          idempotencyKey: idemKey,
          receivedById: user.id,
          receivedAt: dto.receivedAt ? new Date(dto.receivedAt) : new Date(),
        },
      });

      // Recalculate invoice totals and balance
      const newPaid = this.calc.round2(Number(invoice.paidAmount) + payAmount);
      const newBalance = this.calc.round2(Math.max(0, Number(invoice.totalAmount) - newPaid));
      const newStatus = this.calc.deriveInvoiceStatus(
        invoice.status,
        Number(invoice.totalAmount),
        newPaid,
      );

      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          paidAmount: newPaid,
          balance: newBalance,
          status: newStatus,
        },
      });

      return payment;
    });
  }

  /**
   * Refund an existing payment. Links back to the original payment.
   */
  async refundPayment(
    clinicId: string,
    user: AuthenticatedUser,
    paymentId: string,
    dto: RefundPaymentDto,
  ) {
    const refundAmount = this.calc.round2(dto.amount);
    if (refundAmount <= 0) {
      throw new BadRequestException('Refund amount must be greater than zero');
    }

    return this.prisma.$transaction(async (tx) => {
      const original = await tx.invoicePayment.findFirst({
        where: { id: paymentId, clinicId },
        include: { invoice: true },
      });
      if (!original) {
        throw new NotFoundException(`Payment ${paymentId} not found`);
      }

      if (original.type !== InvoicePaymentType.PAYMENT) {
        throw new BadRequestException('Can only refund original inbound payments.');
      }

      // Check if already refunded
      const existingRefund = await tx.invoicePayment.findFirst({
        where: { refundForPaymentId: original.id, clinicId },
      });
      if (existingRefund) {
        throw new BadRequestException(`Payment ${paymentId} has already been refunded.`);
      }

      if (refundAmount > Number(original.amount)) {
        throw new BadRequestException(
          `Refund amount ₹${refundAmount} exceeds original payment amount ₹${Number(original.amount)}.`,
        );
      }

      // Row-lock invoice
      await tx.$executeRaw`
        SELECT "id" FROM "Invoice" WHERE "id" = ${original.invoiceId} AND "clinicId" = ${clinicId} FOR UPDATE;
      `;

      const refund = await tx.invoicePayment.create({
        data: {
          clinicId,
          invoiceId: original.invoiceId,
          type: InvoicePaymentType.REFUND,
          amount: refundAmount,
          mode: original.mode,
          reference: dto.reference || `REFUND-${original.id.slice(0, 8)}`,
          notes: dto.reason,
          refundForPaymentId: original.id,
          receivedById: user.id,
          receivedAt: new Date(),
        },
      });

      // Recalculate invoice balance
      const invoice = await tx.invoice.findUniqueOrThrow({
        where: { id: original.invoiceId },
      });

      const newPaid = this.calc.round2(Math.max(0, Number(invoice.paidAmount) - refundAmount));
      const newBalance = this.calc.round2(Math.max(0, Number(invoice.totalAmount) - newPaid));
      const newStatus = this.calc.deriveInvoiceStatus(
        invoice.status,
        Number(invoice.totalAmount),
        newPaid,
      );

      await tx.invoice.update({
        where: { id: original.invoiceId },
        data: {
          paidAmount: newPaid,
          balance: newBalance,
          status: newStatus,
        },
      });

      return refund;
    });
  }

  // ==========================================
  // 3. PENDING DUES & AGING
  // ==========================================

  /**
   * Get all pending dues with aging categories (0-30, 31-60, 60+).
   */
  async getPendingDues(clinicId: string, query: DuesQueryDto) {
    const where: Prisma.InvoiceWhereInput = {
      clinicId,
      status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] },
      balance: { gt: 0 },
    };

    if (query.patientId) {
      const patient = await this.resolvePatient(clinicId, query.patientId);
      where.patientId = patient.id;
    }

    if (query.search) {
      const term = query.search.trim();
      where.OR = [
        { invoiceNumber: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        { patient: { firstName: { contains: term, mode: 'insensitive' } } },
        { patient: { lastName: { contains: term, mode: 'insensitive' } } },
        { patient: { patientCode: { contains: term, mode: 'insensitive' } } },
      ];
    }

    const invoices = await this.prisma.invoice.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        patient: {
          select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
        },
      },
    });

    const now = new Date();
    let totalOutstanding = 0;
    const breakdown = { '0-30': 0, '31-60': 0, '60+': 0 };

    const enriched = invoices.map((inv) => {
      const bal = Number(inv.balance);
      totalOutstanding += bal;

      const dateToUse = inv.issuedAt || inv.createdAt;
      const ageCategory = this.calc.getAgingCategory(dateToUse);
      breakdown[ageCategory] += bal;

      const diffDays = Math.floor(
        (now.getTime() - new Date(dateToUse).getTime()) / (1000 * 60 * 60 * 24),
      );

      return {
        ...inv,
        ageDays: diffDays,
        ageCategory,
      };
    });

    // Apply age filter if not 'all'
    const filtered =
      query.aging && query.aging !== 'all'
        ? enriched.filter((i) => i.ageCategory === query.aging)
        : enriched;

    return {
      summary: {
        totalOutstanding: this.calc.round2(totalOutstanding),
        invoiceCount: invoices.length,
        breakdown: {
          '0-30': this.calc.round2(breakdown['0-30']),
          '31-60': this.calc.round2(breakdown['31-60']),
          '60+': this.calc.round2(breakdown['60+']),
        },
      },
      invoices: filtered,
    };
  }

  /**
   * Aggregates outstanding balances patient-wise.
   */
  async getPatientWiseDues(clinicId: string) {
    const invoices = await this.prisma.invoice.findMany({
      where: {
        clinicId,
        status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] },
        balance: { gt: 0 },
      },
      include: {
        patient: {
          select: { id: true, patientCode: true, firstName: true, lastName: true, mobile: true },
        },
      },
    });

    const patientMap = new Map<
      string,
      {
        patientId: string;
        patientCode: string;
        patientName: string;
        mobile: string;
        totalDue: number;
        invoiceCount: number;
        oldestInvoiceDate: Date;
      }
    >();

    for (const inv of invoices) {
      const pId = inv.patientId;
      const bal = Number(inv.balance);
      const invDate = inv.issuedAt || inv.createdAt;
      const patientFullName = `${inv.patient.firstName} ${inv.patient.lastName}`.trim();

      if (!patientMap.has(pId)) {
        patientMap.set(pId, {
          patientId: pId,
          patientCode: inv.patient.patientCode || '',
          patientName: patientFullName,
          mobile: inv.patient.mobile || '',
          totalDue: bal,
          invoiceCount: 1,
          oldestInvoiceDate: invDate,
        });
      } else {
        const item = patientMap.get(pId)!;
        item.totalDue += bal;
        item.invoiceCount += 1;
        if (new Date(invDate) < new Date(item.oldestInvoiceDate)) {
          item.oldestInvoiceDate = invDate;
        }
      }
    }

    const list = Array.from(patientMap.values())
      .map((p) => ({
        ...p,
        totalDue: this.calc.round2(p.totalDue),
      }))
      .sort((a, b) => b.totalDue - a.totalDue);

    return list;
  }

  // ==========================================
  // 4. DAILY COLLECTIONS & RECONCILIATION
  // ==========================================

  /**
   * Daily collections summary and reconciliation for a specific date or date range.
   */
  async getDailyCollections(clinicId: string, query: CollectionQueryDto) {
    const where: Prisma.InvoicePaymentWhereInput = { clinicId };

    if (query.mode) {
      where.mode = query.mode;
    }

    if (query.date) {
      const start = new Date(`${query.date}T00:00:00.000Z`);
      const end = new Date(`${query.date}T23:59:59.999Z`);
      where.receivedAt = { gte: start, lte: end };
    } else if (query.fromDate || query.toDate) {
      where.receivedAt = {};
      if (query.fromDate) where.receivedAt.gte = new Date(query.fromDate);
      if (query.toDate) {
        const toD = new Date(query.toDate);
        toD.setHours(23, 59, 59, 999);
        where.receivedAt.lte = toD;
      }
    } else {
      // Default to today
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const endToday = new Date();
      endToday.setHours(23, 59, 59, 999);
      where.receivedAt = { gte: today, lte: endToday };
    }

    const payments = await this.prisma.invoicePayment.findMany({
      where,
      orderBy: { receivedAt: 'desc' },
      include: {
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            patientId: true,
            patient: { select: { firstName: true, lastName: true, patientCode: true } },
          },
        },
        receivedBy: {
          select: { id: true, fullName: true },
        },
      },
    });

    let grossCollections = 0;
    let totalRefunds = 0;
    const byMode: Record<string, { payments: number; refunds: number; net: number }> = {
      CASH: { payments: 0, refunds: 0, net: 0 },
      CARD: { payments: 0, refunds: 0, net: 0 },
      UPI: { payments: 0, refunds: 0, net: 0 },
      NET_BANKING: { payments: 0, refunds: 0, net: 0 },
      CHEQUE: { payments: 0, refunds: 0, net: 0 },
    };

    for (const p of payments) {
      const amt = Number(p.amount);
      const modeKey = p.mode || 'UPI';
      if (!byMode[modeKey]) {
        byMode[modeKey] = { payments: 0, refunds: 0, net: 0 };
      }

      if (p.type === InvoicePaymentType.PAYMENT) {
        grossCollections += amt;
        byMode[modeKey].payments += amt;
      } else if (p.type === InvoicePaymentType.REFUND) {
        totalRefunds += amt;
        byMode[modeKey].refunds += amt;
      }
    }

    for (const k of Object.keys(byMode)) {
      byMode[k].payments = this.calc.round2(byMode[k].payments);
      byMode[k].refunds = this.calc.round2(byMode[k].refunds);
      byMode[k].net = this.calc.round2(byMode[k].payments - byMode[k].refunds);
    }

    return {
      date: query.date || new Date().toISOString().slice(0, 10),
      grossCollections: this.calc.round2(grossCollections),
      totalRefunds: this.calc.round2(totalRefunds),
      netCollections: this.calc.round2(grossCollections - totalRefunds),
      byMode,
      transactions: payments,
    };
  }

  // ==========================================
  // 5. BILLING OVERVIEW DASHBOARD
  // ==========================================

  /**
   * Complete overview dashboard with persistent financial metrics.
   */
  async getDashboardOverview(clinicId: string) {
    const [invoices, payments, recentInvoices, recentPayments] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { clinicId },
        select: {
          id: true,
          status: true,
          totalAmount: true,
          paidAmount: true,
          balance: true,
          createdAt: true,
        },
      }),
      this.prisma.invoicePayment.findMany({
        where: { clinicId },
        select: {
          id: true,
          amount: true,
          type: true,
          mode: true,
          receivedAt: true,
        },
      }),
      this.prisma.invoice.findMany({
        where: { clinicId },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          patient: {
            select: { firstName: true, lastName: true, patientCode: true },
          },
        },
      }),
      this.prisma.invoicePayment.findMany({
        where: { clinicId },
        take: 5,
        orderBy: { receivedAt: 'desc' },
        include: {
          invoice: {
            select: {
              invoiceNumber: true,
              patient: { select: { firstName: true, lastName: true } },
            },
          },
        },
      }),
    ]);

    let totalInvoiced = 0;
    let totalCollected = 0;
    let outstandingBalance = 0;
    const statusCounts = {
      PAID: 0,
      PARTIALLY_PAID: 0,
      ISSUED: 0,
      DRAFT: 0,
      VOID: 0,
    };

    for (const inv of invoices) {
      if (inv.status !== InvoiceStatus.VOID) {
        totalInvoiced += Number(inv.totalAmount);
        totalCollected += Number(inv.paidAmount);
        if (
          inv.status === InvoiceStatus.ISSUED ||
          inv.status === InvoiceStatus.PARTIALLY_PAID
        ) {
          outstandingBalance += Number(inv.balance);
        }
      }
      if (statusCounts[inv.status] !== undefined) {
        statusCounts[inv.status] += 1;
      }
    }

    const modeTotals: Record<string, number> = {
      UPI: 0,
      CASH: 0,
      CARD: 0,
      NET_BANKING: 0,
      CHEQUE: 0,
    };

    for (const p of payments) {
      const amt = Number(p.amount);
      const sign = p.type === InvoicePaymentType.PAYMENT ? 1 : -1;
      const m = p.mode in modeTotals ? p.mode : 'UPI';
      modeTotals[m] += sign * amt;
    }

    for (const m of Object.keys(modeTotals)) {
      modeTotals[m] = this.calc.round2(Math.max(0, modeTotals[m]));
    }

    return {
      metrics: {
        totalInvoiced: this.calc.round2(totalInvoiced),
        totalCollected: this.calc.round2(totalCollected),
        outstandingBalance: this.calc.round2(outstandingBalance),
        statusCounts,
      },
      paymentModeBreakdown: modeTotals,
      recentInvoices,
      recentPayments,
    };
  }

  // ==========================================
  // 6. SERVICE TARIFFS / MASTER PRICE LIST
  // ==========================================

  async createTariff(clinicId: string, dto: CreateTariffDto) {
    const fee = this.calc.round2(dto.standardFee ?? dto.price ?? 0);
    const offerPrice = dto.offerPrice ? this.calc.round2(dto.offerPrice) : null;
    const { gstClass, defaultRate } = this.calc.parseGstClass(dto.gstClass);
    const gstRate = dto.gstRate !== undefined ? this.calc.round2(dto.gstRate) : defaultRate;

    return this.prisma.serviceTariff.create({
      data: {
        clinicId,
        name: dto.name.trim(),
        code: dto.code?.trim(),
        category: dto.category || 'General',
        standardFee: fee,
        offerPrice,
        gstClass,
        gstRate,
        isActive: dto.isActive !== undefined ? dto.isActive : true,
      },
    });
  }

  async getTariffs(clinicId: string, query: TariffQueryDto) {
    const where: Prisma.ServiceTariffWhereInput = { clinicId };

    if (query.category) {
      where.category = query.category;
    }
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.search) {
      const term = query.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { code: { contains: term, mode: 'insensitive' } },
        { category: { contains: term, mode: 'insensitive' } },
      ];
    }

    return this.prisma.serviceTariff.findMany({
      where,
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
  }

  async getTariffById(clinicId: string, id: string) {
    const tariff = await this.prisma.serviceTariff.findFirst({
      where: { id, clinicId },
    });
    if (!tariff) {
      throw new NotFoundException(`Tariff ${id} not found`);
    }
    return tariff;
  }

  async updateTariff(clinicId: string, id: string, dto: UpdateTariffDto) {
    await this.getTariffById(clinicId, id);

    const data: Prisma.ServiceTariffUpdateInput = {};
    if (dto.name) data.name = dto.name.trim();
    if (dto.code !== undefined) data.code = dto.code ? dto.code.trim() : null;
    if (dto.category) data.category = dto.category.trim();
    if (dto.standardFee !== undefined || dto.price !== undefined) {
      data.standardFee = this.calc.round2(dto.standardFee ?? dto.price ?? 0);
    }
    if (dto.offerPrice !== undefined) {
      data.offerPrice = dto.offerPrice ? this.calc.round2(dto.offerPrice) : null;
    }
    if (dto.gstClass) {
      const parsed = this.calc.parseGstClass(dto.gstClass);
      data.gstClass = parsed.gstClass;
      if (dto.gstRate === undefined) data.gstRate = parsed.defaultRate;
    }
    if (dto.gstRate !== undefined) {
      data.gstRate = this.calc.round2(dto.gstRate);
    }
    if (dto.isActive !== undefined) {
      data.isActive = dto.isActive;
    }

    return this.prisma.serviceTariff.update({
      where: { id },
      data,
    });
  }

  async toggleTariffActive(clinicId: string, id: string) {
    const tariff = await this.getTariffById(clinicId, id);
    return this.prisma.serviceTariff.update({
      where: { id },
      data: { isActive: !tariff.isActive },
    });
  }

  async deleteTariff(clinicId: string, id: string) {
    await this.getTariffById(clinicId, id);

    // If tariff is linked to invoice line items, deactivate it instead of hard deleting
    const linkedCount = await this.prisma.invoiceLineItem.count({
      where: { serviceTariffId: id, clinicId },
    });

    if (linkedCount > 0) {
      return this.prisma.serviceTariff.update({
        where: { id },
        data: { isActive: false },
      });
    }

    return this.prisma.serviceTariff.delete({
      where: { id },
    });
  }

  // ==========================================
  // 7. EXPENSE MANAGEMENT
  // ==========================================

  async createExpense(
    clinicId: string,
    user: AuthenticatedUser,
    dto: CreateExpenseDto,
  ) {
    const category = this.calc.parseExpenseCategory(dto.category);
    const amount = this.calc.round2(dto.amount);
    const mode = dto.mode || PaymentMode.CASH;

    return this.prisma.$transaction(async (tx) => {
      const seqRows = await tx.$queryRaw<{ assignedValue: number }[]>`
        INSERT INTO "ClinicSequence" ("id", "clinicId", "sequenceType", "currentValue", "updatedAt")
        VALUES (gen_random_uuid(), ${clinicId}, 'EXPENSE', 1001, NOW())
        ON CONFLICT ("clinicId", "sequenceType")
        DO UPDATE SET "currentValue" = "ClinicSequence"."currentValue" + 1, "updatedAt" = NOW()
        RETURNING "currentValue" AS "assignedValue";
      `;
      const assigned = seqRows[0]?.assignedValue ?? 1001;
      const expenseNumber = `EXP-${assigned}`;

      return tx.expense.create({
        data: {
          clinicId,
          expenseNumber,
          date: new Date(dto.date),
          category,
          description: dto.description.trim(),
          vendor: dto.vendor?.trim(),
          amount,
          mode,
          reference: dto.reference?.trim(),
          paidById: user.id,
        },
        include: {
          paidBy: {
            select: { id: true, fullName: true, email: true },
          },
        },
      });
    });
  }

  async getExpenses(clinicId: string, query: ExpenseQueryDto) {
    const where: Prisma.ExpenseWhereInput = { clinicId };

    if (query.category) {
      where.category = this.calc.parseExpenseCategory(query.category);
    }

    if (query.fromDate || query.toDate) {
      where.date = {};
      if (query.fromDate) where.date.gte = new Date(query.fromDate);
      if (query.toDate) where.date.lte = new Date(query.toDate);
    }

    if (query.search) {
      const term = query.search.trim();
      where.OR = [
        { description: { contains: term, mode: 'insensitive' } },
        { vendor: { contains: term, mode: 'insensitive' } },
        { expenseNumber: { contains: term, mode: 'insensitive' } },
      ];
    }

    return this.prisma.expense.findMany({
      where,
      orderBy: { date: 'desc' },
      include: {
        paidBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });
  }

  async getExpenseSummary(clinicId: string) {
    const expenses = await this.prisma.expense.findMany({
      where: { clinicId },
    });

    let totalAmount = 0;
    const byCategory: Record<string, number> = {};

    for (const exp of expenses) {
      const amt = Number(exp.amount);
      totalAmount += amt;
      byCategory[exp.category] = (byCategory[exp.category] || 0) + amt;
    }

    for (const k of Object.keys(byCategory)) {
      byCategory[k] = this.calc.round2(byCategory[k]);
    }

    return {
      totalAmount: this.calc.round2(totalAmount),
      count: expenses.length,
      byCategory,
    };
  }

  async getExpenseById(clinicId: string, id: string) {
    const exp = await this.prisma.expense.findFirst({
      where: { id, clinicId },
      include: {
        paidBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });
    if (!exp) {
      throw new NotFoundException(`Expense ${id} not found`);
    }
    return exp;
  }

  async updateExpense(
    clinicId: string,
    id: string,
    dto: UpdateExpenseDto,
  ) {
    await this.getExpenseById(clinicId, id);

    const data: Prisma.ExpenseUpdateInput = {};
    if (dto.date) data.date = new Date(dto.date);
    if (dto.category) data.category = this.calc.parseExpenseCategory(dto.category);
    if (dto.description) data.description = dto.description.trim();
    if (dto.vendor !== undefined) data.vendor = dto.vendor ? dto.vendor.trim() : null;
    if (dto.amount !== undefined) data.amount = this.calc.round2(dto.amount);
    if (dto.mode) data.mode = dto.mode;
    if (dto.reference !== undefined) data.reference = dto.reference ? dto.reference.trim() : null;

    return this.prisma.expense.update({
      where: { id },
      data,
    });
  }

  async deleteExpense(clinicId: string, id: string) {
    await this.getExpenseById(clinicId, id);
    return this.prisma.expense.delete({
      where: { id },
    });
  }

  // ==========================================
  // 8. TREATMENT PLAN INTEGRATION
  // ==========================================

  /**
   * Create an invoice directly from a multi-stage clinical treatment plan.
   * Prevents duplicate billing of already billed items.
   */
  async createInvoiceFromTreatmentPlan(
    clinicId: string,
    user: AuthenticatedUser,
    dto: InvoiceFromTreatmentPlanDto,
  ) {
    this.assertPaymentPermission(user, dto.upfrontPayment);
    const plan = await this.prisma.treatmentPlan.findFirst({
      where: { id: dto.treatmentPlanId, clinicId },
      include: {
        patient: true,
        stages: {
          include: {
            items: true,
          },
        },
      },
    });

    if (!plan) {
      throw new NotFoundException(`Treatment Plan ${dto.treatmentPlanId} not found`);
    }

    // Filter stages if specified
    const targetStages = dto.stageId
      ? plan.stages.filter((s) => s.id === dto.stageId)
      : plan.stages;

    // Collect treatment items
    let allItems = targetStages.flatMap((s) => s.items);

    if (dto.itemIds && dto.itemIds.length > 0) {
      allItems = allItems.filter((item) => dto.itemIds!.includes(item.id));
    }

    if (allItems.length === 0) {
      throw new BadRequestException('No treatment plan items found to bill.');
    }

    // Check for already billed items
    const alreadyBilled = await this.prisma.invoiceLineItem.findMany({
      where: {
        treatmentPlanItemId: { in: allItems.map((i) => i.id) },
        clinicId,
        invoice: {
          status: { not: InvoiceStatus.VOID },
        },
      },
      select: {
        treatmentPlanItemId: true,
        invoice: { select: { invoiceNumber: true } },
      },
    });

    if (alreadyBilled.length > 0) {
      const billedIds = alreadyBilled.map((b) => b.treatmentPlanItemId);
      throw new ConflictException(
        `The following treatment plan items have already been billed in active invoice(s): ${billedIds.join(', ')}`,
      );
    }

    // Convert items to line items
    const lineItems: ComputedLineItem[] = allItems.map((item) => {
      return this.calc.computeLineItem({
        treatmentPlanItemId: item.id,
        name: item.procedureName,
        category: item.category,
        toothNumber: item.toothNumber || undefined,
        quantity: item.quantity,
        unitPrice: Number(item.unitFee),
        discount: Number(item.discount || 0),
        gstRate: 0,
      });
    });

    if (dto.issueImmediately) {
      return this.createAndIssueInvoice(clinicId, user, {
        patientId: plan.patientId,
        appointmentId: dto.appointmentId,
        treatmentPlanId: plan.id,
        description: `Billed from Treatment Plan: ${plan.title}`,
        notes: dto.notes,
        internalNotes: dto.internalNotes,
        items: lineItems,
        upfrontPayment: dto.upfrontPayment,
      });
    } else {
      return this.createDraftInvoice(clinicId, user, {
        patientId: plan.patientId,
        appointmentId: dto.appointmentId,
        treatmentPlanId: plan.id,
        description: `Billed from Treatment Plan: ${plan.title}`,
        notes: dto.notes,
        internalNotes: dto.internalNotes,
        items: lineItems,
      });
    }
  }
}
