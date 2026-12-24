import { Global, Module } from '@nestjs/common';
import { LedgerService } from '@sika/ledger';

@Global()
@Module({
  providers: [LedgerService],
  exports: [LedgerService],
})
export class LedgerModule {}
