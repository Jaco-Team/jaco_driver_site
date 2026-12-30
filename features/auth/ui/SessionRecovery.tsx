import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Button from '@mui/material/Button';
import Snackbar from '@mui/material/Snackbar';
import { logoutAndClearSession } from '@/features/auth/model/logoutSession';
import { useAuthStore } from '@/features/auth/model/auth.store';

export function SessionRecovery({
  fontSize,
  compact = false,
}: {
  fontSize: number;
  compact?: boolean;
}) {
  const router = useRouter();
  const problem = useAuthStore((s) => s.checkProblem);
  const busy = useAuthStore((s) => s.isSubmitting || s.isSessionRefreshing);
  const [now, setNow] = useState(() => Date.now());
  const retryAt = problem?.retryAt ?? 0;
  const seconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const size = Math.min(22, Math.max(12, fontSize));

  useEffect(() => {
    if (!retryAt) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(() => {
      update();
      if (Date.now() >= retryAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  if (!problem) return null;
  const retry = (
    <Button
      variant={compact ? 'text' : 'contained'}
      color={compact ? 'inherit' : 'primary'}
      disabled={busy || seconds > 0}
      sx={{ minHeight: 44, fontSize: size }}
      onClick={() => void useAuthStore.getState().retryCheck()}
    >
      {busy ? 'Проверяем…' : seconds ? `Повтор через ${seconds} с` : 'Повторить проверку'}
    </Button>
  );

  if (compact) {
    return (
      <Snackbar
        open
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        sx={{ mt: 'calc(56px + env(safe-area-inset-top))' }}
        message={
          <span role="status" style={{ fontSize: size }}>
            Не удалось проверить сессию
          </span>
        }
        action={retry}
      />
    );
  }

  const pending = problem.stage === 'login_profile' || problem.stage === 'sso_profile';
  const cancel = async () => {
    if (pending) useAuthStore.getState().cancelPendingLogin();
    else await logoutAndClearSession();
    if (router.pathname !== '/auth') void router.replace('/auth');
  };
  return (
    <main className="session-loading">
      <h1 className="session-loading__text" style={{ fontSize: size + 4 }}>
        Не удалось проверить вход
      </h1>
      <p className="session-loading__text" role="status" style={{ fontSize: size }}>
        Попробуйте ещё раз. Данные для входа заново вводить не нужно.
      </p>
      {retry}
      <Button color="inherit" sx={{ minHeight: 44, fontSize: size }} onClick={cancel}>
        {pending ? 'Отменить вход' : 'Выйти из аккаунта'}
      </Button>
    </main>
  );
}
