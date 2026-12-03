/**
 * Scheduled function (SPEC §12.1): every hour (UTC) it reads each allowed
 * account's reminder settings and card forecast and sends a reminder where the
 * rule in src/core/reminders/reminders.js says so. Time zones are handled by
 * the rule, not the schedule, hence hourly.
 */
import { runReminders } from '../lib/reminders.mjs';
import { allowedUids, pushSender, pushStore } from '../lib/push-services.mjs';

export default async () => {
  const report = await runReminders({
    store: pushStore(process.env),
    send: pushSender(process.env),
    uids: allowedUids(process.env),
    now: Date.now(),
    log: (msg) => console.warn(msg),
  });
  console.warn(JSON.stringify(report));
  return new Response('ok');
};

export const config = { schedule: '@hourly' };
