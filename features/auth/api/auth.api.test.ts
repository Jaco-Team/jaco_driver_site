import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';

import { fetchMe, loginToken, exchangeSsoLoginCode } from './auth.api';
import { apiConfig, resolveApiSessionTimeoutMs } from '@/shared/api/config';
import { apiRoutes } from '@/shared/api/routes';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('@/shared/api/connector', () => ({
  connector: { rest: { get, post } },
}));

describe('session API', () => {
  it('uses the timeout configured for the current API origin', async () => {
    const user = { user_id: 7, name: 'Водитель' };
    get.mockResolvedValue(user);

    await expect(fetchMe()).resolves.toBe(user);

    expect(get).toHaveBeenCalledWith(apiRoutes.auth.me, { timeout: apiConfig.sessionTimeoutMs });
  });

  it('does not publish unverified tokens and uses only the candidate for profile lookup', async () => {
    const previous = localStorage.getItem('jaco_driver_auth_token');
    post.mockResolvedValueOnce({ token: 'candidate' }).mockResolvedValueOnce({ token: 'sso' });
    await loginToken('demo', 'demo');
    await exchangeSsoLoginCode('code');
    expect(localStorage.getItem('jaco_driver_auth_token')).toBe(previous);
    vi.mocked(axios.get).mockResolvedValueOnce({ data: { user_id: 7 } });
    await expect(fetchMe('candidate')).resolves.toEqual({ user_id: 7 });
    expect(axios.get).toHaveBeenCalledWith(
      apiRoutes.auth.me,
      expect.objectContaining({
        timeout: apiConfig.sessionTimeoutMs,
        baseURL: apiConfig.apiBaseUrl,
        withCredentials: false,
        headers: expect.objectContaining({ Authorization: 'Bearer candidate' }),
      })
    );
  });

  it.each([
    ['http://localhost:8080', 45_000],
    ['http://127.0.0.1:8080', 45_000],
    ['https://apidriver.jacochef.ru', 15_000],
  ])('resolves the session timeout for %s', (origin, timeout) => {
    expect(resolveApiSessionTimeoutMs(origin)).toBe(timeout);
  });
});
