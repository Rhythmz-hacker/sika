import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DeveloperModule } from '../developer/developer.module.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { CallbacksController } from './callbacks.controller.js';
import { DashboardPaymentsController } from './dashboard-payments.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [AuthModule, OrganizationsModule, DeveloperModule],
  controllers: [PaymentsController, DashboardPaymentsController, CallbacksController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
