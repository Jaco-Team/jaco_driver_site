import { connector } from '@/shared/api/connector';
import { apiConfig } from '@/shared/api/config';
import { getApiErrorInfo } from '@/shared/api/errors';
import { apiRoutes, getSsoLoginUrl } from '@/shared/api/routes';
import axios from 'axios';
import type { ApiResponse, User } from '@/shared/api/types';

interface TokenLoginResponse {
  token?: string;
  token_type?: string;
  auth_mode?: string;
  user_id?: number | null;
  name?: string | null;
  login?: string | null;
  city_id?: number | null;
  point_id?: number | null;
  appointment_id?: number | null;
}

function toUser(payload: TokenLoginResponse, token: string): User {
  return {
    token,
    token_type: payload.token_type,
    id: payload.user_id ?? undefined,
    user_id: payload.user_id,
    name: payload.name ?? undefined,
    login: payload.login ?? undefined,
    city_id: payload.city_id,
    point_id: payload.point_id,
    appointment_id: payload.appointment_id,
    auth_mode: payload.auth_mode,
  };
}

export async function loginToken(
  login: string,
  password: string,
  deviceName: string = 'driver-web',
  captchaToken: string = ''
): Promise<User> {
  const payload = await connector.rest.post<
    TokenLoginResponse,
    { login: string; password: string; device_name: string; captcha_token?: string }
  >(
    apiRoutes.auth.tokenLogin,
    {
      login: login.trim(),
      password,
      device_name: deviceName,
      ...(captchaToken ? { captcha_token: captchaToken } : {}),
    },
    { timeout: apiConfig.sessionTimeoutMs }
  );

  const token = `${payload?.token ?? ''}`.trim();

  if (!token) {
    throw new Error('Сервер не вернул токен авторизации.');
  }

  return toUser(payload, token);
}

export async function exchangeSsoLoginCode(loginCode: string): Promise<string> {
  const payload = await connector.rest.post<{ token?: string }, { login_code: string }>(
    apiRoutes.auth.ssoExchange,
    { login_code: loginCode },
    { timeout: apiConfig.sessionTimeoutMs }
  );

  const token = `${payload?.token ?? ''}`.trim();

  if (!token) {
    throw new Error('Сервер не вернул токен авторизации. ');
  }

  return token;
}

// Новый токен не должен попасть в хранилище и обычные запросы до подтверждения профиля.
export async function fetchMe(candidate?: string): Promise<User> {
  const timeout = apiConfig.sessionTimeoutMs;
  if (candidate === undefined) return connector.rest.get<User>(apiRoutes.auth.me, { timeout });
  const { data } = await axios.get<User>(apiRoutes.auth.me, {
    baseURL: apiConfig.apiBaseUrl,
    timeout,
    withCredentials: false,
    withXSRFToken: false,
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      Accept: 'application/json',
      Authorization: `Bearer ${candidate}`,
    },
  });
  return data;
}

export async function logoutWeb(): Promise<void> {
  try {
    await connector.rest.post(apiRoutes.auth.logout, undefined, {
      timeout: apiConfig.sessionTimeoutMs,
    });
  } catch (error) {
    const info = getApiErrorInfo(error);

    if (info.status !== 401 && info.status !== 419) {
      throw error;
    }
  }
}

export async function logoutSso(): Promise<void> {
  await connector.rest.post(apiRoutes.sso.logout);
}

export function redirectToSsoLogin(): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.location.assign(getSsoLoginUrl());
}
