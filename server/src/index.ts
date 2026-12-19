import { config } from './config/env';
import { openDatabase } from './db/database';
import { runMigrations } from './db/migrate';
import { createApp } from './app';
import { logger, setLogSink } from './utils/logger';

async function main(): Promise<void> {
  logger.info('PostQueue V3 starting...');

  const ctx = openDatabase(config.dbPath, config.backupDir);

  setLogSink({
    addActivityLog: (level, message, itemId, meta, accountId) => {
      try {
        ctx.raw
          .prepare(
            'INSERT INTO activity_logs (level, message, item_id, meta, account_id) VALUES (?, ?, ?, ?, ?)'
          )
          .run(level, message, itemId ?? null, meta ? JSON.stringify(meta) : null, accountId ?? null);
      } catch {
        // non-fatal
      }
    },
  });

  const migration = await runMigrations(ctx.raw, config.backupDir, {
    encryptionKey: config.tokenEncryptionKey,
    defaultAdminUsername: config.adminUsername,
    defaultAdminPassword: config.adminPassword,
    defaultTimezone: config.defaultTimezone,
  });

  if (migration.isUpgradeFromV2) {
    logger.info('Upgraded PostQueue v2 database to V3', null, {
      backupPath: migration.backupPath,
      postCounts: migration.postCounts,
      tokensVerified: migration.tokensVerified,
    });
  }

  const { app, services } = createApp(ctx.raw, {
    backupDir: config.backupDir,
    tmpDir: config.tmpDir,
  });

  const recovery = await services.publishing.recoverOnStartup(config.overduePostPolicy);
  if (recovery.resumedPublishing || recovery.overdueHandled) {
    logger.info('Startup publishing recovery complete', null, recovery);
  }

  services.workers.start();

  const server = app.listen(config.port, () => {
    logger.info(`PostQueue V3 listening on ${config.appUrl} (port ${config.port})`);
  });

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal} — shutting down gracefully...`);
    await services.workers.stop();
    server.close(() => {
      ctx.close();
      process.exit(0);
    });
    setTimeout(() => {
      ctx.close();
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
