import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { OpsModule } from '../ops/ops.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ControlController } from './control.controller.js';
import { ControlFinanceService } from './control-finance.service.js';
import { ControlService } from './control.service.js';
import { ControlTransactionsService } from './control-transactions.service.js';

@Module({
  imports: [AuthModule, LedgerModule, StorageModule, OpsModule],
  controllers: [ControlController],
  providers: [ControlService, ControlTransactionsService, ControlFinanceService],
  exports: [ControlService, ControlTransactionsService, ControlFinanceService],
})
export class ControlModule {}
