import { Controller, Get, Inject } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IProviderSpendCapService, ProviderSpendCapResponse } from '@arcaai/applications';
import { Authorize, RequiredScopes } from '../../decorators';

/**
 * TASK-1188 C-4 — the capped tenant reads its OWN provider spend caps and this month's
 * platform-funded spend against them. Same posture as `MyUsageController` / `MyBillingController`:
 * `read Tenant`, always the CLS tenant, no tenant parameter, no by-id route, read-only.
 */
@ApiBearerAuth()
@ApiTags('usage')
@Controller('tenants/me')
// API-KEY-NOTE: policy A1. Same scope as the sibling usage and billing reads: the key's OWN tenant,
// read-only. An integrator watching its burn rate needs to see the caps it burns against.
@RequiredScopes('tenant:account:read')
export class MySpendCapsController {
  constructor(@Inject(IProviderSpendCapService) private readonly caps: IProviderSpendCapService) {}

  @Get('spend-caps')
  @Authorize(['read', 'Tenant'])
  @ApiOperation({
    summary: "The caller's own provider spend caps, with this month's platform-funded spend against each.",
    description:
      'A cap set by the platform on platform-funded spend at a provider. While `reached`, that provider’s platform-funded ' +
      "models are unavailable to the tenant (`SPEND_CAP_REACHED`); the tenant's own (BYO) providers are never capped. " +
      "Under API-key authentication this resolves to the key's **tenant**.",
  })
  @ApiResponse({ status: 200, type: [ProviderSpendCapResponse] })
  @ApiResponse({ status: 400, description: 'No tenant context.' })
  list(): Promise<ProviderSpendCapResponse[]> {
    return this.caps.listMine();
  }
}
