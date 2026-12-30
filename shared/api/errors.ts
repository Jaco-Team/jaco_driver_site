import { AxiosError } from 'axios';

import { ErrorInfo } from '@/shared/api/types';

function getValidationMessage(data: unknown): string {
  if (!data || typeof data !== 'object' || !('errors' in data)) {
    return '';
  }

  const errors = (data as { errors?: unknown }).errors;

  if (!errors || typeof errors !== 'object') {
    return '';
  }

  for (const value of Object.values(errors as Record<string, unknown>)) {
    if (Array.isArray(value) && value.length > 0 && value[0]) {
      return `${value[0]}`;
    }

    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }

  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

export function getApiErrorInfo(error: unknown): ErrorInfo {
  const axiosError = error as AxiosError;
  const status = axiosError?.response?.status ?? null;
  const data = axiosError?.response?.data ?? null;
  const record = isRecord(data) ? data : null;
  const validationMessage = getValidationMessage(data);

  let message = 'Не удалось выполнить запрос.';

  if (typeof record?.text === 'string' && record.text.trim().length > 0) {
    message = record.text;
  } else if (validationMessage) {
    message = validationMessage;
  } else if (typeof data === 'string' && data.trim().length > 0) {
    message = data;
  } else if (typeof record?.message === 'string' && record.message.trim().length > 0) {
    message = record.message;
  } else if (typeof axiosError?.message === 'string' && axiosError.message.trim().length > 0) {
    message = axiosError.message;
  }

  return {
    status,
    data,
    message,
    isNetwork: axiosError?.code === 'ERR_NETWORK',
  };
}

export function getAuthErrorMessage(
  error: unknown,
  fallbackMessage: string = 'Не удалось выполнить вход.'
): string {
  const info = getApiErrorInfo(error);

  if (['ECONNABORTED', 'ETIMEDOUT'].includes((error as AxiosError)?.code ?? '')) {
    return 'Сервер не ответил вовремя. Попробуйте ещё раз.';
  }

  if (info.isNetwork) {
    return 'Не удалось подключиться к серверу.';
  }

  if (info.status === 408 || (info.status !== null && info.status >= 500 && info.status < 600)) {
    return 'Сервис временно недоступен. Попробуйте ещё раз чуть позже.';
  }

  if (info.status === 401) {
    return 'Неверный логин или пароль.';
  }

  if (info.status === 419) {
    return 'Сессия истекла. Обновите страницу и попробуйте снова.';
  }

  if (info.status === 422) {
    return info.message || 'Проверьте корректность введенных данных.';
  }

  if (info.status === 429) {
    const { retryAfter } = getAuthSecurityState(error);
    const generic = /^(too many (attempts|requests)\.?|request failed with status code 429)$/i.test(
      info.message.trim()
    );

    if (!generic && info.message !== 'Не удалось выполнить запрос.') {
      return info.message;
    }

    return retryAfter > 0
      ? `Слишком много попыток. Повторите через ${retryAfter} с.`
      : 'Слишком много попыток. Попробуйте позже.';
  }

  return info.message || fallbackMessage;
}

export function getAuthSecurityState(error: unknown): {
  captchaRequired?: boolean;
  retryAfter: number;
} {
  const axiosError = error as AxiosError;
  const data = axiosError?.response?.data;
  const record = isRecord(data) ? data : null;
  const captchaRequired = record?.captcha_required;
  const header = axiosError?.response?.headers?.['retry-after'];
  const headerRetryAfter =
    typeof header === 'string' && !Number.isFinite(Number(header))
      ? (Date.parse(header) - Date.now()) / 1000
      : Number(header ?? 0);
  const payloadRetryAfter = Number(record?.retry_after ?? 0);
  const retryAfter = Math.max(
    0,
    Math.ceil(
      Number.isFinite(payloadRetryAfter) && payloadRetryAfter > 0
        ? payloadRetryAfter
        : Number.isFinite(headerRetryAfter)
          ? headerRetryAfter
          : 0
    )
  );

  return {
    ...(typeof captchaRequired === 'boolean' ? { captchaRequired } : {}),
    retryAfter,
  };
}
