const normalizeNameTokens = (name) => {
  if (typeof name !== 'string') return [];
  return name
    .toLowerCase()
    .replace(/\bdr\.?\b/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
};

const namesMatch = (submittedName, registryFirstName, registryLastName, orgName = '') => {
  const submittedTokens = normalizeNameTokens(submittedName);
  if (!submittedTokens.length) return false;

  const registryTokens = normalizeNameTokens(`${registryFirstName || ''} ${registryLastName || ''} ${orgName || ''}`);
  if (!registryTokens.length) return false;

  const lastToken = normalizeNameTokens(registryLastName || '');
  const hasLastMatch = lastToken.length > 0 && lastToken.every((t) => submittedTokens.includes(t));
  const overlapCount = submittedTokens.filter((t) => registryTokens.includes(t)).length;

  return hasLastMatch || overlapCount >= 2;
};

/**
 * Attempt verification against official medical registries where publicly accessible
 * (e.g., CMS NPPES Official US NPI Registry for 10-digit NPIs, or an optional configured
 * MEDICAL_REGISTRY_API_URL). Otherwise flags the application for manual Admin approval.
 */
const verifyDoctorWithOfficialRegistry = async ({
  name,
  medicalRegistrationNumber,
  specialization
}) => {
  const checkedAt = new Date();
  const regNumber = typeof medicalRegistrationNumber === 'string'
    ? medicalRegistrationNumber.trim()
    : '';

  if (!regNumber) {
    return {
      autoVerified: false,
      status: 'manual_review_required',
      registrySource: null,
      registryCode: null,
      matchedName: null,
      matchedCredential: null,
      details: 'Medical registration number missing; manual Admin review required.',
      checkedAt
    };
  }

  // 1. Optional custom/institutional registry webhook if configured in environment
  const customRegistryUrl = process.env.MEDICAL_REGISTRY_API_URL;
  if (customRegistryUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = `${customRegistryUrl.replace(/\/$/, '')}?registrationNumber=${encodeURIComponent(regNumber)}&name=${encodeURIComponent(name || '')}&specialization=${encodeURIComponent(specialization || '')}`;
      const res = await fetch(url, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (data && data.verified === true) {
          return {
            autoVerified: true,
            status: 'verified',
            registrySource: data.registrySource || 'Configured Official Medical Registry',
            registryCode: regNumber,
            matchedName: data.matchedName || name || null,
            matchedCredential: data.credential || specialization || null,
            details: data.details || 'Verified through configured official registry.',
            checkedAt
          };
        }
        return {
          autoVerified: false,
          status: data?.found ? 'mismatch' : 'not_found',
          registrySource: data?.registrySource || 'Configured Official Medical Registry',
          registryCode: regNumber,
          matchedName: data?.matchedName || null,
          matchedCredential: data?.credential || null,
          details: data?.details || 'Registry did not confirm a match; queued for manual Admin approval.',
          checkedAt
        };
      }
    } catch (_err) {
      // Fall through to standard checks / manual review
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. CMS NPPES Official US NPI Registry (10-digit numeric NPI)
  if (/^\d{10}$/.test(regNumber)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const nppesUrl = `https://npiregistry.cms.hhs.gov/api/?number=${encodeURIComponent(regNumber)}&version=2.1`;
      const response = await fetch(nppesUrl, { signal: controller.signal });
      if (!response.ok) {
        return {
          autoVerified: false,
          status: 'unavailable',
          registrySource: 'CMS NPPES Official NPI Registry',
          registryCode: regNumber,
          matchedName: null,
          matchedCredential: null,
          details: `Official NPI registry returned HTTP ${response.status}; queued for manual Admin approval.`,
          checkedAt
        };
      }

      const payload = await response.json();
      if (!payload || !Array.isArray(payload.results) || payload.results.length === 0) {
        return {
          autoVerified: false,
          status: 'not_found',
          registrySource: 'CMS NPPES Official NPI Registry',
          registryCode: regNumber,
          matchedName: null,
          matchedCredential: null,
          details: 'NPI number not found in CMS NPPES registry; manual Admin review required.',
          checkedAt
        };
      }

      const record = payload.results[0];
      const basic = record.basic || {};
      const matchedName = [basic.first_name, basic.last_name].filter(Boolean).join(' ') || basic.organization_name || null;
      const primaryTaxonomy = Array.isArray(record.taxonomies)
        ? (record.taxonomies.find((t) => t.primary) || record.taxonomies[0])
        : null;
      const matchedCredential = [basic.credential, primaryTaxonomy?.desc].filter(Boolean).join(' - ') || null;
      const isActive = basic.status === 'A';
      const isNameMatched = namesMatch(name, basic.first_name, basic.last_name, basic.organization_name);

      if (isActive && isNameMatched) {
        return {
          autoVerified: true,
          status: 'verified',
          registrySource: 'CMS NPPES Official NPI Registry',
          registryCode: regNumber,
          matchedName,
          matchedCredential,
          details: `Active NPI record matched provider "${matchedName}" in CMS NPPES registry.`,
          checkedAt
        };
      }

      return {
        autoVerified: false,
        status: 'mismatch',
        registrySource: 'CMS NPPES Official NPI Registry',
        registryCode: regNumber,
        matchedName,
        matchedCredential,
        details: !isActive
          ? `NPI record found (${matchedName || regNumber}) but status is inactive (${basic.status || 'unknown'}); manual Admin review required.`
          : `NPI record belongs to "${matchedName || 'Unknown'}", which does not match submitted name "${name}"; manual Admin review required.`,
        checkedAt
      };
    } catch (_err) {
      return {
        autoVerified: false,
        status: 'unavailable',
        registrySource: 'CMS NPPES Official NPI Registry',
        registryCode: regNumber,
        matchedName: null,
        matchedCredential: null,
        details: 'Official NPI registry unreachable from server; queued for manual Admin approval.',
        checkedAt
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // 3. Regional / National Councils (e.g., NMC, MCI, GMC, State Boards) without open public JSON APIs
  return {
    autoVerified: false,
    status: 'manual_review_required',
    registrySource: 'Manual Admin Verification (No Public Registry API)',
    registryCode: regNumber,
    matchedName: null,
    matchedCredential: null,
    details: 'Registration number format does not map to an open automated registry API. Queued for manual Admin document verification.',
    checkedAt
  };
};

module.exports = {
  verifyDoctorWithOfficialRegistry,
  namesMatch
};
