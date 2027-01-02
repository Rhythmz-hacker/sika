export interface ChecklistItemDef {
  docType: string;
  label: string;
  required: boolean;
}

const STARTER_ITEMS: ChecklistItemDef[] = [
  { docType: 'ghana_card_front', label: 'Owner Ghana Card (front)', required: true },
  { docType: 'ghana_card_back', label: 'Owner Ghana Card (back)', required: true },
  { docType: 'selfie', label: 'Owner selfie check', required: true },
  { docType: 'tin_certificate', label: 'TIN (Ghana Revenue Authority)', required: true },
  { docType: 'proof_of_address', label: 'Business & GPS digital address', required: true },
];

const REGISTERED_BY_TYPE: Record<string, ChecklistItemDef[]> = {
  sole_trader: [
    ...STARTER_ITEMS,
    { docType: 'business_registration', label: 'Certificate of Registration (Business Name)', required: true },
    { docType: 'sector_licence', label: 'Regulator / sector licence (if applicable)', required: false },
  ],
  partnership: [
    ...STARTER_ITEMS,
    { docType: 'partnership_certificate', label: 'Partnership registration certificate', required: true },
    { docType: 'beneficial_ownership', label: 'Beneficial owners (25%+) with IDs', required: true },
    { docType: 'sector_licence', label: 'Regulator / sector licence (if applicable)', required: false },
  ],
  limited_company: [
    ...STARTER_ITEMS,
    { docType: 'certificate_of_incorporation', label: 'Certificate of Incorporation', required: true },
    { docType: 'form_3', label: 'Form 3 (particulars of directors & secretary)', required: true },
    { docType: 'beneficial_ownership', label: 'Beneficial owners (25%+) with IDs', required: true },
    { docType: 'board_resolution', label: 'Board resolution / authorising letter', required: true },
    { docType: 'sector_licence', label: 'Regulator / sector licence (if applicable)', required: false },
  ],
  ngo: [
    ...STARTER_ITEMS,
    { docType: 'certificate_of_incorporation', label: 'Certificate of Incorporation', required: true },
    { docType: 'beneficial_ownership', label: 'Trustees / officers & beneficial owners', required: true },
    { docType: 'board_resolution', label: 'Board resolution / authorising letter', required: true },
    { docType: 'sector_licence', label: 'Regulator / sector licence (if applicable)', required: false },
  ],
  ngo_or_church: [
    ...STARTER_ITEMS,
    { docType: 'certificate_of_incorporation', label: 'Certificate of Incorporation', required: true },
    { docType: 'beneficial_ownership', label: 'Trustees / officers & beneficial owners', required: true },
    { docType: 'board_resolution', label: 'Board resolution / authorising letter', required: true },
  ],
  foreign_company: [
    ...STARTER_ITEMS,
    { docType: 'form_20', label: 'Form 20 (external company registration) + parent docs', required: true },
    { docType: 'beneficial_ownership', label: 'Beneficial owners (25%+) with IDs', required: true },
    { docType: 'board_resolution', label: 'Board resolution / authorising letter', required: true },
    { docType: 'sector_licence', label: 'Regulator / sector licence (if applicable)', required: false },
  ],
};

export function getChecklistForBusiness(
  orgType: string,
  businessTier: string | null | undefined,
  businessType: string | null | undefined,
): ChecklistItemDef[] {
  const base =
    businessTier === 'starter' || businessType === 'starter'
      ? [...STARTER_ITEMS]
      : [...(REGISTERED_BY_TYPE[businessType ?? 'sole_trader'] ?? REGISTERED_BY_TYPE.sole_trader!)];

  if (orgType === 'reseller') {
    base.push({
      docType: 'partner_agreement',
      label: 'Signed Sika Partner Agreement',
      required: true,
    });
  }
  return base;
}

export const ALL_ALLOWED_DOC_TYPES = [
  'ghana_card_front',
  'ghana_card_back',
  'selfie',
  'business_registration',
  'tin_certificate',
  'proof_of_address',
  'board_resolution',
  'form_3',
  'form_20',
  'certificate_of_incorporation',
  'partnership_certificate',
  'beneficial_ownership',
  'sector_licence',
  'partner_agreement',
  'other',
] as const;
