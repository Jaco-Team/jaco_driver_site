import {
  SESSION_EVENT,
  sanitizeMonitoringEvent,
  selfHostedDsn,
  sessionFields,
  type SessionReason,
  type SessionStage,
} from '@/shared/lib/monitoring/sentry';

export type { SessionReason, SessionStage };

type Entry = NonNullable<ReturnType<typeof sessionFields>> & { at: number };

const STORAGE_KEY = 'jaco_driver_session_events';
const HISTORY_LIMIT = 12;
const WINDOW_MS = 60_000;
const SEND_LIMIT = 4;
let events: Entry[] | undefined;
let recentReports: Entry[] = [];

function readHistory(now: number): Entry[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > 4096) return [];
    const items: unknown = JSON.parse(raw);
    if (!Array.isArray(items)) return [];
    const result: Entry[] = [];
    for (const item of items.slice(-HISTORY_LIMIT)) {
      if (!Number.isSafeInteger(item?.at) || item.at < 0 || item.at > now) continue;
      const fields = sessionFields(item.stage, item.reason, item.status);
      if (fields) result.push({ at: item.at, ...fields });
    }
    return result;
  } catch {
    return [];
  }
}

function reportable({ stage, reason, status }: Entry) {
  if (stage === 'logout') return false;
  if (stage === 'login' && (status === 400 || status === 422)) return false;
  if (reason === 'rejected') return stage !== 'login';
  return ['temporary', 'network', 'rate_limit', 'failed', 'invalid_callback'].includes(reason);
}

async function send({ at, stage, reason, status }: Entry) {
  try {
    const dsn = selfHostedDsn(process.env.NEXT_PUBLIC_SENTRY_DSN);
    if (!dsn) return;
    const { getClient } = await import('@sentry/nextjs');
    const client = getClient();
    const options = client?.getOptions();
    if (!client || options?.dsn !== dsn || options.beforeSend !== sanitizeMonitoringEvent) return;
    client.captureEvent({
      logger: SESSION_EVENT,
      message: SESSION_EVENT,
      level: 'warning',
      // До фильтра SDK различаем события, затем beforeSend задаёт стабильную группу.
      fingerprint: [SESSION_EVENT, stage, reason, String(status), String(at)],
      tags: { stage, reason, status },
    });
  } catch {
    // Diagnostics must not interrupt session changes or report their own failures.
  }
}

export function reportSessionEvent(
  stage: SessionStage,
  reason: SessionReason,
  status?: number | null
): void {
  if (typeof window === 'undefined') return;
  const fields = sessionFields(stage, reason, status);
  if (!fields) return;
  const at = Date.now();
  const entry = { at, ...fields };
  if (!events) {
    events = readHistory(at);
    recentReports = events.filter(reportable);
  }
  const recent = (item: Entry) => item.at <= at && at - item.at < WINDOW_MS;
  const same = (item: Entry) =>
    item.stage === stage && item.reason === reason && item.status === entry.status;
  const last = events.at(-1);
  if (last && recent(last) && same(last)) return;
  events = [...events, entry].slice(-HISTORY_LIMIT);
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(events));
  } catch {
    // Keep the bounded in-memory history even if storage is disabled.
  }
  if (!reportable(entry)) return;
  recentReports = recentReports.filter(recent);
  if (recentReports.length >= SEND_LIMIT || recentReports.some(same)) return;
  recentReports.push(entry);
  void send(entry);
}
