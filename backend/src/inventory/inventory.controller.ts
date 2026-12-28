import { UpdateItemDto } from './dto/update-item.dto.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';
import { RequireOperation } from '../common/decorators/operation-permission.decorator.js';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { InventoryService } from './inventory.service.js';
import { CreateItemDto } from './dto/create-item.dto.js';
import { AddBatchDto } from './dto/add-batch.dto.js';
import { AdjustStockDto } from './dto/adjust-stock.dto.js';
import { ConfirmDeductionDto } from './dto/confirm-deduction.dto.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { TenantGuard } from '../common/guards/tenant.guard.js';
import { CurrentUser, AuthenticatedUser } from '../common/decorators/current-user.decorator.js';

@UseGuards(JwtAuthGuard, TenantGuard)
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get('items')
  @RequireOperation('inventory.read')
  async getItems(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.getItems(user.clinicId!);
  }

  @Post('items')
  @RequireOperation('inventory.manage')
  async createItem(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateItemDto) {
    return this.inventoryService.createItem(user.clinicId!, dto, user);
  }

  @Patch('items/:id')
  @RequireOperation('inventory.manage')
  async updateItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateItemDto,
  ) {
    return this.inventoryService.updateItem(user.clinicId!, id, dto);
  }

  @Delete('items/:id')
  @RequireOperation('inventory.manage')
  async deleteItem(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.inventoryService.deleteItem(user.clinicId!, id);
  }

  @Post('batches')
  @RequireOperation('inventory.stock')
  async receiveBatch(@CurrentUser() user: AuthenticatedUser, @Body() dto: AddBatchDto) {
    return this.inventoryService.receiveBatch(user.clinicId!, dto, user);
  }

  @Patch('batches')
  @RequireOperation('inventory.stock')
  async updateBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateBatchDto,
  ) {
    if (dto.quantity !== undefined && !dto.reason?.trim()) {
      throw new BadRequestException('A reason is required when changing batch quantity.');
    }
    return this.inventoryService.updateBatch(user.clinicId!, dto, user);
  }

  @Post('adjust')
  @RequireOperation('inventory.stock')
  async adjustStock(@CurrentUser() user: AuthenticatedUser, @Body() dto: AdjustStockDto) {
    if (!dto.reason?.trim()) {
      throw new BadRequestException('A reason is required for manual stock adjustments.');
    }
    return this.inventoryService.adjustStock(user.clinicId!, dto, user);
  }

  @Get('movements')
  @RequireOperation('inventory.read')
  async getMovements(@CurrentUser() user: AuthenticatedUser) {
    return this.inventoryService.getAudits(user.clinicId!);
  }

  @Get('stock-movements')
  @RequireOperation('inventory.read')
  async getStockMovements(
    @CurrentUser() user: AuthenticatedUser,
    @Query('movementType') movementType?: string,
    @Query('itemId') itemId?: string,
    @Query('search') search?: string,
  ) {
    return this.inventoryService.getStockMovements(user.clinicId!, {
      movementType,
      itemId,
      search,
    });
  }

  @Post('deduct')
  @RequireOperation('inventory.deduct')
  async confirmDeduction(@CurrentUser() user: AuthenticatedUser, @Body() dto: ConfirmDeductionDto) {
    return this.inventoryService.confirmDeduction(user.clinicId!, dto, user);
  }
}


