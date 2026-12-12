-- InstaPulse MySQL 8.0+ Production Schema (Official Meta Instagram Graph API & Dual OAuth 2.0)
-- Stores Official Meta Instagram Business/Creator accounts (Instagram Login & Facebook Login),
-- AES-256-GCM encrypted 60-day long-lived OAuth 2.0 access tokens, async task queues,
-- keyword automation rules, real-time webhook events, and immutable operation activity logs.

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
        'session_expired',
        'rate_limited'
    ) NOT NULL DEFAULT 'authorized',
    auth_provider VARCHAR(32) NOT NULL DEFAULT 'official_meta',
    oauth_flow ENUM('instagram_login', 'facebook_login') NOT NULL DEFAULT 'instagram_login',
    ig_user_id VARCHAR(64) NOT NULL DEFAULT '',
    fb_page_id VARCHAR(64) NOT NULL DEFAULT '',
    account_type VARCHAR(32) NOT NULL DEFAULT 'BUSINESS',
    granted_scopes VARCHAR(512) NOT NULL DEFAULT '',
    encrypted_session TEXT NOT NULL COMMENT 'AES-256-GCM IV + AuthTag + Ciphertext hex of Official Meta OAuth 2.0 long-lived token',
    session_valid_until DATETIME NOT NULL,
    concurrency_limit TINYINT UNSIGNED NOT NULL DEFAULT 4,
    rate_limit_remaining SMALLINT UNSIGNED NOT NULL DEFAULT 200,
    last_sync_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_owner_username (owner_id, username),
    INDEX idx_owner_status (owner_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS account_tasks (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    account_id VARCHAR(128) NOT NULL,
    account_username VARCHAR(64) NOT NULL,
    operation_type ENUM(
        'validate_session',
        'sync_profile',
        'publish_media',
        'fetch_insights',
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

CREATE TABLE IF NOT EXISTS scheduled_posts (
    id VARCHAR(128) PRIMARY KEY,
    owner_id VARCHAR(128) NOT NULL,
    account_id VARCHAR(128) NOT NULL,
    account_username VARCHAR(64) NOT NULL,
    media_url VARCHAR(2000) NOT NULL,
    storage_message_id VARCHAR(64) NOT NULL DEFAULT '',
    caption TEXT NOT NULL,
    hashtags VARCHAR(1000) NOT NULL DEFAULT '',
    brand_tone VARCHAR(256) NOT NULL DEFAULT '',
    scheduled_for_utc DATETIME NOT NULL,
    local_slot_label VARCHAR(128) NOT NULL DEFAULT '',
    timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
    slot_index TINYINT UNSIGNED NOT NULL DEFAULT 1,
    posts_per_day TINYINT UNSIGNED NOT NULL DEFAULT 1,
    status ENUM('scheduled', 'publishing', 'published', 'failed', 'paused') NOT NULL DEFAULT 'scheduled',
    published_media_id VARCHAR(128) NOT NULL DEFAULT '',
    error_message VARCHAR(512) NOT NULL DEFAULT '',
    retry_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_scheduled_account FOREIGN KEY (account_id)
        REFERENCES instagram_accounts(id) ON DELETE CASCADE,
    INDEX idx_due_schedule (status, scheduled_for_utc),
    INDEX idx_owner_schedule (owner_id, scheduled_for_utc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

