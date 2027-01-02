import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser, JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { OrgMemberGuard, RequireOrgRoles } from '../organizations/org-member.guard.js';
import { ApiKeysService } from './api-keys.service.js';

@Controller('v1/organizations/:orgId/api-keys')
@UseGuards(JwtAuthGuard, OrgMemberGuard)
export class ApiKeysController {
  constructor(@Inject(ApiKeysService) private readonly apiKeys: ApiKeysService) {}

  @Post()
  @RequireOrgRoles('owner', 'admin', 'developer')
  create(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { name?: string; livemode?: boolean; scopes?: string[] },
  ) {
    return this.apiKeys.createApiKey(orgId, user.userId, {
      name: body.name,
      livemode: Boolean(body.livemode),
      scopes: body.scopes,
    });
  }

  @Get()
  @RequireOrgRoles('owner', 'admin', 'developer', 'viewer')
  list(@Param('orgId') orgId: string) {
    return this.apiKeys.listApiKeys(orgId);
  }

  @Post(':keyId/revoke')
  @HttpCode(200)
  @RequireOrgRoles('owner', 'admin', 'developer')
  revoke(@Param('orgId') orgId: string, @Param('keyId') keyId: string) {
    return this.apiKeys.revokeApiKey(orgId, keyId);
  }
}
