import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import { HelpCenterController } from './help-center.controller.js';
import { HelpCenterService } from './help-center.service.js';
import { OrgMemberGuard } from './org-member.guard.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [OrganizationsController, DashboardController, HelpCenterController],
  providers: [OrganizationsService, DashboardService, HelpCenterService, OrgMemberGuard],
  exports: [OrganizationsService, DashboardService, HelpCenterService, OrgMemberGuard],
})
export class OrganizationsModule {}
