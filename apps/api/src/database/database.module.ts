import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { createPool } from '@sika/ledger';
import type pg from 'pg';
import { loadConfig } from '../config.js';

export const PG_POOL = Symbol('PG_POOL');

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: (): pg.Pool => {
        const config = loadConfig();
        return createPool(config.databaseUrl);
      },
    },
  ],
  exports: [PG_POOL],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
