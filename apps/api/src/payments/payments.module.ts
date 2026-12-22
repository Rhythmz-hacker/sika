import { Module } from '@nestjs/common';
import { DeveloperModule } from '../developer/developer.module.js';
import { CallbacksController } from './callbacks.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [DeveloperModule],
  controllers: [PaymentsController, CallbacksController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
