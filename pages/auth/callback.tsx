import { useEffect, useRef } from 'react';

import { useRouter } from 'next/navigation';

import Grid from '@mui/material/Grid';
import CircularProgress from '@mui/material/CircularProgress';

import Meta from '@/components/meta';
import { exchangeSsoLoginCode } from '@/features/auth/api/auth.api';
import { checkProfile, failureReason } from '@/features/auth/model/checkProfile';
import { reportSessionEvent } from '@/features/auth/model/sessionDiagnostics';
import { startSsoAttempt, useAuthStore } from '@/features/auth/model/auth.store';
import { getApiErrorInfo } from '@/shared/api/errors';
import { log } from '@/components/analytics';

import { roboto } from '@/shared/ui/Font';

export default function AuthCallbackPage() {
  const router = useRouter();

  const callback = useRef<URLSearchParams | null>(null);
  useEffect(() => {
    let cancelled = false;
    const valid = startSsoAttempt();
    const current = () => !cancelled && valid();
    callback.current ??= new URLSearchParams(window.location.search);
    const params = callback.current;
    window.history.replaceState({}, '', window.location.pathname);

    const finish = async () => {
      // Не обмениваем одноразовый код в отменённом эффекте StrictMode.
      if (!current()) return;
      const loginCode = params.get('login_code');
      params.delete('login_code');
      if (params.get('status') !== 'success' || !loginCode) {
        reportSessionEvent('sso', 'invalid_callback');
        log('auth_sso_callback_fail', 'Ошибка SSO авторизации');
        useAuthStore.getState().setUnauthorized('sso');
        router.replace('/auth?error=sso_failed', { scroll: false });
        return;
      }

      let token: string | undefined;
      try {
        token = await exchangeSsoLoginCode(loginCode);
        if (!current()) return;
        const me = await checkProfile('sso_profile', current, token);
        if (!me || !current()) return;
        useAuthStore.getState().setAuthenticated({ ...me, token });
      } catch (error) {
        if (!current()) return;
        const reason = failureReason(error);
        const { status } = getApiErrorInfo(error);
        if (!token) reportSessionEvent('sso', reason, status);
        if (reason === 'temporary' || reason === 'network' || reason === 'rate_limit') {
          if (token) {
            useAuthStore.getState().deferLogin(token, 'sso_profile', error);
            router.replace('/auth', { scroll: false });
            return;
          }
        } else {
          useAuthStore.getState().setUnauthorized('sso');
        }
        log('auth_sso_callback_fail', 'Ошибка SSO авторизации', { status: status || 'unknown' });
        router.replace('/auth?error=sso_failed', { scroll: false });
        return;
      }
      log('auth_sso_callback_success', 'Успешная SSO авторизация');
      router.replace('/list_orders', { scroll: false });
    };

    void Promise.resolve().then(finish);
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <Meta title="SSO авторизация">
      <Grid
        container
        className={`auth ${roboto.variable}`}
        sx={{
          justifyContent: 'center',
        }}
      >
        <Grid size={{ xs: 12, md: 8, lg: 5 }}>
          <section
            className="auth__panel auth__panel--solo"
            style={{ alignItems: 'center', justifyContent: 'center', gap: 16 }}
          >
            <CircularProgress />
            <h2 className="auth__panelTitle" style={{ marginBottom: 0 }}>
              Завершаем вход
            </h2>
            <p className="auth__panelText" style={{ textAlign: 'center', maxWidth: 360 }}>
              Проверяем авторизацию и перенаправляем в приложение.
            </p>
          </section>
        </Grid>
      </Grid>
    </Meta>
  );
}
