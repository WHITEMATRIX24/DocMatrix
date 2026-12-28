import { InventoryMovementType } from '@prisma/client';
import { createHash } from 'node:crypto';
import { localParts } from '../common/clinic-time.js';
import { canPerform } from '../common/decorators/operation-permission.decorator.js';
import { practitionerWhere, isVerifiedPractitioner } from '../common/practitioner.policy.js';
import { lockInventoryItems } from '../common/transaction-locks.js';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { Injectable, NotFoundException, Logger, BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';

export function normalizeInventorySku(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, '').toUpperCase() : '';
}
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateItemDto } from './dto/create-item.dto.js';
import { AddBatchDto } from './dto/add-batch.dto.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';
import { AdjustStockDto } from './dto/adjust-stock.dto.js';
import { ConfirmDeductionDto } from './dto/confirm-deduction.dto.js';

type MovementActor = Pick<AuthenticatedUser, 'id' | 'fullName' | 'name' | 'email' | 'role'> | null | undefined;

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private prisma: PrismaService) {}

  private async assertStockConsistent(tx: any, clinicId: string, item: { id: string; totalStock: number }) {
    const batches = await tx.inventoryBatch.findMany({ where: { clinicId, itemId: item.id } });
    if (batches.reduce((sum: number, batch: any) => sum + batch.quantity, 0) !== item.totalStock) {
      throw new BadRequestException('Stock requires reconciliation: the stored total differs from batch quantities. Verify opening stock before changing this item.');
    }
  }

  private async synchronizeTotal(tx: any, clinicId: string, itemId: string) {
    const batches = await tx.inventoryBatch.findMany({ where: { clinicId, itemId } });
    const totalStock = batches.reduce((sum: number, batch: any) => sum + batch.quantity, 0);
    return tx.inventoryItem.update({ where: { id: itemId }, data: { totalStock } });
  }

  private isBatchExpired(expiryDate: string | null | undefined, todayIsoDate: string): boolean {
    const raw = typeof expiryDate === 'string' ? expiryDate.trim().slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return true;
    const parsed = new Date(`${raw}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) return true;
    return raw < todayIsoDate;
  }

  private parseExpiryTimestamp(expiryDate: string | null | undefined): number {
    const raw = typeof expiryDate === 'string' ? expiryDate.trim().slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Number.MAX_SAFE_INTEGER;
    const parsed = Date.parse(`${raw}T00:00:00.000Z`);
    return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
  }

  private compareBatchesFefo(
    a: { expiryDate: string; batchNumber: string },
    b: { expiryDate: string; batchNumber: string },
  ): number {
    const expiryDiff = this.parseExpiryTimestamp(a.expiryDate) - this.parseExpiryTimestamp(b.expiryDate);
    if (expiryDiff !== 0) return expiryDiff;
    return a.batchNumber.localeCompare(b.batchNumber);
  }

  private extractAuditBatchDeductions(materials: unknown) {
    if (!Array.isArray(materials)) return [];
    const flattened: Array<Record<string, unknown>> = [];
    for (const mat of materials as Array<Record<string, any>>) {
      if (!mat || typeof mat !== 'object') continue;
      if (Array.isArray(mat.batchDeductions) && mat.batchDeductions.length > 0) {
        for (const bd of mat.batchDeductions) {
          flattened.push({
            itemId: mat.itemId,
            name: mat.name,
            unit: mat.unit,
            ...bd,
          });
        }
      } else if (mat.batchNumber && Number(mat.confirmedQty || 0) + Number(mat.wastageQty || 0) > 0) {
        const deductedQty = Number(mat.confirmedQty || 0) + Number(mat.wastageQty || 0);
        flattened.push({
          itemId: mat.itemId,
          name: mat.name,
          unit: mat.unit,
          batchNumber: mat.batchNumber,
          deductedQty,
          confirmedQty: Number(mat.confirmedQty || 0),
          wastageQty: Number(mat.wastageQty || 0),
        });
      }
    }
    return flattened;
  }

  private resolveActor(actor?: MovementActor, fallbackName?: string) {
    const actorName =
      actor?.fullName?.trim() ||
      actor?.name?.trim() ||
      actor?.email?.trim() ||
      fallbackName?.trim() ||
      'System';
    return {
      actorId: actor?.id ?? null,
      actorName,
      actorRole: actor?.role ?? null,
    };
  }

  private async recordMovement(
    tx: any,
    params: {
      clinicId: string;
      item: { id: string; sku?: string | null; name?: string | null; unit?: string | null };
      batch?: { id?: string | null; batchNumber?: string | null } | null;
      batchNumber?: string;
      movementType: InventoryMovementType;
      previousQty: number;
      quantityDelta: number;
      newQty: number;
      itemPreviousQty?: number | null;
      itemNewQty?: number | null;
      reason: string;
      actor?: MovementActor;
      fallbackActorName?: string;
      referenceId?: string | null;
      referenceType?: string | null;
      metadata?: Record<string, unknown> | null;
    },
  ) {
    const resolvedActor = this.resolveActor(params.actor, params.fallbackActorName);
    return tx.inventoryMovement.create({
      data: {
        clinicId: params.clinicId,
        itemId: params.item.id,
        itemSku: params.item.sku || params.item.id,
        itemName: params.item.name || 'Inventory Item',
        unit: params.item.unit || 'units',
        batchId: params.batch?.id ?? null,
        batchNumber: params.batchNumber || params.batch?.batchNumber || 'N/A',
        movementType: params.movementType,
        previousQty: params.previousQty,
        quantityDelta: params.quantityDelta,
        newQty: params.newQty,
        itemPreviousQty: params.itemPreviousQty ?? null,
        itemNewQty: params.itemNewQty ?? null,
        reason: params.reason.trim(),
        actorId: resolvedActor.actorId,
        actorName: resolvedActor.actorName,
        actorRole: resolvedActor.actorRole,
        referenceId: params.referenceId ?? null,
        referenceType: params.referenceType ?? null,
        metadata: params.metadata ?? undefined,
      },
    });
  }

  async getItems(clinicId: string) {
    const items = await this.prisma.inventoryItem.findMany({
      where: { clinicId },
      include: {
        batches: {
          orderBy: { expiryDate: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });

    return items.map((i) => {
      const computedTotal = i.batches.reduce((sum, b) => sum + b.quantity, 0);
      return {
        id: i.id,
        sku: i.sku,
        name: i.name,
        category: i.category,
        unit: i.unit,
        totalStock: computedTotal,
        stockMismatch: computedTotal !== i.totalStock,
        reorderLevel: i.reorderLevel,
        costPerUnit: i.costPerUnit,
        activeBatches: i.batches.map((b) => ({
          batchNumber: b.batchNumber,
          expiryDate: b.expiryDate,
          quantity: b.quantity,
          location: b.location,
        })),
      };
    });
  }

  async createItem(clinicId: string, dto: CreateItemDto, actor?: MovementActor) {
    if (dto.totalStock) throw new BadRequestException('Opening stock must be received through an inventory batch.');
    const normalizedSku = normalizeInventorySku(dto.sku);
    if (!normalizedSku) {
      throw new BadRequestException('SKU is required and cannot be blank.');
    }
    const cleanName = dto.name?.trim();
    const cleanCategory = dto.category?.trim();
    const cleanUnit = dto.unit?.trim();
    if (!cleanName || !cleanCategory || !cleanUnit) {
      throw new BadRequestException('Item name, category, and unit are required.');
    }

    return this.prisma.$transaction(async (tx) => {
      const existingBySku = await tx.inventoryItem.findFirst({
        where: {
          clinicId,
          OR: [
            { sku: normalizedSku },
            { sku: { equals: normalizedSku, mode: 'insensitive' } },
          ],
        },
        select: { id: true, sku: true, name: true },
      });
      if (existingBySku) {
        throw new ConflictException(
          `An inventory item with SKU "${normalizedSku}" already exists in this clinic.`,
        );
      }

      const openingBatch = dto.initialBatch
        ? {
            clinicId,
            batchNumber: dto.initialBatch.batchNumber,
            expiryDate: dto.initialBatch.expiryDate,
            quantity: dto.initialBatch.quantity,
            location: dto.initialBatch.location || 'Central Storage',
          }
        : undefined;

      let created;
      try {
        created = await tx.inventoryItem.create({
          data: {
            clinicId,
            sku: normalizedSku,
            name: cleanName,
            category: cleanCategory,
            unit: cleanUnit,
            totalStock: openingBatch?.quantity ?? 0,
            ...(openingBatch ? { batches: { create: openingBatch } } : {}),
            reorderLevel: dto.reorderLevel ?? 10,
            costPerUnit: dto.costPerUnit ?? 0,
          },
          include: { batches: true },
        });
      } catch (err: any) {
        if (err?.code === 'P2002') {
          throw new ConflictException(
            `An inventory item with SKU "${normalizedSku}" already exists in this clinic.`,
          );
        }
        throw err;
      }

      if (openingBatch && openingBatch.quantity > 0) {
        const createdBatch = created.batches?.[0];
        await this.recordMovement(tx, {
          clinicId,
          item: created,
          batch: createdBatch,
          batchNumber: openingBatch.batchNumber,
          movementType: InventoryMovementType.OPENING,
          previousQty: 0,
          quantityDelta: openingBatch.quantity,
          newQty: openingBatch.quantity,
          itemPreviousQty: 0,
          itemNewQty: created.totalStock ?? openingBatch.quantity,
          reason:
            dto.reason?.trim() ||
            dto.initialBatch?.reason?.trim() ||
            'Opening stock received',
          actor,
          referenceId: createdBatch?.id ?? created.id,
          referenceType: 'ITEM_CREATE',
          metadata: {
            expiryDate: openingBatch.expiryDate,
            location: openingBatch.location,
          },
        });
      }

      return created;
    });
  }

  private itemLookupWhere(clinicId: string, identifier: string) {
    const trimmed = typeof identifier === 'string' ? identifier.trim() : '';
    const normalizedSku = normalizeInventorySku(trimmed);
    const orClauses: Array<Record<string, unknown>> = [{ id: trimmed }];
    if (normalizedSku) {
      orClauses.push({ sku: normalizedSku });
    } else if (trimmed) {
      orClauses.push({ sku: trimmed });
    }
    return {
      clinicId,
      OR: orClauses,
    };
  }

  async updateItem(
    clinicId: string,
    id: string,
    dto: { name?: string; category?: string; unit?: string; reorderLevel?: number; costPerUnit?: number },
  ) {
    const existing = await this.prisma.inventoryItem.findFirst({
      where: this.itemLookupWhere(clinicId, id),
    });
    if (!existing) {
      throw new NotFoundException('Inventory item not found');
    }

    return this.prisma.inventoryItem.update({
      where: { id: existing.id },
      data: {
        ...(dto.name ? { name: dto.name.trim() } : {}),
        ...(dto.category ? { category: dto.category.trim() } : {}),
        ...(dto.unit ? { unit: dto.unit.trim() } : {}),
        ...(dto.reorderLevel !== undefined ? { reorderLevel: Number(dto.reorderLevel) } : {}),
        ...(dto.costPerUnit !== undefined ? { costPerUnit: Number(dto.costPerUnit) } : {}),
      },
    });
  }

  async deleteItem(clinicId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockInventoryItems(tx, clinicId, [id]);

    const existing = await tx.inventoryItem.findFirst({
      where: this.itemLookupWhere(clinicId, id),
    });
    if (!existing) {
      return { success: true, message: 'Item already removed' };
    }

    if (existing.totalStock > 0 || await tx.inventoryBatch.count({ where: { itemId: existing.id, clinicId, quantity: { gt: 0 } } })) throw new BadRequestException('Reconcile all remaining stock before deleting an item.');

    // Delete associated batches first within clinic boundary
    await tx.inventoryBatch.deleteMany({
      where: { itemId: existing.id, clinicId },
    });

    return tx.inventoryItem.delete({
      where: { id: existing.id },
    });

    }, { maxWait: 10000, timeout: 20000 });
  }

  async receiveBatch(clinicId: string, dto: AddBatchDto, actor?: MovementActor) {
    return this.prisma.$transaction(async (tx) => {
      await lockInventoryItems(tx, clinicId, [dto.itemId]);

    const item = await tx.inventoryItem.findFirst({
      where: this.itemLookupWhere(clinicId, dto.itemId),
    });
    if (!item) {
      throw new NotFoundException('Inventory item not found');
    }
    await this.assertStockConsistent(tx, clinicId, item);

    const existingBatch = await tx.inventoryBatch.findFirst({
      where: { clinicId, itemId: item.id, batchNumber: dto.batchNumber },
    });
    const previousBatchQty = existingBatch ? existingBatch.quantity : 0;
    const previousItemQty = item.totalStock;

    let batch;
    if (existingBatch) {
      batch = await tx.inventoryBatch.update({
        where: { id: existingBatch.id },
        data: {
          quantity: existingBatch.quantity + dto.quantity,
          expiryDate: dto.expiryDate,
          location: dto.location || existingBatch.location,
        },
      });
    } else {
      batch = await tx.inventoryBatch.create({
        data: {
          clinicId,
          itemId: item.id,
          batchNumber: dto.batchNumber,
          expiryDate: dto.expiryDate,
          quantity: dto.quantity,
          location: dto.location || 'Central Storage',
        },
      });
    }

    const updatedItem = await this.synchronizeTotal(tx, clinicId, item.id);
    const newItemQty = updatedItem?.totalStock ?? previousItemQty + dto.quantity;

    await this.recordMovement(tx, {
      clinicId,
      item: updatedItem || item,
      batch,
      batchNumber: batch.batchNumber,
      movementType: InventoryMovementType.RECEIPT,
      previousQty: previousBatchQty,
      quantityDelta: dto.quantity,
      newQty: batch.quantity,
      itemPreviousQty: previousItemQty,
      itemNewQty: newItemQty,
      reason:
        dto.reason?.trim() ||
        (existingBatch ? 'Additional stock received into batch' : 'New batch stock received'),
      actor,
      referenceId: batch.id,
      referenceType: 'BATCH_RECEIPT',
      metadata: {
        expiryDate: batch.expiryDate,
        location: batch.location,
        isExistingBatch: Boolean(existingBatch),
      },
    });

    return { item: updatedItem, batch };

    }, { maxWait: 10000, timeout: 20000 });
  }

  async updateBatch(
    clinicId: string,
    dto: UpdateBatchDto,
    actor?: MovementActor,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await lockInventoryItems(tx, clinicId, [dto.itemId]);

    const item = await tx.inventoryItem.findFirst({
      where: this.itemLookupWhere(clinicId, dto.itemId),
    });
    if (!item) {
      throw new NotFoundException('Inventory item not found');
    }
    await this.assertStockConsistent(tx, clinicId, item);

    const batch = await tx.inventoryBatch.findFirst({
      where: { clinicId, itemId: item.id, batchNumber: dto.batchNumber },
    });
    if (!batch) {
      throw new NotFoundException('Batch not found');
    }

    const nextBatchNumber = dto.newBatchNumber
      ? dto.newBatchNumber.trim().toUpperCase()
      : undefined;
    if (nextBatchNumber && nextBatchNumber !== batch.batchNumber) {
      const duplicateLot = await tx.inventoryBatch.findFirst({
        where: { clinicId, itemId: item.id, batchNumber: nextBatchNumber },
      });
      if (duplicateLot) {
        throw new BadRequestException(`Batch "${nextBatchNumber}" already exists for this item.`);
      }
    }

    const previousBatchQty = batch.quantity;
    const previousItemQty = item.totalStock;
    const updatedBatch = await tx.inventoryBatch.update({
      where: { id: batch.id },
      data: {
        ...(nextBatchNumber ? { batchNumber: nextBatchNumber } : {}),
        ...(dto.expiryDate ? { expiryDate: dto.expiryDate } : {}),
        ...(dto.quantity !== undefined ? { quantity: dto.quantity } : {}),
      },
    });

    const allBatches = await tx.inventoryBatch.findMany({
      where: { clinicId, itemId: item.id },
    });
    const totalStock = allBatches.reduce((s, b) => s + b.quantity, 0);
    const updatedItem = await tx.inventoryItem.update({
      where: { id: item.id },
      data: { totalStock },
    });

    const quantityDelta = updatedBatch.quantity - previousBatchQty;
    const changedFields: string[] = [];
    if (nextBatchNumber && nextBatchNumber !== batch.batchNumber) {
      changedFields.push(`lot ${batch.batchNumber} -> ${updatedBatch.batchNumber}`);
    }
    if (dto.expiryDate && dto.expiryDate !== batch.expiryDate) {
      changedFields.push(`expiry ${batch.expiryDate} -> ${updatedBatch.expiryDate}`);
    }
    if (quantityDelta !== 0) {
      changedFields.push(`qty ${previousBatchQty} -> ${updatedBatch.quantity}`);
    }

    await this.recordMovement(tx, {
      clinicId,
      item: updatedItem || item,
      batch: updatedBatch,
      batchNumber: updatedBatch.batchNumber,
      movementType: InventoryMovementType.BATCH_EDIT,
      previousQty: previousBatchQty,
      quantityDelta,
      newQty: updatedBatch.quantity,
      itemPreviousQty: previousItemQty,
      itemNewQty: updatedItem?.totalStock ?? totalStock,
      reason:
        dto.reason?.trim() ||
        (changedFields.length > 0
          ? `Batch updated (${changedFields.join(', ')})`
          : 'Batch details updated'),
      actor,
      referenceId: updatedBatch.id,
      referenceType: 'BATCH_EDIT',
      metadata: {
        previousBatchNumber: batch.batchNumber,
        newBatchNumber: updatedBatch.batchNumber,
        previousExpiryDate: batch.expiryDate,
        newExpiryDate: updatedBatch.expiryDate,
      },
    });

    return { item: updatedItem, batch: updatedBatch };

    }, { maxWait: 10000, timeout: 20000 });
  }

  async adjustStock(clinicId: string, dto: AdjustStockDto, actor?: MovementActor) {
    return this.prisma.$transaction(async (tx) => {
      await lockInventoryItems(tx, clinicId, [dto.itemId]);

    const item = await tx.inventoryItem.findFirst({
      where: this.itemLookupWhere(clinicId, dto.itemId),
    });
    if (!item) {
      throw new NotFoundException('Inventory item not found');
    }
    await this.assertStockConsistent(tx, clinicId, item);

    const batch = await tx.inventoryBatch.findFirst({
      where: { clinicId, itemId: item.id, batchNumber: dto.batchNumber },
    });
    if (!batch) {
      throw new NotFoundException('Batch not found');
    }

    if (dto.adjustmentAmount === 0) {
      throw new BadRequestException('Adjustment amount must be non-zero.');
    }

    const previousBatchQty = batch.quantity;
    const previousItemQty = item.totalStock;
    const newBatchQty = previousBatchQty + dto.adjustmentAmount;
    if (newBatchQty < 0) throw new BadRequestException('Insufficient batch stock.');

    const updatedBatch = await tx.inventoryBatch.update({
      where: { id: batch.id },
      data: { quantity: newBatchQty },
    });

    const updatedItem = await this.synchronizeTotal(tx, clinicId, item.id);
    const newItemQty = updatedItem?.totalStock ?? previousItemQty + dto.adjustmentAmount;

    await this.recordMovement(tx, {
      clinicId,
      item: updatedItem || item,
      batch: updatedBatch,
      batchNumber: updatedBatch.batchNumber,
      movementType: InventoryMovementType.ADJUSTMENT,
      previousQty: previousBatchQty,
      quantityDelta: dto.adjustmentAmount,
      newQty: updatedBatch.quantity,
      itemPreviousQty: previousItemQty,
      itemNewQty: newItemQty,
      reason: dto.reason?.trim() || 'Manual stock adjustment',
      actor,
      referenceId: updatedBatch.id,
      referenceType: 'MANUAL_ADJUSTMENT',
    });

    return { item: updatedItem, batch: updatedBatch };

    }, { maxWait: 10000, timeout: 20000 });
  }

  async getStockMovements(
    clinicId: string,
    query?: { movementType?: string; itemId?: string; search?: string },
  ) {
    const where: any = { clinicId };
    if (query?.movementType && query.movementType !== 'ALL') {
      if (
        !['OPENING', 'RECEIPT', 'ADJUSTMENT', 'BATCH_EDIT', 'DEDUCTION'].includes(
          query.movementType,
        )
      ) {
        throw new BadRequestException('Invalid inventory movement type filter.');
      }
      where.movementType = query.movementType;
    }
    if (query?.itemId?.trim()) {
      where.itemId = query.itemId.trim();
    }
    if (query?.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { itemName: { contains: term, mode: 'insensitive' } },
        { itemSku: { contains: term, mode: 'insensitive' } },
        { batchNumber: { contains: term, mode: 'insensitive' } },
        { reason: { contains: term, mode: 'insensitive' } },
        { actorName: { contains: term, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.inventoryMovement.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 250,
    });

    return rows.map((row) => ({
      id: row.id,
      clinicId: row.clinicId,
      itemId: row.itemId,
      itemSku: row.itemSku,
      itemName: row.itemName,
      unit: row.unit,
      batchId: row.batchId,
      batchNumber: row.batchNumber,
      movementType: row.movementType,
      previousQty: row.previousQty,
      quantityDelta: row.quantityDelta,
      newQty: row.newQty,
      itemPreviousQty: row.itemPreviousQty,
      itemNewQty: row.itemNewQty,
      reason: row.reason,
      actorId: row.actorId,
      actorName: row.actorName,
      actorRole: row.actorRole,
      referenceId: row.referenceId,
      referenceType: row.referenceType,
      metadata: row.metadata ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async getAudits(clinicId: string) {
    const audits = await this.prisma.inventoryAudit.findMany({
      where: { clinicId },
      orderBy: { timestamp: 'desc' },
      take: 100,
    });

    return audits.map((a) => ({
      id: a.id,
      treatmentId: a.treatmentId,
      appointmentId: a.appointmentId,
      patientId: a.patientId,
      patientName: a.patientName,
      doctorId: a.doctorId,
      doctorName: a.doctorName,
      procedureName: a.procedureName,
      procedureId: a.procedureId,
      modeUsed: a.modeUsed,
      timestamp: a.timestamp.toISOString(),
      materials: a.materials as any,
      batchDeductions: this.extractAuditBatchDeductions(a.materials),
      confirmedBy: a.confirmedBy,
    }));
  }

  async confirmDeduction(clinicId: string, dto: ConfirmDeductionDto, actor: AuthenticatedUser) {
    if (!actor || actor.clinicId !== clinicId) throw new ForbiddenException('Authenticated inventory actor is required.');
    const recorded = { patientName: 'Not linked', doctorId: undefined as string | undefined, doctorName: 'Unassigned', confirmedBy: actor.id };
    if (dto.patientId) {
      const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, clinicId } });
      if (!patient) throw new NotFoundException('Patient not found in this clinic.');
      recorded.patientName = patient.firstName + ' ' + patient.lastName;
    }
    const doctorId = dto.doctorId || (isVerifiedPractitioner(actor) ? actor.id : undefined);
    if (doctorId) {
      const doctor = await this.prisma.user.findFirst({ where: { id: doctorId, clinicId, ...practitionerWhere } });
      if (!doctor) throw new NotFoundException('Doctor not found in this clinic.');
      recorded.doctorId = doctor.id; recorded.doctorName = doctor.fullName;
    }
    if (dto.appointmentId && !await this.prisma.appointment.findFirst({ where: { id: dto.appointmentId, clinicId, ...(dto.patientId ? { patientId: dto.patientId } : {}) } })) throw new NotFoundException('Appointment not found in this clinic.');
    if (dto.treatmentId && !await this.prisma.treatmentPlan.findFirst({ where: { id: dto.treatmentId, clinicId, ...(dto.patientId ? { patientId: dto.patientId } : {}) } })) throw new NotFoundException('Treatment plan not found in this clinic.');

    const clientKey = dto.operationId || dto.deductionId;
    const opId = clientKey ? createHash('sha256').update(JSON.stringify([clinicId, actor.id, clientKey])).digest('hex') : undefined;

    if (opId) {
      const existingAudit = await this.prisma.inventoryAudit.findFirst({
        where: { clinicId, id: opId },
      });
      if (existingAudit) {
        return {
          ...existingAudit,
          batchDeductions: this.extractAuditBatchDeductions(existingAudit.materials),
          isDuplicate: true,
          message: `Deduction operation "${opId}" has already been processed (idempotent replay).`,
        };
      }
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockInventoryItems(tx, clinicId, dto.materials.map(mat => mat.itemId));
        if (opId) {
          const existingInTx = await tx.inventoryAudit.findFirst({
            where: { clinicId, id: opId },
          });
          if (existingInTx) {
            return {
              ...existingInTx,
              batchDeductions: this.extractAuditBatchDeductions(existingInTx.materials),
              isDuplicate: true,
              message: `Deduction operation "${opId}" has already been processed (idempotent replay).`,
            };
          }
        }

        const clinic = (tx as any).clinic?.findUnique
          ? await (tx as any).clinic.findUnique({
              where: { id: clinicId },
              select: { timezone: true },
            })
          : null;
        const clinicToday = localParts(new Date(), clinic?.timezone || 'Asia/Kolkata').date;
        const resolvedActor = this.resolveActor(actor, dto.confirmedBy || recorded.doctorName);

        const assertExpiredOverrideAuthorized = (batchNumber: string, itemName: string, expiryDate?: string | null) => {
          if (!dto.allowExpiredOverride) {
            throw new BadRequestException(
              `Batch "${batchNumber}" for "${itemName}" expired on ${expiryDate || 'an unknown date'} and cannot be deducted.`,
            );
          }
          if (!canPerform(actor, 'inventory.expiry.override')) {
            throw new ForbiddenException(
              'Only authorized pharmacists or clinic administrators can override expired stock deductions.',
            );
          }
          if (!dto.expiredOverrideReason?.trim()) {
            throw new BadRequestException(
              'An override reason is required when deducting an expired batch.',
            );
          }
        };

        const movementsToRecord: Array<{
          item: { id: string; sku?: string | null; name?: string | null; unit?: string | null };
          batch: { id: string; batchNumber: string; expiryDate: string };
          previousBatchQty: number;
          totalDeduct: number;
          newBatchQty: number;
          previousItemQty: number;
          newItemQty: number;
          confirmedQty: number;
          wastageQty: number;
          isExpiredOverride: boolean;
        }> = [];
        const recordedMaterials: Array<Record<string, any>> = [];

        for (const mat of dto.materials) {
          if (!Number.isSafeInteger(mat.confirmedQty) || mat.confirmedQty < 0 || !Number.isSafeInteger(mat.wastageQty ?? 0) || (mat.wastageQty ?? 0) < 0) throw new BadRequestException('Inventory quantities must be nonnegative integers.');
          const wastageQty = mat.wastageQty ?? 0;
          const totalDeduct = mat.confirmedQty + wastageQty;
          if (totalDeduct <= 0) {
            recordedMaterials.push({ ...mat, wastageQty, batchDeductions: [] });
            continue;
          }

          const item = await tx.inventoryItem.findFirst({
            where: this.itemLookupWhere(clinicId, mat.itemId),
          });
          if (!item) throw new NotFoundException('Inventory item not found.');
          await this.assertStockConsistent(tx, clinicId, item);

          const requestedBatch = await tx.inventoryBatch.findFirst({
            where: { clinicId, itemId: item.id, batchNumber: mat.batchNumber },
          });
          if (!requestedBatch) throw new NotFoundException('Inventory batch not found.');

          const requestedExpired = this.isBatchExpired(requestedBatch.expiryDate, clinicToday);
          if (requestedExpired) {
            assertExpiredOverrideAuthorized(requestedBatch.batchNumber, item.name, requestedBatch.expiryDate);
          }

          const plannedBatches: Array<{
            batch: { id: string; batchNumber: string; expiryDate: string; quantity: number };
            deductQty: number;
            isExpiredOverride: boolean;
          }> = [];

          let remainingToDeduct = totalDeduct;
          if (requestedBatch.quantity > 0) {
            const takeFromRequested = Math.min(requestedBatch.quantity, remainingToDeduct);
            plannedBatches.push({
              batch: requestedBatch,
              deductQty: takeFromRequested,
              isExpiredOverride: requestedExpired,
            });
            remainingToDeduct -= takeFromRequested;
          }

          if (remainingToDeduct > 0) {
            const otherBatchesRaw = await tx.inventoryBatch.findMany({
              where: {
                clinicId,
                itemId: item.id,
                id: { not: requestedBatch.id },
                quantity: { gt: 0 },
              },
              orderBy: [{ expiryDate: 'asc' }, { batchNumber: 'asc' }],
            });
            const otherCandidates = (otherBatchesRaw || []).filter(
              (b: any) =>
                b &&
                typeof b.id === 'string' &&
                b.id !== requestedBatch.id &&
                typeof b.batchNumber === 'string' &&
                b.quantity > 0,
            );

            const unexpiredOthers = otherCandidates
              .filter((b: any) => !this.isBatchExpired(b.expiryDate, clinicToday))
              .sort((a: any, b: any) => this.compareBatchesFefo(a, b));
            const expiredOthers = otherCandidates
              .filter((b: any) => this.isBatchExpired(b.expiryDate, clinicToday))
              .sort((a: any, b: any) => this.compareBatchesFefo(a, b));

            for (const candidate of unexpiredOthers) {
              if (remainingToDeduct <= 0) break;
              const takeQty = Math.min(candidate.quantity, remainingToDeduct);
              plannedBatches.push({
                batch: candidate,
                deductQty: takeQty,
                isExpiredOverride: false,
              });
              remainingToDeduct -= takeQty;
            }

            if (remainingToDeduct > 0 && expiredOthers.length > 0) {
              if (!dto.allowExpiredOverride) {
                const usableAvailable = totalDeduct - remainingToDeduct;
                const expiredAvailable = expiredOthers.reduce((sum: number, b: any) => sum + b.quantity, 0);
                throw new BadRequestException(
                  `Insufficient non-expired stock for "${item.name}". Requested ${totalDeduct}, available usable stock is ${usableAvailable} (${expiredAvailable} expired unit(s) excluded).`,
                );
              }
              assertExpiredOverrideAuthorized(expiredOthers[0].batchNumber, item.name, expiredOthers[0].expiryDate);
              for (const candidate of expiredOthers) {
                if (remainingToDeduct <= 0) break;
                const takeQty = Math.min(candidate.quantity, remainingToDeduct);
                plannedBatches.push({
                  batch: candidate,
                  deductQty: takeQty,
                  isExpiredOverride: true,
                });
                remainingToDeduct -= takeQty;
              }
            }

            if (remainingToDeduct > 0) {
              throw new BadRequestException(
                `Insufficient batch stock for "${item.name}". Requested ${totalDeduct}, available ${totalDeduct - remainingToDeduct}.`,
              );
            }
          }

          let runningItemQty = item.totalStock;
          let remainingConfirmed = mat.confirmedQty;
          let remainingWastage = wastageQty;
          const itemBatchDeductions: Array<Record<string, any>> = [];
          const pendingMovementsForItem: Array<{
            batch: { id: string; batchNumber: string; expiryDate: string };
            previousBatchQty: number;
            totalDeduct: number;
            newBatchQty: number;
            previousItemQty: number;
            newItemQty: number;
            confirmedQty: number;
            wastageQty: number;
            isExpiredOverride: boolean;
          }> = [];

          for (const plan of plannedBatches) {
            const previousBatchQty = plan.batch.quantity;
            const newBatchQty = previousBatchQty - plan.deductQty;
            const previousItemQty = runningItemQty;
            const newItemQty = previousItemQty - plan.deductQty;
            runningItemQty = newItemQty;

            const confirmedFromBatch = Math.min(remainingConfirmed, plan.deductQty);
            remainingConfirmed -= confirmedFromBatch;
            const wastageFromBatch = Math.min(remainingWastage, plan.deductQty - confirmedFromBatch);
            remainingWastage -= wastageFromBatch;

            await tx.inventoryBatch.update({
              where: { id: plan.batch.id },
              data: { quantity: newBatchQty },
            });

            pendingMovementsForItem.push({
              batch: plan.batch,
              previousBatchQty,
              totalDeduct: plan.deductQty,
              newBatchQty,
              previousItemQty,
              newItemQty,
              confirmedQty: confirmedFromBatch,
              wastageQty: wastageFromBatch,
              isExpiredOverride: plan.isExpiredOverride,
            });

            itemBatchDeductions.push({
              batchId: plan.batch.id,
              batchNumber: plan.batch.batchNumber,
              expiryDate: plan.batch.expiryDate,
              deductedQty: plan.deductQty,
              confirmedQty: confirmedFromBatch,
              wastageQty: wastageFromBatch,
              previousBatchQty,
              newBatchQty,
              ...(plan.isExpiredOverride
                ? {
                    expiredBatchOverride: true,
                    batchExpiryDate: plan.batch.expiryDate,
                    expiredOverrideReason: dto.expiredOverrideReason!.trim(),
                    expiredOverrideBy: resolvedActor.actorName,
                  }
                : {}),
            });
          }

          const updatedItem = await this.synchronizeTotal(tx, clinicId, item.id);
          const resolvedItem = updatedItem || item;
          for (const mov of pendingMovementsForItem) {
            movementsToRecord.push({
              item: resolvedItem,
              ...mov,
            });
          }

          const firstOverride = itemBatchDeductions.find((d) => d.expiredBatchOverride);
          recordedMaterials.push({
            ...mat,
            wastageQty,
            batchDeductions: itemBatchDeductions,
            ...(firstOverride
              ? {
                  expiredBatchOverride: true,
                  batchExpiryDate: firstOverride.batchExpiryDate,
                  expiredOverrideReason: dto.expiredOverrideReason!.trim(),
                  expiredOverrideBy: resolvedActor.actorName,
                }
              : {}),
          });
        }

        const audit = await tx.inventoryAudit.create({
          data: {
            id: opId || undefined,
            clinicId,
            treatmentId: dto.treatmentId,
            appointmentId: dto.appointmentId,
            patientId: dto.patientId,
            patientName: recorded.patientName,
            doctorId: recorded.doctorId,
            doctorName: recorded.doctorName,
            procedureId: dto.procedureId,
            procedureName: dto.procedureName,
            modeUsed: dto.modeUsed || 'standard',
            materials: recordedMaterials as any,
            confirmedBy: recorded.confirmedBy,
          },
        });

        for (const entry of movementsToRecord) {
          const overrideReason = entry.isExpiredOverride
            ? dto.expiredOverrideReason!.trim()
            : undefined;
          const movementReason = entry.isExpiredOverride
            ? dto.notes?.trim()
              ? `${dto.notes.trim()} — Expired batch override (${entry.batch.expiryDate}): ${overrideReason}`
              : `Expired batch override (${entry.batch.expiryDate}): ${overrideReason}`
            : dto.notes?.trim() || `Treatment consumption: ${dto.procedureName}`;

          await this.recordMovement(tx, {
            clinicId,
            item: entry.item,
            batch: entry.batch,
            batchNumber: entry.batch.batchNumber,
            movementType: InventoryMovementType.DEDUCTION,
            previousQty: entry.previousBatchQty,
            quantityDelta: -entry.totalDeduct,
            newQty: entry.newBatchQty,
            itemPreviousQty: entry.previousItemQty,
            itemNewQty: entry.newItemQty,
            reason: movementReason,
            actor,
            fallbackActorName: dto.confirmedBy || recorded.doctorName,
            referenceId: audit.id,
            referenceType: 'DEDUCTION',
            metadata: {
              treatmentId: dto.treatmentId ?? null,
              appointmentId: dto.appointmentId ?? null,
              patientId: dto.patientId ?? null,
              patientName: recorded.patientName,
              doctorId: recorded.doctorId ?? null,
              doctorName: recorded.doctorName,
              procedureId: dto.procedureId ?? null,
              procedureName: dto.procedureName,
              modeUsed: dto.modeUsed || 'standard',
              confirmedQty: entry.confirmedQty,
              wastageQty: entry.wastageQty,
              ...(entry.isExpiredOverride
                ? {
                    expiredBatchOverride: true,
                    batchExpiryDate: entry.batch.expiryDate,
                    expiredOverrideReason: overrideReason,
                    expiredOverrideById: actor.id,
                    expiredOverrideByName: resolvedActor.actorName,
                    expiredOverrideByRole: actor.role,
                  }
                : {}),
            },
          });
        }

        const batchDeductions = movementsToRecord.map((entry) => ({
          itemId: entry.item.id,
          itemSku: entry.item.sku || entry.item.id,
          itemName: entry.item.name || 'Inventory Item',
          unit: entry.item.unit || 'units',
          batchId: entry.batch.id,
          batchNumber: entry.batch.batchNumber,
          expiryDate: entry.batch.expiryDate,
          deductedQty: entry.totalDeduct,
          confirmedQty: entry.confirmedQty,
          wastageQty: entry.wastageQty,
          previousBatchQty: entry.previousBatchQty,
          newBatchQty: entry.newBatchQty,
          expiredBatchOverride: entry.isExpiredOverride,
        }));

        return {
          ...audit,
          batchDeductions,
        };
      });
    } catch (err: any) {
      if (err?.code === 'P2002' && opId) {
        const existing = await this.prisma.inventoryAudit.findFirst({
          where: { clinicId, id: opId },
        });
        if (existing) {
          return {
            ...existing,
            batchDeductions: this.extractAuditBatchDeductions(existing.materials),
            isDuplicate: true,
            message: `Deduction operation "${opId}" has already been processed (idempotent replay).`,
          };
        }
      }
      throw err;
    }
  }
}
