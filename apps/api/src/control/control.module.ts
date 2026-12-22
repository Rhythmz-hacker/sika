import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { OpsModule } from '../ops/ops.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ControlController } from './control.controller.js';
import { ControlFinanceService } from './control-finance.service.js';
import { ControlOpsSysService } from './control-ops-sys.service.js';
import { ControlRiskService } from './control-risk.service.js';
import { ControlService } from './control.service.js';
import { ControlTransactionsService } from './control-transactions.service.js';
import { ControlWalletsSusuService } from './control-wallets-susu.service.js';

@Module({
  imports: [AuthModule, LedgerModule, StorageModule, OpsModule],
  controllers: [ControlController],
  providers: [
    ControlService,
    ControlTransactionsService,
    ControlFinanceService,
    ControlRiskService,
    ControlWalletsSusuService,
    ControlOpsSysService,
  ],
  exports: [
    ControlService,
    ControlTransactionsService,
    ControlFinanceService,
    ControlRiskService,
    ControlWalletsSusuService,
    ControlOpsSysService,
  ],
})
export class ControlModule {}
