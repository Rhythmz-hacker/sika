ALTER TABLE sika.business_profiles DROP CONSTRAINT IF EXISTS business_profiles_check;
ALTER TABLE sika.business_profiles ADD CONSTRAINT business_profiles_check
  CHECK (
    business_type IN ('sole_trader', 'starter')
    OR registration_number IS NOT NULL
    OR kyc_status IN ('not_started', 'pending')
  );
