import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAndValidateRemoteConfig, validateRemoteDatabaseUrl } from '../src/db/migrateRemote.js';

const tempDirs: string[] = [];

function createTempEnvFile(content: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'tomato-remote-test-'));
  tempDirs.push(dir);
  const filePath = path.join(dir, '.env.neon.local');
  writeFileSync(filePath, content, 'utf8');
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Remote Migration Safety', () => {
  it('rejects missing remote environment file', () => {
    expect(() => loadAndValidateRemoteConfig('/nonexistent/.env.neon.local')).toThrow(
      /Remote environment file not found/,
    );
  });

  it('rejects missing DIRECT_DATABASE_URL without falling back to process.env', () => {
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL =
      'postgresql://user:secret@ep-abc.ap-southeast-1.aws.neon.tech/neondb';
    try {
      const filePath = createTempEnvFile('DIRECT_DATABASE_URL=\nDB_SSL=true\n');
      expect(() => loadAndValidateRemoteConfig(filePath)).toThrow(
        /DIRECT_DATABASE_URL must be set/,
      );
    } finally {
      process.env.DATABASE_URL = prevDbUrl;
    }
  });

  it('rejects malformed URLs, non-postgres schemes, and missing database names', () => {
    expect(() => validateRemoteDatabaseUrl('not-a-url')).toThrow(/not a valid URL/);
    expect(() => validateRemoteDatabaseUrl('mysql://u:p@ep-abc.aws.neon.tech/db')).toThrow(
      /postgres:\/\/ or postgresql:\/\//,
    );
    expect(() => validateRemoteDatabaseUrl('postgresql://u:p@ep-abc.aws.neon.tech/')).toThrow(
      /must specify a database name/,
    );
  });

  it('rejects localhost, loopback, and test database targets', () => {
    expect(() => validateRemoteDatabaseUrl('postgresql://u:p@127.0.0.1:5434/tomato_live')).toThrow(
      /localhost or loopback/,
    );
    expect(() => validateRemoteDatabaseUrl('postgresql://u:p@localhost:5432/tomato_live')).toThrow(
      /localhost or loopback/,
    );
    expect(() =>
      validateRemoteDatabaseUrl('postgresql://u:p@ep-abc.aws.neon.tech/tomato_live_test'),
    ).toThrow(/test database/);
  });

  it('rejects pooled Neon hosts (-pooler)', () => {
    expect(() =>
      validateRemoteDatabaseUrl(
        'postgresql://u:p@ep-cool-darkness-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
      ),
    ).toThrow(/-pooler/);
  });

  it('rejects insecure SSL modes and DB_SSL=false without leaking secrets', () => {
    const secret = 'super-secret-password-999';
    for (const mode of ['disable', 'no-verify']) {
      try {
        validateRemoteDatabaseUrl(
          `postgresql://user:${secret}@ep-cool-darkness.ap-southeast-1.aws.neon.tech/neondb?sslmode=${mode}`,
        );
        expect.unreachable('Expected insecure sslmode error');
      } catch (err) {
        const msg = (err as Error).message;
        expect(msg).toMatch(/insecure sslmode/);
        expect(msg).not.toContain(secret);
      }
    }

    const filePath = createTempEnvFile(
      'DIRECT_DATABASE_URL=postgresql://u:p@ep-abc.ap-southeast-1.aws.neon.tech/neondb?sslmode=require\nDB_SSL=false\n',
    );
    expect(() => loadAndValidateRemoteConfig(filePath)).toThrow(/DB_SSL cannot be false/);
  });

  it('accepts a valid synthetic direct Neon URL', () => {
    const filePath = createTempEnvFile(
      'DIRECT_DATABASE_URL=postgresql://u:p@ep-cool-darkness.ap-southeast-1.aws.neon.tech/neondb?sslmode=require\nDB_SSL=true\n',
    );
    const { config } = loadAndValidateRemoteConfig(filePath);
    expect(config.DB_SSL).toBe('true');
  });

  it('strips sslmode from pool connectionString and sets rejectUnauthorized: true', async () => {
    const { buildPoolConfig } = await import('../src/db/pool.js');
    const { parseEnv } = await import('../src/config/env.js');
    const cfg = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL:
        'postgresql://u:p@ep-cool-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
      JWT_SECRET: 'a-very-secure-production-secret-at-least-32-chars',
      DB_SSL: 'true',
    });
    const poolCfg = buildPoolConfig(cfg);
    expect(poolCfg.connectionString).not.toContain('sslmode=');
    expect(poolCfg.ssl).toEqual({ rejectUnauthorized: true });
  });
});
