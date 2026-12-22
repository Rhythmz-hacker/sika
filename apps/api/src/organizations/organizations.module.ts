import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrgMemberGuard } from './org-member.guard.js';
import { OrganizationsController } from './organizations.controller.js';
import { OrganizationsService } from './organizations.service.js';

@Module({
  imports: [AuthModule],
  controllers: [OrganizationsController],
  providers: [OrganizationsService, OrgMemberGuard],
  exports: [OrganizationsService, OrgMemberGuard],
})
export class OrganizationsModule {}
