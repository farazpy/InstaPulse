-- InstaPulse MySQL 8.0+ Production Schema (Backward-Compatible Dual Auth Migration)
-- Stores Instagram accounts (Official Meta Graph API OAuth + Private aiograpi),
-- AES-256-GCM encrypted session/token envelopes, account-isolated task queues,
-- keyword automation rules, webhook events, and immutable operation activity logs.

CREATE DATABASE IF NOT EXISTS instapulse
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE instapulse;

CREATE TABLE IF NOT EXISTS instagram_accounts (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    username VARCHAR(64) NOT NULL,
    full_name VARCHAR(120) NOT NULL DEFAULT '',
    avatar_url VARCHAR(512) NOT NULL DEFAULT '',
    followers INT UNSIGNED NOT NULL DEFAULT 0,
    following INT UNSIGNED NOT NULL DEFAULT 0,
    posts_count INT UNSIGNED NOT NULL DEFAULT 0,
    status ENUM(
        'authorized',
        'two_factor_required',
        'challenge_required',
        'session_expired',
        'rate_limited'
    ) NOT NULL DEFAULT 'authorized',
    auth_provider ENUM('official_meta', 'aiograpi') NOT NULL DEFAULT 'aiograpi',
    ig_user_id VARCHAR(64) NOT NULL DEFAULT '',
    account_type VARCHAR(32) NOT NULL DEFAULT 'PERSONAL',
    granted_scopes VARCHAR(512) NOT NULL DEFAULT '',
    proxy_url VARCHAR(256) NOT NULL DEFAULT '',
    device_model VARCHAR(120) NOT NULL DEFAULT 'OnePlus 9 Pro (Android 13; 480dpi)',
    encrypted_session TEXT NOT NULL COMMENT 'AES-256-GCM IV + AuthTag + Ciphertext hex of Official Meta OAuth token or aiograpi cl.get_settings()',
    session_valid_until DATETIME NOT NULL,
    concurrency_limit TINYINT UNSIGNED NOT NULL DEFAULT 2,
    rate_limit_remaining SMALLINT UNSIGNED NOT NULL DEFAULT 180,
    challenge_type VARCHAR(64) NOT NULL DEFAULT 'none',
    last_sync_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_owner_username_provider (owner_id, username, auth_provider),
    INDEX idx_owner_status (owner_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Backward-compatible migration for existing databases
ALTER TABLE instagram_accounts
    ADD COLUMN IF NOT EXISTS auth_provider ENUM('official_meta', 'aiograpi') NOT NULL DEFAULT 'aiograpi',
    ADD COLUMN IF NOT EXISTS ig_user_id VARCHAR(64) NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS account_type VARCHAR(32) NOT NULL DEFAULT 'PERSONAL',
    ADD COLUMN IF NOT EXISTS granted_scopes VARCHAR(512) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS account_tasks (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    account_id VARCHAR(128) NOT NULL,
    account_username VARCHAR(64) NOT NULL,
    operation_type ENUM(
        'validate_session',
        'sync_profile',
        'update_bio',
        'publish_media',
        'fetch_insights',
        'warm_session',
        'follow_target',
        'refresh_token',
        'reply_comment',
        'send_dm'
    ) NOT NULL,
    target_handle VARCHAR(256) NOT NULL DEFAULT '',
    status ENUM(
        'queued',
        'running',
        'rate_limited_backoff',
        'completed',
        'failed'
    ) NOT NULL DEFAULT 'queued',
    progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
    retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
    max_retries TINYINT UNSIGNED NOT NULL DEFAULT 3,
    error_message VARCHAR(512) NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_tasks_account FOREIGN KEY (account_id)
        REFERENCES instagram_accounts(id) ON DELETE CASCADE,
    INDEX idx_account_queue (account_id, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meta_automation_rules (
    id VARCHAR(128) PRIMARY KEY,
    account_id VARCHAR(128) NOT NULL,
    account_username VARCHAR(64) NOT NULL,
    name VARCHAR(120) NOT NULL,
    trigger_type ENUM('comment_keyword', 'dm_keyword') NOT NULL,
    keywords_json JSON NOT NULL,
    action_type ENUM('public_comment_reply', 'comment_to_dm_private_reply', 'dm_auto_reply') NOT NULL,
    reply_template VARCHAR(1000) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    triggered_count INT UNSIGNED NOT NULL DEFAULT 0,
    last_triggered_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_logs (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    account_id VARCHAR(128) NOT NULL,
    account_username VARCHAR(64) NOT NULL,
    category ENUM(
        'auth',
        'session_vault',
        'task_queue',
        'challenge',
        'rate_limit',
        'meta_oauth',
        'webhook'
    ) NOT NULL,
    severity ENUM('info', 'success', 'warning', 'error') NOT NULL DEFAULT 'info',
    message VARCHAR(512) NOT NULL,
    metadata VARCHAR(512) NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_owner_created (owner_id, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
