import { finishOwner, setFinishOwner } from '@/entities/order/model/pendingFinishes';
import { createWithEqualityFn } from 'zustand/traditional';
import { shallow } from 'zustand/shallow';
import { useOrdersStore } from '@/entities/order/model/order.store';

import { loginToken } from '@/features/auth/api/auth.api';
import { getApiErrorInfo, getAuthErrorMessage, getAuthSecurityState } from '@/shared/api/errors';
import {
  AUTH_TOKEN_STORAGE_KEY,
  clearAuthToken,
  getAuthToken,
  setAuthToken,
} from '@/shared/api/token';
import { clearOfflineCache, readOfflineCache } from '@/shared/lib/offline/cache';
import { isAppOnline, markAppOffline } from '@/features/offline/model/connectivity.store';
import type { User } from '@/shared/api/types';
import { checkProfile, failureReason, retryAt, type CheckStage } from './checkProfile';
import { reportSessionEvent } from './sessionDiagnostics';

type LoginStage = 'login_profile' | 'sso_profile';
type CheckProblem = { stage: CheckStage; retryAt: number };
let loginGeneration = 0;
// Только в памяти текущей вкладки, пока пользователь решает, повторять ли проверку.
let pendingLogin: { token: string; stage: LoginStage } | null = null;

export interface AuthSession {
  isAuth: boolean | 'load';
  token: string;
  user: User | null;
}

interface AuthResult extends AuthSession {
  st: boolean | 'load';
  text?: string;
  status?: number | null;
  captcha_required?: boolean;
  retry_after?: number;
}

interface AuthState {
  isSubmitting: boolean;
  isLoggingOut: boolean;
  isSessionRefreshing: boolean;
  loginErr: string;
  authNotice: string | null;
  checkProblem: CheckProblem | null;
  session: AuthSession;
}

interface AuthActions {
  setLoginErr: (err: string) => void;
  setAuthNotice: (message: string | null) => void;
  setAuthenticated: (user: User) => void;
  beginLogout: () => void;
  setUnauthorized: (cause?: 'manual' | 'sso') => void;
  deferLogin: (token: string, stage: LoginStage, error: unknown) => void;
  retryCheck: () => Promise<void>;
  cancelPendingLogin: () => void;
  login: (login: string, pwd: string, captchaToken?: string) => Promise<AuthResult>;
  refreshSession: (stage?: 'startup' | 'reconnect' | 'refresh') => Promise<AuthResult>;
}

type AuthStore = AuthState & AuthActions;

const EXPLICIT_UNAUTHORIZED_STORAGE_KEY = 'jaco_driver_explicit_unauthorized';
let sessionGeneration = 0;

export function startSsoAttempt() {
  useAuthStore.getState().cancelPendingLogin();
  const attempt = ++loginGeneration;
  return () => attempt === loginGeneration && !useAuthStore.getState().isLoggingOut;
}

export function cancelStaleLogin(event: StorageEvent) {
  if (
    event.key !== null &&
    event.key !== AUTH_TOKEN_STORAGE_KEY &&
    event.key !== EXPLICIT_UNAUTHORIZED_STORAGE_KEY
  )
    return;
  if (pendingLogin) useAuthStore.getState().cancelPendingLogin();
}

function sessionFromUser(user: User, token?: string | null): AuthSession {
  const owner = user?.user_id ?? user?.id ?? user?.login;
  setFinishOwner(owner == null ? null : String(owner));
  const resolvedToken = `${token ?? user?.token ?? getAuthToken() ?? ''}`.trim();

  return {
    isAuth: true,
    token: resolvedToken,
    user: {
      ...user,
      token: resolvedToken || user?.token,
      id: user?.id ?? user?.user_id ?? undefined,
    },
  };
}

function unauthorizedSession(): AuthSession {
  return {
    isAuth: false,
    token: '',
    user: null,
  };
}

function resetOrderStatusFilter(): void {
  useOrdersStore.getState().setTypeDop([]);
  useOrdersStore.setState({ is_showModalTypeDop: false });
}

function resetStatusFilterForSession(
  previous: AuthSession,
  next: AuthSession,
  freshLogin = false,
  storedOwner: string | null = null
): void {
  const previousOwner =
    previous.user?.user_id ?? previous.user?.id ?? previous.user?.login ?? storedOwner;
  const nextOwner = next.user?.user_id ?? next.user?.id ?? next.user?.login;
  const accountChanged =
    previousOwner != null && nextOwner != null && String(previousOwner) !== String(nextOwner);

  // Initial session verification is not a new login: preserve the saved filter.
  if (freshLogin || previous.isAuth === false || accountChanged) {
    resetOrderStatusFilter();
  }
  if (accountChanged) {
    clearOfflineCache();
  }
}

function hasOfflineSnapshot(): boolean {
  const cached = readOfflineCache();
  return Boolean(cached?.orders || cached?.settings);
}

function initialSession(): AuthSession {
  if (readExplicitUnauthorized()) {
    return unauthorizedSession();
  }

  return { isAuth: 'load', token: '', user: null };
}

function readExplicitUnauthorized(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    return window.localStorage.getItem(EXPLICIT_UNAUTHORIZED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function setExplicitUnauthorized(value: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    if (value) {
      window.localStorage.setItem(EXPLICIT_UNAUTHORIZED_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(EXPLICIT_UNAUTHORIZED_STORAGE_KEY);
    }
  } catch {}
}

function currentAuthResult(state: AuthStore, st: boolean | 'load', text?: string): AuthResult {
  return {
    st,
    isAuth: state.session.isAuth,
    token: state.session.token,
    user: state.session.user,
    text,
  };
}

export const useAuthStore = createWithEqualityFn<AuthStore>(
  (set, get) => ({
    isLoggingOut: false,
    isSubmitting: false,
    isSessionRefreshing: false,
    loginErr: '',
    authNotice: null,
    session: initialSession(),
    checkProblem: null,

    setLoginErr: (err: string) => {
      set({ loginErr: err });
    },

    setAuthNotice: (message: string | null) => {
      set({ authNotice: message });
    },

    setAuthenticated: (user: User) => {
      sessionGeneration += 1;
      loginGeneration += 1;
      pendingLogin = null;
      const previousOwner = finishOwner();
      if (user.token) setAuthToken(user.token);
      const session = sessionFromUser(user);
      resetStatusFilterForSession(get().session, session, true, previousOwner);
      setExplicitUnauthorized(false);
      set({
        session,
        authNotice: null,
        isSessionRefreshing: false,
        isSubmitting: false,
        loginErr: '',
        checkProblem: null,
      });
    },

    beginLogout: () => {
      sessionGeneration += 1;
      loginGeneration += 1;
      pendingLogin = null;
      set({
        isLoggingOut: true,
        isSubmitting: true,
        isSessionRefreshing: false,
        checkProblem: null,
      });
    },

    setUnauthorized: (cause = 'manual') => {
      if (cause === 'manual') reportSessionEvent('logout', 'manual');
      sessionGeneration += 1;
      loginGeneration += 1;
      pendingLogin = null;
      resetOrderStatusFilter();
      setExplicitUnauthorized(true);
      setFinishOwner(null);
      clearAuthToken();
      clearOfflineCache();
      set({
        session: unauthorizedSession(),
        isLoggingOut: false,
        isSessionRefreshing: false,
        isSubmitting: false,
        checkProblem: null,
      });
    },

    deferLogin: (token, stage, error) => {
      sessionGeneration += 1;
      loginGeneration += 1;
      pendingLogin = { token, stage };
      set({
        isSubmitting: false,
        isSessionRefreshing: false,
        checkProblem: { stage, retryAt: retryAt(error) },
      });
    },

    cancelPendingLogin: () => {
      if (!pendingLogin) return;
      loginGeneration += 1;
      pendingLogin = null;
      set({ checkProblem: null, isSubmitting: false, loginErr: '' });
    },

    retryCheck: async () => {
      const problem = get().checkProblem;
      if (
        !problem ||
        Date.now() < problem.retryAt ||
        get().isSessionRefreshing ||
        get().isSubmitting
      )
        return;
      const candidate = pendingLogin;
      if (!candidate) {
        await get().refreshSession();
        return;
      }
      const attempt = loginGeneration;
      const current = () => pendingLogin === candidate && attempt === loginGeneration;
      set({ isSubmitting: true });
      try {
        const me = await checkProfile(candidate.stage, current, candidate.token);
        if (!me || !current()) return;
        reportSessionEvent(candidate.stage, 'recovered');
        get().setAuthenticated({ ...me, token: candidate.token });
      } catch (error) {
        if (!current()) return;
        const reason = failureReason(error);
        if (reason === 'rejected' || reason === 'failed') {
          pendingLogin = null;
          set({
            checkProblem: null,
            isSubmitting: false,
            loginErr: 'Не удалось подтвердить вход. Войдите ещё раз.',
          });
        } else {
          get().deferLogin(candidate.token, candidate.stage, error);
        }
      }
    },

    login: async (login: string, pwd: string, captchaToken = '') => {
      if (get().isSubmitting) {
        return currentAuthResult(get(), false, 'Уже выполняется вход');
      }

      sessionGeneration += 1;
      const attempt = ++loginGeneration;
      const current = () => attempt === loginGeneration;
      pendingLogin = null;
      set({ isSubmitting: true, isSessionRefreshing: false, checkProblem: null });
      let candidate: string | undefined;
      try {
        const loginResult = await loginToken(login, pwd, 'test', captchaToken);
        if (!current()) return currentAuthResult(get(), false);
        candidate = loginResult.token;
        if (!candidate) throw new Error('Сервер не подтвердил вход.');
        const me = await checkProfile('login_profile', current, candidate);
        if (!me || !current()) return currentAuthResult(get(), false);
        get().setAuthenticated({ ...me, token: candidate });
        return currentAuthResult(get(), true, '');
      } catch (error) {
        if (!current()) return currentAuthResult(get(), false);
        const errorInfo = getApiErrorInfo(error);
        const reason = failureReason(error);
        if (!candidate) reportSessionEvent('login', reason, errorInfo.status);
        if (reason === 'temporary' || reason === 'network' || reason === 'rate_limit') {
          if (candidate) {
            get().deferLogin(candidate, 'login_profile', error);
            return currentAuthResult(get(), 'load');
          }
          const message = getAuthErrorMessage(error);
          const security = getAuthSecurityState(error);
          set({ isSubmitting: false, loginErr: message });
          return {
            ...currentAuthResult(get(), false, message),
            status: errorInfo.status,
            captcha_required: security.captchaRequired ?? false,
            retry_after: security.retryAfter,
          };
        }
        const security = getAuthSecurityState(error);
        const captchaRequired = Boolean(
          (errorInfo.data as { captcha_required?: unknown } | null)?.captcha_required
        );
        const errorText = getAuthErrorMessage(error);
        const authData = unauthorizedSession();
        const result = {
          st: false,
          ...authData,
          text: errorText,
          status: errorInfo.status,
          captcha_required: captchaRequired,
          retry_after: security.retryAfter,
        };

        sessionGeneration += 1;
        setExplicitUnauthorized(true);
        clearAuthToken();
        set({
          isSubmitting: false,
          isSessionRefreshing: false,
          loginErr: errorText,
          session: authData,
        });

        return result;
      }
    },

    refreshSession: async (stage = 'refresh') => {
      if (pendingLogin || get().isLoggingOut) {
        return currentAuthResult(get(), 'load');
      }
      const requestToken = getAuthToken();
      if (get().session.isAuth === false || readExplicitUnauthorized() || !requestToken?.trim()) {
        reportSessionEvent(stage, readExplicitUnauthorized() ? 'explicit' : 'no_token');
        sessionGeneration += 1;
        const authData = unauthorizedSession();
        set({ session: authData, isSessionRefreshing: false, checkProblem: null });
        return {
          st: false,
          ...authData,
          text: 'Не авторизован',
        };
      }

      if ((get().checkProblem?.retryAt ?? 0) > Date.now()) return currentAuthResult(get(), 'load');
      const trimmedToken = requestToken.trim();

      if (!isAppOnline() && trimmedToken) {
        markAppOffline();
        const current = get().session;
        const authData: AuthSession = {
          isAuth: true,
          token: trimmedToken,
          user: current.user,
        };
        set({ session: authData, isSessionRefreshing: false, checkProblem: null });
        return {
          st: true,
          ...authData,
          text: 'Нет интернета',
          status: null,
        };
      }

      if (get().isSessionRefreshing) {
        return currentAuthResult(get(), 'load');
      }

      const requestGeneration = ++sessionGeneration;
      const isCurrentRequest = () =>
        requestGeneration === sessionGeneration &&
        getAuthToken() === requestToken &&
        !readExplicitUnauthorized();
      const currentResult = () => currentAuthResult(get(), get().session.isAuth);

      if (get().session.isAuth === 'load' && trimmedToken && hasOfflineSnapshot()) {
        set({
          isSessionRefreshing: true,
          session: {
            isAuth: true,
            token: trimmedToken,
            user: get().session.user,
          },
        });
      } else {
        set({ isSessionRefreshing: true });
      }

      try {
        const storedOwner = finishOwner();
        const me = await checkProfile(stage, isCurrentRequest);
        if (!me || !isCurrentRequest()) return currentResult();
        if (get().checkProblem) reportSessionEvent(stage, 'recovered');
        const authData = sessionFromUser(me, requestToken);
        resetStatusFilterForSession(get().session, authData, false, storedOwner);
        const result = {
          st: true,
          ...authData,
          text: '',
        };

        setExplicitUnauthorized(false);
        set({ session: authData, checkProblem: null });

        return result;
      } catch (error) {
        if (!isCurrentRequest()) return currentResult();
        const errorInfo = getApiErrorInfo(error);
        const status = errorInfo.status;
        const token = requestToken.trim();

        const reason = failureReason(error);
        if (reason === 'temporary' || reason === 'rate_limit') {
          // Не повышаем неподтверждённую сессию до авторизованной и не сбрасываем открытую.
          set({ checkProblem: { stage, retryAt: retryAt(error) } });
          return {
            ...currentAuthResult(get(), 'load', 'Временная ошибка проверки сессии.'),
            status,
          };
        }

        if (reason === 'network' && token) {
          markAppOffline();
          const current = get().session;
          const authData: AuthSession = {
            isAuth: true,
            token,
            user: current.user,
          };

          set({ session: authData, checkProblem: null });

          return {
            st: true,
            ...authData,
            text: 'Нет интернета',
            status,
          };
        }

        const isUnauthorized = reason === 'rejected';
        const errorText = isUnauthorized
          ? 'Не авторизован'
          : getAuthErrorMessage(error, 'Не удалось проверить сессию.');
        const authData = unauthorizedSession();
        const result = {
          st: false,
          ...authData,
          text: errorText,
          status,
        };

        setExplicitUnauthorized(isUnauthorized);

        if (isUnauthorized) {
          resetOrderStatusFilter();
          setFinishOwner(null);
          clearAuthToken();
          clearOfflineCache();
        }

        set({ session: authData, checkProblem: null });

        return result;
      } finally {
        if (requestGeneration === sessionGeneration) {
          set({ isSessionRefreshing: false });
        }
      }
    },
  }),
  shallow
);

export function useSession(): AuthSession {
  return useAuthStore((state) => state.session);
}
