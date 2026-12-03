export type ClientVersion = readonly [number, number, number];

/** Deliberately support only canonical major.minor.patch release versions. */
export function parseClientVersion(value: unknown): ClientVersion | null {
  if (typeof value !== 'string' || value.length > 32 || /\s/.test(value) || !/^(?:0|[1-9][0-9]{0,9})\.(?:0|[1-9][0-9]{0,9})\.(?:0|[1-9][0-9]{0,9})$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  if (parts.some(part => !Number.isSafeInteger(part) || part > 2147483647)) return null;
  return [parts[0], parts[1], parts[2]];
}

export function compareClientVersions(left: ClientVersion, right: ClientVersion): -1 | 0 | 1 {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] < right[index]) return -1;
    if (left[index] > right[index]) return 1;
  }
  return 0;
}

export type ClientVersionPolicy = {
  min_client_version: string | null;
  recommended_client_version: string | null;
};

export function parseClientVersionPolicy(fields: Record<string, unknown>): ClientVersionPolicy | null {
  const minimum = fields.min_client_version ?? null;
  const recommended = fields.recommended_client_version ?? null;
  const minVersion = minimum === null ? null : parseClientVersion(minimum);
  const recommendedVersion = recommended === null ? null : parseClientVersion(recommended);
  if ((minimum !== null && minVersion === null) || (recommended !== null && recommendedVersion === null)) return null;
  if (minVersion && recommendedVersion && compareClientVersions(recommendedVersion, minVersion) < 0) return null;
  return { min_client_version: minimum as string | null, recommended_client_version: recommended as string | null };
}

export type ClientUpgradeStatus = 'unknown' | 'current' | 'recommended' | 'required';

export function getClientUpgradeStatus(installed: unknown, policy: ClientVersionPolicy | null): ClientUpgradeStatus {
  const version = parseClientVersion(installed);
  if (!version || !policy) return 'unknown';
  const minimum = parseClientVersion(policy.min_client_version);
  const recommended = parseClientVersion(policy.recommended_client_version);
  if (minimum && compareClientVersions(version, minimum) < 0) return 'required';
  if (recommended && compareClientVersions(version, recommended) < 0) return 'recommended';
  return 'current';
}
