import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';
import { OrgMemberGuard } from './org-member.guard.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';

@Module({
  imports: [AuthModule],
  controllers: [OrganizationsController, DashboardController],
  providers: [OrganizationsService, DashboardService, OrgMemberGuard],
  exports: [OrganizationsService, DashboardService, OrgMemberGuard],
})
export class OrganizationsModule {}
