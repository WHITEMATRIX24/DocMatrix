import { Test, TestingModule } from '@nestjs/testing';
import { InventoryService } from './inventory.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConfirmDeductionDto } from './dto/confirm-deduction.dto.js';

describe('InventoryService — Idempotency & Deduction Protection', () => {
  let service: InventoryService;
  let prisma: any;

  const mockClinicId = 'clinic-alpha';
  const actor: any = { id: 'staff-a', clinicId: mockClinicId, role: 'ORGANIZATION_ADMIN', isPlatformAdmin: false };

  beforeEach(async () => {
    prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked-item' }]),
      user: { findFirst: vi.fn().mockResolvedValue({ id: 'doc-1', fullName: 'Dr. Nair' }) },
      patient: { findFirst: vi.fn().mockResolvedValue({ firstName: 'Synthetic', lastName: 'Patient' }) },
      treatmentPlan: { findFirst: vi.fn().mockResolvedValue({ id: 'trt-101' }) },
      appointment: { findFirst: vi.fn().mockResolvedValue({ id: 'appt-101' }) },
      inventoryItem: {
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      inventoryBatch: {
        findMany: vi.fn().mockResolvedValueOnce([{ quantity: 10 }]).mockResolvedValue([{ quantity: 3 }, { quantity: 5 }]),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      inventoryAudit: {
        findFirst: vi.fn(),
        create: vi.fn(),
      },
      inventoryMovement: {
        create: vi.fn().mockResolvedValue({ id: 'mov-1' }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      $transaction: vi.fn(async (cb) => {
        return cb(prisma);
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<InventoryService>(InventoryService);
  });

  it('successfully deducts stock and records audit on first operation attempt', async () => {
    const dto: ConfirmDeductionDto = {
      operationId: 'op-deduct-001',
      treatmentId: 'trt-101',
      patientName: 'John Doe',
      doctorName: 'Dr. Smith',
      procedureName: 'Composite Filling',
      confirmedBy: 'Dr. Smith',
      materials: [
        {
          itemId: 'mat-composite',
          name: 'Composite Resin',
          unit: 'syringes',
          confirmedQty: 2,
          wastageQty: 0,
          batchNumber: 'BATCH-A1',
        },
      ],
    };

    // First attempt: no existing audit found
    prisma.inventoryAudit.findFirst.mockResolvedValue(null);
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'mat-composite',
      clinicId: mockClinicId,
      totalStock: 10,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValue({
      id: 'batch-uuid-1',
      clinicId: mockClinicId,
      quantity: 5,
      batchNumber: 'BATCH-A1',
      expiryDate: '2030-01-01',
    });
    prisma.inventoryAudit.create.mockResolvedValue({
      id: 'op-deduct-001',
      clinicId: mockClinicId,
      treatmentId: 'trt-101',
      materials: dto.materials,
    });

    const result = await service.confirmDeduction(mockClinicId, dto, actor);

    // Assert stock was updated
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'mat-composite' },
      data: { totalStock: 8 }, // 10 - 2
    });
    expect(prisma.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch-uuid-1' },
      data: { quantity: 3 }, // 5 - 2
    });

    // Assert audit record was created with stable operationId
    expect(prisma.inventoryAudit.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: expect.stringMatching(/^[a-f0-9]{64}$/),
        clinicId: mockClinicId,
        treatmentId: 'trt-101',
      }),
    });
    expect(result.id).toBe('op-deduct-001');
    expect((result as any).isDuplicate).toBeUndefined();
  });

  it('rejects duplicate stock deduction and returns idempotent replay when operationId is repeated', async () => {
    const dto: ConfirmDeductionDto = {
      operationId: 'op-deduct-001',
      treatmentId: 'trt-101',
      patientName: 'John Doe',
      doctorName: 'Dr. Smith',
      procedureName: 'Composite Filling',
      confirmedBy: 'Dr. Smith',
      materials: [
        {
          itemId: 'mat-composite',
          name: 'Composite Resin',
          unit: 'syringes',
          confirmedQty: 2,
          wastageQty: 0,
          batchNumber: 'BATCH-A1',
        },
      ],
    };

    const existingAuditRecord = {
      id: 'op-deduct-001',
      clinicId: mockClinicId,
      treatmentId: 'trt-101',
      patientName: 'John Doe',
      doctorName: 'Dr. Smith',
      procedureName: 'Composite Filling',
      materials: dto.materials,
      confirmedBy: 'Dr. Smith',
      createdAt: new Date(),
    };

    // Pre-existing audit found for this operationId
    prisma.inventoryAudit.findFirst.mockResolvedValue(existingAuditRecord);

    const result = await service.confirmDeduction(mockClinicId, dto, actor);

    // Assert NO stock updates were triggered
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
    expect(prisma.inventoryBatch.update).not.toHaveBeenCalled();
    expect(prisma.inventoryAudit.create).not.toHaveBeenCalled();

    // Assert response indicates duplicate replay
    expect((result as any).isDuplicate).toBe(true);
    expect((result as any).message).toContain('idempotent replay');
    expect(result.id).toBe('op-deduct-001');
  });

  it('permits legitimate additional material consumption under a different operationId', async () => {
    prisma.inventoryBatch.findMany.mockReset().mockResolvedValueOnce([{ quantity: 4 }]).mockResolvedValue([{ quantity: 3 }]);
    const additionalDto: ConfirmDeductionDto = {
      operationId: 'op-deduct-002', // New operation ID
      treatmentId: 'trt-101',       // Same treatment
      patientName: 'John Doe',
      doctorName: 'Dr. Smith',
      procedureName: 'Composite Filling — Additional Suture',
      confirmedBy: 'Dr. Smith',
      materials: [
        {
          itemId: 'mat-suture',
          name: 'Silk Suture 3-0',
          unit: 'packs',
          confirmedQty: 1,
          wastageQty: 0,
          batchNumber: 'BATCH-S1',
        },
      ],
    };

    prisma.inventoryAudit.findFirst.mockResolvedValue(null);
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'mat-suture',
      clinicId: mockClinicId,
      totalStock: 4,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValue({
      id: 'batch-uuid-suture',
      clinicId: mockClinicId,
      quantity: 4,
      batchNumber: 'BATCH-S1',
      expiryDate: '2030-01-01',
    });
    prisma.inventoryAudit.create.mockResolvedValue({
      id: 'op-deduct-002',
      clinicId: mockClinicId,
      treatmentId: 'trt-101',
      materials: additionalDto.materials,
    });

    const result = await service.confirmDeduction(mockClinicId, additionalDto, actor);

    // Stock update for additional consumption is executed
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'mat-suture' },
      data: { totalStock: 3 },
    });
    expect(prisma.inventoryAudit.create).toHaveBeenCalled();
    expect(result.id).toBe('op-deduct-002');
    expect((result as any).isDuplicate).toBeUndefined();
  });

  it('rejects insufficient stock without committing a deduction', async () => {
    const dto: ConfirmDeductionDto = {
      operationId: 'op-deduct-003',
      treatmentId: 'trt-102',
      patientName: 'Jane Smith',
      doctorName: 'Dr. Smith',
      procedureName: 'Extraction',
      confirmedBy: 'Dr. Smith',
      materials: [
        {
          itemId: 'mat-gauze',
          name: 'Sterile Gauze',
          unit: 'packs',
          confirmedQty: 10, // Requesting 10 units
          wastageQty: 5,   // Total 15 units
          batchNumber: 'BATCH-G1',
        },
      ],
    };

    prisma.inventoryBatch.findMany.mockReset().mockResolvedValue([{ quantity: 3 }]);
    prisma.inventoryAudit.findFirst.mockResolvedValue(null);
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'mat-gauze',
      clinicId: mockClinicId,
      totalStock: 3, // Only 3 units available
    });
    prisma.inventoryBatch.findFirst.mockResolvedValue({
      id: 'batch-uuid-gauze',
      clinicId: mockClinicId,
      quantity: 3,
      batchNumber: 'BATCH-G1',
      expiryDate: '2030-01-01',
    });
    prisma.inventoryAudit.create.mockResolvedValue({
      id: 'op-deduct-003',
      clinicId: mockClinicId,
    });

    await expect(service.confirmDeduction(mockClinicId, dto, actor)).rejects.toThrow(/Insufficient/);

    // Stock must be clamped to 0, not -12
    expect(prisma.inventoryAudit.create).not.toHaveBeenCalled();
    expect(prisma.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('records permanent movement history for opening stock, batch receipt, batch edit, manual adjustment, and deduction', async () => {
    const richActor: any = {
      id: 'pharm-1',
      clinicId: mockClinicId,
      fullName: 'Priya Pharmacist',
      role: 'PHARMACIST',
      isPlatformAdmin: false,
    };

    prisma.inventoryItem.create.mockResolvedValueOnce({
      id: 'item-1',
      clinicId: mockClinicId,
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 20,
      batches: [{ id: 'batch-1', batchNumber: 'LOT-01', expiryDate: '2029-01-01', quantity: 20, location: 'Cold Storage' }],
    });
    await service.createItem(
      mockClinicId,
      {
        sku: 'AMX-500',
        name: 'Amoxicillin 500mg',
        category: 'Pharmacy',
        unit: 'boxes',
        reason: 'Opening vendor invoice INV-101',
        initialBatch: { batchNumber: 'LOT-01', expiryDate: '2029-01-01', quantity: 20, location: 'Cold Storage' },
      },
      richActor,
    );
    expect(prisma.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clinicId: mockClinicId,
        itemId: 'item-1',
        movementType: 'OPENING',
        previousQty: 0,
        quantityDelta: 20,
        newQty: 20,
        batchNumber: 'LOT-01',
        reason: 'Opening vendor invoice INV-101',
        actorId: 'pharm-1',
        actorName: 'Priya Pharmacist',
      }),
    });

    // Receipt into new batch (+50 boxes)
    prisma.inventoryBatch.findMany.mockReset().mockResolvedValueOnce([{ quantity: 20 }]).mockResolvedValueOnce([{ quantity: 20 }, { quantity: 50 }]);
    prisma.inventoryItem.findFirst.mockResolvedValueOnce({
      id: 'item-1',
      clinicId: mockClinicId,
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 20,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValueOnce(null);
    prisma.inventoryBatch.create.mockResolvedValueOnce({
      id: 'batch-2',
      clinicId: mockClinicId,
      itemId: 'item-1',
      batchNumber: 'LOT-02',
      expiryDate: '2029-06-01',
      quantity: 50,
      location: 'Shelf B-1',
    });
    prisma.inventoryItem.update.mockResolvedValueOnce({
      id: 'item-1',
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 70,
    });
    await service.receiveBatch(
      mockClinicId,
      {
        itemId: 'item-1',
        batchNumber: 'LOT-02',
        expiryDate: '2029-06-01',
        quantity: 50,
        reason: 'PO #442 supplier delivery',
      },
      richActor,
    );
    expect(prisma.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        movementType: 'RECEIPT',
        previousQty: 0,
        quantityDelta: 50,
        newQty: 50,
        itemPreviousQty: 20,
        itemNewQty: 70,
        batchNumber: 'LOT-02',
        reason: 'PO #442 supplier delivery',
        actorName: 'Priya Pharmacist',
      }),
    });

    // Manual adjustment (+10 boxes)
    prisma.inventoryBatch.findMany.mockReset().mockResolvedValueOnce([{ quantity: 20 }, { quantity: 50 }]).mockResolvedValueOnce([{ quantity: 20 }, { quantity: 60 }]);
    prisma.inventoryItem.findFirst.mockResolvedValueOnce({
      id: 'item-1',
      clinicId: mockClinicId,
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 70,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValueOnce({
      id: 'batch-2',
      clinicId: mockClinicId,
      itemId: 'item-1',
      batchNumber: 'LOT-02',
      quantity: 50,
    });
    prisma.inventoryBatch.update.mockResolvedValueOnce({
      id: 'batch-2',
      batchNumber: 'LOT-02',
      quantity: 60,
    });
    prisma.inventoryItem.update.mockResolvedValueOnce({
      id: 'item-1',
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 80,
    });
    await service.adjustStock(
      mockClinicId,
      {
        itemId: 'item-1',
        batchNumber: 'LOT-02',
        adjustmentAmount: 10,
        reason: 'Cycle count physical recount surplus',
      },
      richActor,
    );
    expect(prisma.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        movementType: 'ADJUSTMENT',
        previousQty: 50,
        quantityDelta: 10,
        newQty: 60,
        itemPreviousQty: 70,
        itemNewQty: 80,
        batchNumber: 'LOT-02',
        reason: 'Cycle count physical recount surplus',
      }),
    });

    // Batch edit (qty & expiry updated)
    prisma.inventoryBatch.findMany.mockReset().mockResolvedValueOnce([{ quantity: 20 }, { quantity: 60 }]).mockResolvedValueOnce([{ quantity: 20 }, { quantity: 55 }]);
    prisma.inventoryItem.findFirst.mockResolvedValueOnce({
      id: 'item-1',
      clinicId: mockClinicId,
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 80,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValueOnce({
      id: 'batch-2',
      clinicId: mockClinicId,
      itemId: 'item-1',
      batchNumber: 'LOT-02',
      expiryDate: '2029-06-01',
      quantity: 60,
    });
    prisma.inventoryBatch.update.mockResolvedValueOnce({
      id: 'batch-2',
      batchNumber: 'LOT-02',
      expiryDate: '2029-08-01',
      quantity: 55,
    });
    prisma.inventoryItem.update.mockResolvedValueOnce({
      id: 'item-1',
      sku: 'AMX-500',
      name: 'Amoxicillin 500mg',
      unit: 'boxes',
      totalStock: 75,
    });
    await service.updateBatch(
      mockClinicId,
      {
        itemId: 'item-1',
        batchNumber: 'LOT-02',
        expiryDate: '2029-08-01',
        quantity: 55,
        reason: 'Correction after supplier packing slip review',
      },
      richActor,
    );
    expect(prisma.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        movementType: 'BATCH_EDIT',
        previousQty: 60,
        quantityDelta: -5,
        newQty: 55,
        itemPreviousQty: 80,
        itemNewQty: 75,
      batchNumber: 'LOT-02',
        reason: 'Correction after supplier packing slip review',
      }),
    });
  });

  it('blocks deducting expired batches, rejects unauthorized overrides, and records reason on authorized override', async () => {
    const doctorActor: any = {
      id: 'doc-1',
      clinicId: mockClinicId,
      fullName: 'Dr. Nair',
      role: 'DOCTOR',
      isPlatformAdmin: false,
    };
    const pharmacistActor: any = {
      id: 'pharm-1',
      clinicId: mockClinicId,
      fullName: 'Priya Pharmacist',
      role: 'PHARMACIST',
      isPlatformAdmin: false,
    };
    const expiredDto: ConfirmDeductionDto = {
      operationId: 'op-exp-001',
      patientName: 'John Doe',
      doctorName: 'Dr. Nair',
      procedureName: 'Extraction',
      confirmedBy: 'Dr. Nair',
      materials: [
        {
          itemId: 'mat-anesthetic',
          name: 'Local Anesthetic',
          unit: 'cartridges',
          confirmedQty: 2,
          wastageQty: 0,
          batchNumber: 'LOT-EXP-01',
        },
      ],
    };

    prisma.inventoryAudit.findFirst.mockResolvedValue(null);
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'mat-anesthetic',
      clinicId: mockClinicId,
      sku: 'ANE-01',
      name: 'Local Anesthetic',
      unit: 'cartridges',
      totalStock: 10,
    });
    prisma.inventoryBatch.findMany.mockReset().mockResolvedValue([{ quantity: 10 }]);
    prisma.inventoryBatch.findFirst.mockResolvedValue({
      id: 'batch-exp-1',
      clinicId: mockClinicId,
      quantity: 10,
      batchNumber: 'LOT-EXP-01',
      expiryDate: '2020-01-15',
    });

    await expect(
      service.confirmDeduction(mockClinicId, expiredDto, doctorActor),
    ).rejects.toThrow(/expired on 2020-01-15/i);
    expect(prisma.inventoryBatch.update).not.toHaveBeenCalled();

    prisma.inventoryBatch.findMany.mockReset().mockResolvedValue([{ quantity: 10 }]);
    await expect(
      service.confirmDeduction(
        mockClinicId,
        { ...expiredDto, allowExpiredOverride: true, expiredOverrideReason: 'Emergency' },
        doctorActor,
      ),
    ).rejects.toThrow(/Only authorized pharmacists or clinic administrators/i);
    expect(prisma.inventoryBatch.update).not.toHaveBeenCalled();

    prisma.inventoryBatch.findMany.mockReset().mockResolvedValue([{ quantity: 10 }]);
    await expect(
      service.confirmDeduction(
        mockClinicId,
        { ...expiredDto, allowExpiredOverride: true, expiredOverrideReason: '   ' },
        pharmacistActor,
      ),
    ).rejects.toThrow(/override reason is required/i);
    expect(prisma.inventoryBatch.update).not.toHaveBeenCalled();

    prisma.inventoryBatch.findMany
      .mockReset()
      .mockResolvedValueOnce([{ quantity: 10 }])
      .mockResolvedValueOnce([{ quantity: 8 }]);
    prisma.inventoryItem.update.mockResolvedValue({
      id: 'mat-anesthetic',
      sku: 'ANE-01',
      name: 'Local Anesthetic',
      unit: 'cartridges',
      totalStock: 8,
    });
    prisma.inventoryAudit.create.mockResolvedValue({
      id: 'audit-exp-override',
      clinicId: mockClinicId,
    });

    await service.confirmDeduction(
      mockClinicId,
      {
        ...expiredDto,
        allowExpiredOverride: true,
        expiredOverrideReason: 'Emergency sterile stock exception approved by chief pharmacist',
      },
      pharmacistActor,
    );

    expect(prisma.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch-exp-1' },
      data: { quantity: 8 },
    });
    expect(prisma.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        movementType: 'DEDUCTION',
        batchNumber: 'LOT-EXP-01',
        quantityDelta: -2,
        reason: expect.stringContaining(
          'Emergency sterile stock exception approved by chief pharmacist',
        ),
        actorName: 'Priya Pharmacist',
        metadata: expect.objectContaining({
          expiredBatchOverride: true,
          batchExpiryDate: '2020-01-15',
          expiredOverrideReason:
            'Emergency sterile stock exception approved by chief pharmacist',
          expiredOverrideByName: 'Priya Pharmacist',
        }),
      }),
    });
  });

  it('splits deductions across requested batch first and then earliest-expiring unexpired batches (FEFO)', async () => {
    const richActor: any = {
      id: 'doc-1',
      clinicId: mockClinicId,
      fullName: 'Dr. Nair',
      role: 'DOCTOR',
      isPlatformAdmin: false,
    };

    const batchA = {
      id: 'batch-a',
      clinicId: mockClinicId,
      itemId: 'mat-composite',
      batchNumber: 'BATCH-A',
      expiryDate: '2028-06-01',
      quantity: 10,
    };
    const batchExp = {
      id: 'batch-exp',
      clinicId: mockClinicId,
      itemId: 'mat-composite',
      batchNumber: 'BATCH-EXP',
      expiryDate: '2020-01-01',
      quantity: 15,
    };
    const batchC = {
      id: 'batch-c',
      clinicId: mockClinicId,
      itemId: 'mat-composite',
      batchNumber: 'BATCH-C',
      expiryDate: '2029-12-01',
      quantity: 25,
    };
    const batchB = {
      id: 'batch-b',
      clinicId: mockClinicId,
      itemId: 'mat-composite',
      batchNumber: 'BATCH-B',
      expiryDate: '2027-08-01',
      quantity: 20,
    };

    prisma.inventoryAudit.findFirst.mockResolvedValue(null);
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'mat-composite',
      clinicId: mockClinicId,
      sku: 'COMP-01',
      name: 'Composite Resin',
      unit: 'units',
      totalStock: 70,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValue(batchA);
    prisma.inventoryBatch.findMany
      .mockReset()
      // assertStockConsistent
      .mockResolvedValueOnce([batchA, batchExp, batchC, batchB])
      // otherBatches query inside multi-batch loop
      .mockResolvedValueOnce([batchC, batchExp, batchB])
      // synchronizeTotal after updating batchA (0) and batchB (15)
      .mockResolvedValueOnce([
        { ...batchA, quantity: 0 },
        batchExp,
        batchC,
        { ...batchB, quantity: 15 },
      ]);
    prisma.inventoryItem.update.mockResolvedValue({
      id: 'mat-composite',
      sku: 'COMP-01',
      name: 'Composite Resin',
      unit: 'units',
      totalStock: 55,
    });
    prisma.inventoryAudit.create.mockResolvedValue({
      id: 'audit-fefo-1',
      clinicId: mockClinicId,
    });

    const result: any = await service.confirmDeduction(
      mockClinicId,
      {
        operationId: 'op-fefo-1',
        patientName: 'John Doe',
        doctorName: 'Dr. Nair',
        procedureName: 'Filling',
        confirmedBy: 'Dr. Nair',
        materials: [
          {
            itemId: 'mat-composite',
            name: 'Composite Resin',
            unit: 'units',
            confirmedQty: 15,
            wastageQty: 0,
            batchNumber: 'BATCH-A',
          },
        ],
      },
      richActor,
    );

    expect(prisma.inventoryBatch.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'batch-a' },
      data: { quantity: 0 },
    });
    expect(prisma.inventoryBatch.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'batch-b' },
      data: { quantity: 15 },
    });
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'mat-composite' },
      data: { totalStock: 55 },
    });

    expect(result.batchDeductions).toEqual([
      expect.objectContaining({
        itemId: 'mat-composite',
        batchNumber: 'BATCH-A',
        deductedQty: 10,
        previousBatchQty: 10,
        newBatchQty: 0,
      }),
      expect.objectContaining({
        itemId: 'mat-composite',
        batchNumber: 'BATCH-B',
        deductedQty: 5,
        previousBatchQty: 20,
        newBatchQty: 15,
      }),
    ]);

    expect(prisma.inventoryMovement.create).toHaveBeenCalledTimes(2);
    expect(prisma.inventoryMovement.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        batchNumber: 'BATCH-A',
        previousQty: 10,
        quantityDelta: -10,
        newQty: 0,
        itemPreviousQty: 70,
        itemNewQty: 60,
      }),
    });
    expect(prisma.inventoryMovement.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        batchNumber: 'BATCH-B',
        previousQty: 20,
        quantityDelta: -5,
        newQty: 15,
        itemPreviousQty: 60,
        itemNewQty: 55,
      }),
    });
  });

  it('rejects multi-batch deduction if non-expired stock is insufficient even when expired batches have stock', async () => {
    const batchA = {
      id: 'batch-a',
      clinicId: mockClinicId,
      itemId: 'mat-composite',
      batchNumber: 'BATCH-A',
      expiryDate: '2028-06-01',
      quantity: 10,
    };
    const batchExp = {
      id: 'batch-exp',
      clinicId: mockClinicId,
      itemId: 'mat-composite',
      batchNumber: 'BATCH-EXP',
      expiryDate: '2020-01-01',
      quantity: 20,
    };

    prisma.inventoryAudit.findFirst.mockResolvedValue(null);
    prisma.inventoryItem.findFirst.mockResolvedValue({
      id: 'mat-composite',
      clinicId: mockClinicId,
      sku: 'COMP-01',
      name: 'Composite Resin',
      unit: 'units',
      totalStock: 30,
    });
    prisma.inventoryBatch.findFirst.mockResolvedValue(batchA);
    prisma.inventoryBatch.findMany
      .mockReset()
      .mockResolvedValueOnce([batchA, batchExp])
      .mockResolvedValueOnce([batchExp]);

    await expect(
      service.confirmDeduction(
        mockClinicId,
        {
          operationId: 'op-fefo-insuff',
          patientName: 'John Doe',
          doctorName: 'Dr. Nair',
          procedureName: 'Filling',
          confirmedBy: 'Dr. Nair',
          materials: [
            {
              itemId: 'mat-composite',
              name: 'Composite Resin',
              unit: 'units',
              confirmedQty: 15,
              wastageQty: 0,
              batchNumber: 'BATCH-A',
            },
          ],
        },
        actor,
      ),
    ).rejects.toThrow(/Insufficient non-expired stock/i);

    expect(prisma.inventoryBatch.update).not.toHaveBeenCalled();
    expect(prisma.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('normalizes SKU whitespace/casing and rejects duplicate SKUs within the same clinic', async () => {
    prisma.inventoryItem.findFirst.mockResolvedValueOnce(null);
    prisma.inventoryItem.create.mockResolvedValueOnce({
      id: 'item-med-1',
      clinicId: mockClinicId,
      sku: 'MED001',
      name: 'Paracetamol',
      category: 'Pharmacy',
      unit: 'boxes',
      totalStock: 0,
      batches: [],
    });

    const created = await service.createItem(
      mockClinicId,
      {
        sku: '  med 001  ',
        name: '  Paracetamol  ',
        category: 'Pharmacy',
        unit: 'boxes',
      },
      actor,
    );

    expect(prisma.inventoryItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clinicId: mockClinicId,
          sku: 'MED001',
          name: 'Paracetamol',
        }),
      }),
    );
    expect(created.sku).toBe('MED001');

    // Blank SKU after whitespace removal is rejected
    await expect(
      service.createItem(
        mockClinicId,
        { sku: '   ', name: 'Invalid SKU Item', category: 'Pharmacy', unit: 'boxes' },
        actor,
      ),
    ).rejects.toThrow(/SKU is required/i);

    // Pre-existing duplicate SKU throws ConflictException
    prisma.inventoryItem.findFirst.mockResolvedValueOnce({
      id: 'item-med-1',
      sku: 'MED001',
      name: 'Paracetamol',
    });
    await expect(
      service.createItem(
        mockClinicId,
        { sku: 'med001', name: 'Another item', category: 'Pharmacy', unit: 'boxes' },
        actor,
      ),
    ).rejects.toThrow(/SKU "MED001" already exists/i);

    // Concurrent race hitting Postgres P2002 is also converted to ConflictException
    prisma.inventoryItem.findFirst.mockResolvedValueOnce(null);
    prisma.inventoryItem.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(
      service.createItem(
        mockClinicId,
        { sku: 'MED 001', name: 'Concurrent item', category: 'Pharmacy', unit: 'boxes' },
        actor,
      ),
    ).rejects.toThrow(/SKU "MED001" already exists/i);
  });
});

