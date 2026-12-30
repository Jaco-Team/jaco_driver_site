import { fetchMe } from '@/features/auth/api/auth.api';
import { getApiErrorInfo, getAuthSecurityState } from '@/shared/api/errors';
import { isConnectivityError } from '@/shared/lib/offline/isConnectivityError';
import { reportSessionEvent } from './sessionDiagnostics';

export type CheckStage = 'startup' | 'reconnect' | 'refresh' | 'login_profile' | 'sso_profile';

class InvalidProfile extends Error {}

export function failureReason(error: unknown) {
  if (error instanceof InvalidProfile) return 'temporary';
  const { status } = getApiErrorInfo(error);
  if (status === 401 || status === 403 || status === 419) return 'rejected';
  if (status === 429) return 'rate_limit';
  if (status === 408 || (status !== null && status >= 500 && status < 600)) return 'temporary';
  if (isConnectivityError(error)) return 'network';
  return 'failed';
}

export function retryAt(error: unknown): number {
  return Date.now() + getAuthSecurityState(error).retryAfter * 1000;
}

// Повторяем только чтение профиля. Пароль и одноразовый код в этот модуль не попадают.
export async function checkProfile(stage: CheckStage, current: () => boolean, candidate?: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!current()) return null;
    try {
      const me = await fetchMe(candidate);
      if (!current()) return null;
      const identity = me?.user_id ?? me?.id ?? me?.login;
      if (
        !(typeof identity === 'number' && identity > 0) &&
        !(typeof identity === 'string' && identity.trim().length > 0)
      )
        throw new InvalidProfile();
      if (attempt) reportSessionEvent(stage, 'recovered');
      return me;
    } catch (error) {
      if (!current()) return null;
      const reason = failureReason(error);
      reportSessionEvent(stage, reason, getApiErrorInfo(error).status);
      if (attempt || reason !== 'temporary' || getAuthSecurityState(error).retryAfter > 0) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  return null;
}
