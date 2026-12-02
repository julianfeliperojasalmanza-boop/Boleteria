import http from 'node:http';
import { config } from './config.js';
import { openDb } from './db.js';
import { Router, createHandler } from './lib/http.js';
import { authMiddleware } from './services/auth.js';
import { adminRoutes } from './routes/admin.js';
import { publicRoutes } from './routes/public.js';
import { registerJob, every } from './services/jobs.js';
import { sendEmailJob } from './services/email.js';
import { releaseExpiredHolds } from './services/inventory.js';
import { processRefundJob } from './services/refunds.js';
import { settleDueOrgs, processPendingPayouts } from './services/finance.js';
import { campaignSendJob, dispatchScheduledCampaigns } from './services/campaigns.js';
import { remindersJob, completeFinishedEvents } from './services/lifecycle.js';

let jobsRegistered = false;
export function registerJobs() {
  if (jobsRegistered) return;
  jobsRegistered = true;
  registerJob('send_email', sendEmailJob);
  registerJob('process_refund', processRefundJob);
  registerJob('campaign_send', campaignSendJob);
  registerJob('release_holds', () => releaseExpiredHolds());
  registerJob('settle_t1', () => settleDueOrgs());
  registerJob('process_payouts', () => { if (config.payments.provider === 'sandbox') processPendingPayouts(); });
  registerJob('dispatch_campaigns', () => dispatchScheduledCampaigns());
  registerJob('event_reminders', () => remindersJob());
  registerJob('complete_events', () => completeFinishedEvents());

  every('release_holds', 30e3);
  every('dispatch_campaigns', 60e3);
  every('event_reminders', 15 * 60e3);
  every('complete_events', 15 * 60e3);
  every('settle_t1', 60 * 60e3);
  every('process_payouts', 5 * 60e3);
}

export function createApp({ dbPath = config.dbPath } = {}) {
  openDb(dbPath);
  registerJobs();
  const router = new Router();
  router.use(authMiddleware);
  publicRoutes(router);
  adminRoutes(router);
  return http.createServer(createHandler(router));
}
