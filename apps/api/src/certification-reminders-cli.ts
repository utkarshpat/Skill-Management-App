import { SqlCertificationReminders } from './modules/skills/certification-reminders.js';
import { SqlAnnouncementRetention } from './modules/announcements/announcement-retention.js';
import { closeRuntimeDatabase } from './shared/database.js';
import { errorType, logEvent } from './shared/logger.js';
try {
  const account = process.env.ACCESS_ACCOUNT_ID;
  if (!account) throw Error('Scheduled account configuration is required.');
  const reminders = new SqlCertificationReminders(account);
  const jobs = [
    {
      event: 'certification.reminders.completed',
      run: () => reminders.run(),
    },
    {
      event: 'skill.staleness-reminders.completed',
      run: () => reminders.runSkillStaleness(),
    },
    {
      event: 'announcements.retention.completed',
      run: () => new SqlAnnouncementRetention(account).run(true),
    },
  ];
  const results = await Promise.allSettled(jobs.map(job => job.run()));
  results.forEach((result, index) => {
    if (result.status === 'fulfilled')
      console.info(JSON.stringify({ event: jobs[index].event, ...result.value }));
    else {
      logEvent('error', jobs[index].event.replace('.completed', '.failed'), {
        errorType: errorType(result.reason),
      });
      process.exitCode = 1;
    }
  });
} catch (error) {
  logEvent('error', 'scheduled.jobs.failed', { errorType: errorType(error) });
  process.exitCode = 1;
} finally {
  try {
    await closeRuntimeDatabase();
  } catch (error) {
    logEvent('error', 'scheduled.database_close_failed', { errorType: errorType(error) });
    process.exitCode = 1;
  }
}
