import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { OpsModule } from '../ops/ops.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ControlController } from './control.controller.js';
import { ControlFinanceService } from './control-finance.service.js';
import { ControlOpsSysService } from './control-ops-sys.service.js';
import { ControlRiskService } from './control-risk.service.js';
import { ControlService } from './control.service.js';
import { ControlStaffService } from './control-staff.service.js';
import { ControlStep11Service } from './control-step11.service.js';
import { ControlTransactionsService } from './control-transactions.service.js';
import { ControlWalletsSusuService } from './control-wallets-susu.service.js';
import { StaffInviteController } from './staff-invite.controller.js';

@Module({
  imports: [AuthModule, LedgerModule, StorageModule, OpsModule, PaymentsModule],
  controllers: [ControlController, StaffInviteController],
  providers: [
    ControlService,
    ControlTransactionsService,
    ControlFinanceService,
    ControlRiskService,
    ControlWalletsSusuService,
    ControlOpsSysService,
    ControlStaffService,
    ControlStep11Service,
  ],
  exports: [
    ControlService,
    ControlTransactionsService,
    ControlFinanceService,
    ControlRiskService,
    ControlWalletsSusuService,
    ControlOpsSysService,
    ControlStaffService,
    ControlStep11Service,
  ],
})
export class ControlModule {}
