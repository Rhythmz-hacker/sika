export type StaffRoleId = 'support' | 'risk_analyst' | 'finance' | 'ops_admin' | 'super_admin';

export interface RoleDefinition {
  id: StaffRoleId;
  label: string;
  summary: string;
  canDo: string[];
  cantDo: string[];
}

export const STAFF_ROLE_DEFS: RoleDefinition[] = [
  {
    id: 'support',
    label: 'Support',
    summary: 'Helps merchants and wallet users with masked personal data.',
    canDo: [
      'View merchants, wallet users, and transactions (personal data masked)',
      'View communications, reports, and own audit log actions',
    ],
    cantDo: [
      'Reveal full phone numbers or Ghana Cards',
      'Approve KYC, freeze accounts, or touch payouts/settlements/ledger',
      'Change routing, pricing, feature flags, or staff roles',
    ],
  },
  {
    id: 'risk_analyst',
    label: 'Risk analyst',
    summary: 'Reviews KYC, fraud cases, blocklists, AML, and freezes risky accounts.',
    canDo: [
      'View full personal data (logged) and decide KYC & partner applications',
      'Decide fraud review cases, manage blocklists & AML cases, freeze wallets/Susu',
      'View developer traffic and full audit log',
    ],
    cantDo: [
      'Approve or send payouts, release settlements, or post ledger adjustments',
      'Change routing, providers, pricing, feature flags, or staff roles',
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    summary: 'Handles payouts, settlements, reconciliation, and ledger adjustments.',
    canDo: [
      'Request and approve payouts (never own), release settlements',
      'Resolve reconciliation exceptions and create/approve ledger adjustments (maker-checker)',
      'View pricing plans and full audit log',
    ],
    cantDo: [
      'Clear pool discrepancy freezes (requires Ops admin+)',
      'Decide KYC/fraud cases or freeze wallets',
      'Change routing, providers, pricing, feature flags, or staff roles',
    ],
  },
  {
    id: 'ops_admin',
    label: 'Ops admin',
    summary: 'Runs day-to-day operations, providers, routing, pricing, and pool freezes.',
    canDo: [
      'All Support, Risk analyst, and Finance capabilities',
      'Query stuck payments, reset user PINs, clear pool discrepancy freezes',
      'Manage providers, routing rules, circuit breakers, and pricing changes (2-person)',
    ],
    cantDo: [
      'Approve money-related feature flags or system config',
      'Invite staff or change staff roles (Super admin only)',
    ],
  },
  {
    id: 'super_admin',
    label: 'Super admin',
    summary: 'Full platform control including staff, roles, config, and feature flags.',
    canDo: [
      'All Ops admin capabilities across the entire platform',
      'Invite staff, assign/revoke roles, deactivate staff, force sign-out',
      'Approve money-related feature flags (with a second Super admin) and edit config',
    ],
    cantDo: [
      'Change own roles or deactivate self',
      'Approve own payouts, ledger adjustments, pricing changes, or super-admin promotions',
    ],
  },
];

export function computeRolePreview(selectedRoles: string[]): { canDo: string[]; cantDo: string[] } {
  if (selectedRoles.length === 0) {
    return { canDo: [], cantDo: ['No roles selected — select at least one role'] };
  }
  const defs = STAFF_ROLE_DEFS.filter((d) => selectedRoles.includes(d.id));
  const canDo = Array.from(new Set(defs.flatMap((d) => d.canDo)));
  // If super_admin is selected, only super_admin cantDo rules apply; otherwise intersect/filter out anything covered by another selected role
  const cantDoSet = new Set<string>();
  for (const d of defs) {
    for (const c of d.cantDo) {
      if (selectedRoles.includes('super_admin') && d.id !== 'super_admin') continue;
      if (selectedRoles.includes('ops_admin') && (d.id === 'support' || d.id === 'risk_analyst' || d.id === 'finance')) continue;
      cantDoSet.add(c);
    }
  }
  return { canDo, cantDo: Array.from(cantDoSet) };
}

export function canAccessControlTab(roles: string[], tabId: string): boolean {
  const has = (...allowed: StaffRoleId[]) => roles.some((r) => allowed.includes(r as StaffRoleId));
  switch (tabId) {
    case 'home':
    case 'merchants':
    case 'kyc':
    case 'developers':
    case 'transactions':
    case 'wallets':
    case 'step9':
    case 'customer360':
      return has('support', 'risk_analyst', 'finance', 'ops_admin', 'super_admin');
    case 'step11':
      return has('risk_analyst', 'finance', 'ops_admin', 'super_admin');
    case 'finance':
      return has('finance', 'ops_admin', 'super_admin');
    case 'risk':
      return has('risk_analyst', 'ops_admin', 'super_admin');
    case 'providers':
      return has('ops_admin', 'super_admin');
    case 'staff':
      return has('super_admin');
    default:
      return false;
  }
}
